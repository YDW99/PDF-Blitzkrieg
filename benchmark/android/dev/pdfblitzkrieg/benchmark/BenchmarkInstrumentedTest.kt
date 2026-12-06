package dev.pdfblitzkrieg.benchmark

import android.net.Uri
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pdfblitzkrieg.BuildConfig
import dev.pdfblitzkrieg.OutputStore
import dev.pdfblitzkrieg.TokenStore
import dev.pdfblitzkrieg.bridge.BridgeServer
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.ContractParser
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.PageContent
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.PdfForge
import dev.pdfblitzkrieg.core.TextRun
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * One invocation produces one record. run-android.sh supplies a fresh process for every matrix
 * cell; "warm" performs an unmeasured warm-up in that process, while "cold" does not.
 */
@RunWith(AndroidJUnit4::class)
class BenchmarkInstrumentedTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext

    @Test fun benchmarkSingleRun() {
        val args = InstrumentationRegistry.getArguments()
        val path = args.getString("benchmarkPath", "core")
        val pages = args.getString("benchmarkPages", "1")!!.toInt()
        val temperature = args.getString("benchmarkTemperature", "cold")
        val forcedGc = args.getString("benchmarkGc", "off") == "on"
        require(temperature in setOf("cold", "warm"))
        require(path in setOf("core", "bridge_e2e", "printmanager"))

        val resultDir = File(context.getExternalFilesDir(null), "benchmark").apply { mkdirs() }
        val id = "$path-$pages-$temperature-${if (forcedGc) "gc-on" else "gc-off"}"
        val jsonFile = File(resultDir, "$id.json")
        val csvFile = File(resultDir, "$id.csv")
        if (path == "printmanager") {
            val record = Record(path, pages, temperature, forcedGc, status = "not_run", success = false,
                error = "PrintManager requires the system print UI and user confirmation; no automated timing claimed")
            write(record, jsonFile, csvFile)
            return
        }

        if (temperature == "warm") execute(path, pages)
        if (forcedGc) {
            System.gc()
            Thread.sleep(150)
        }
        val sampler = RssSampler()
        sampler.start()
        val started = System.nanoTime()
        var outcome: Outcome? = null
        var failure: Throwable? = null
        try {
            outcome = execute(path, pages)
        } catch (error: Throwable) {
            failure = error
        }
        val durationMs = (System.nanoTime() - started) / 1_000_000
        val rssPeakKb = sampler.close()
        val record = Record(
            path = path,
            pages = pages,
            temperature = temperature,
            forcedGc = forcedGc,
            status = if (failure == null) "passed" else "failed",
            success = failure == null,
            durationMs = durationMs,
            rssPeakKb = rssPeakKb,
            transferMs = outcome?.transferMs,
            sizeBytes = outcome?.sizeBytes,
            error = failure?.let { "${it.javaClass.simpleName}: ${it.message}" }?.take(500),
        )
        write(record, jsonFile, csvFile)
        if (failure != null) throw AssertionError("Benchmark $id failed; see ${jsonFile.absolutePath}", failure)
    }

    private fun execute(path: String, pages: Int): Outcome = when (path) {
        "core" -> coreRun(pages)
        "bridge_e2e" -> bridgeRun(pages)
        else -> error("Unsupported automated path: $path")
    }

    private fun coreRun(pages: Int): Outcome {
        val file = File(context.cacheDir, "benchmark-core-$pages.pdf")
        return try {
            val stats = file.outputStream().use { PdfForge.generate(contract(pages), it) }
            assertEquals(pages, stats.pages)
            assertTrue(stats.sizeBytes > 100)
            file.inputStream().use { input ->
                val header = ByteArray(4)
                assertEquals(4, input.read(header))
                assertEquals("%PDF", header.toString(Charsets.US_ASCII))
            }
            Outcome(sizeBytes = stats.sizeBytes)
        } finally {
            file.delete()
        }
    }

    private fun bridgeRun(pages: Int): Outcome {
        val tokens = TokenStore(context)
        val server = BridgeServer(BuildConfig.VERSION_NAME, tokens::token, OutputStore(context), 120_000)
        server.start()
        var resultUri: Uri? = null
        try {
            val body = contractJson(contract(pages)).toString().toByteArray(Charsets.UTF_8)
            val started = System.nanoTime()
            val response = request(server.boundPort!!, "POST", "/v1/generate", body, tokens.token())
            val uploadMs = response.third
            var status = response.first
            var json = JSONObject(response.second)
            if (status == 202) {
                val deadline = System.nanoTime() + 600_000_000_000L
                while (json.getString("state") !in setOf("complete", "failed")) {
                    assertTrue("Bridge job polling exceeded 600 s", System.nanoTime() < deadline)
                    Thread.sleep(250)
                    val polled = request(server.boundPort!!, "GET", "/v1/jobs/${json.getString("jobId")}")
                    status = polled.first
                    json = JSONObject(polled.second)
                }
            }
            assertEquals(json.toString(), 200, status)
            assertEquals("complete", json.getString("state"))
            resultUri = Uri.parse(json.getString("uri"))
            val bytes = context.contentResolver.openInputStream(resultUri)!!.use { it.readBytes() }
            assertEquals("%PDF", bytes.copyOfRange(0, 4).toString(Charsets.US_ASCII))
            assertTrue(System.nanoTime() - started > 0)
            return Outcome(sizeBytes = bytes.size.toLong(), transferMs = uploadMs)
        } finally {
            server.stop()
            resultUri?.let { context.contentResolver.delete(it, null, null) }
        }
    }

    private fun request(port: Int, method: String, path: String, body: ByteArray = ByteArray(0), token: String = ""): Triple<Int, String, Long> {
        val connection = (URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 180_000
            if (token.isNotEmpty()) setRequestProperty("X-Blitzkrieg-Token", token)
            if (body.isNotEmpty()) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setFixedLengthStreamingMode(body.size)
            }
        }
        var uploadMs = 0L
        if (body.isNotEmpty()) {
            val uploadStarted = System.nanoTime()
            connection.outputStream.use { it.write(body) }
            uploadMs = (System.nanoTime() - uploadStarted) / 1_000_000
        }
        val status = connection.responseCode
        val stream = if (status >= 400) connection.errorStream else connection.inputStream
        val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
        connection.disconnect()
        return Triple(status, text, uploadMs)
    }

    private fun write(record: Record, jsonFile: File, csvFile: File) {
        val metadata = JSONObject()
            .put("schemaVersion", 1)
            .put("timestamp", Instant.now().toString())
            .put("device", Build.MODEL)
            .put("androidVersion", Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("appVersion", BuildConfig.VERSION_NAME)
            .put("coldDefinition", "fresh instrumentation process; no in-process warm-up")
            .put("warmDefinition", "one unmeasured execution before the measured execution")
            .put("rssDefinition", "observed process VmRSS sampled every 10 ms; not an exact native peak")
            .put("transferDefinition", "client-measured Contract request-body upload time; excludes server generation")
            .put("userscriptExtractionIncluded", false)
        jsonFile.writeText(JSONObject().put("metadata", metadata).put("record", record.json()).toString(2))
        csvFile.writeText(CSV_HEADER + "\n" + record.csv() + "\n")
        System.out.println("BLITZKRIEG_BENCHMARK=${jsonFile.absolutePath}")
    }

    private fun contract(pages: Int) = PageContentContract(Meta("Benchmark $pages pages"), (1..pages).map { n ->
        PageContent(listOf(
            Block.Heading(1, "Benchmark page $n"),
            Block.Paragraph(listOf(TextRun("Parallel preparation and serial writing. " + "Measured content. ".repeat(12)))),
            Block.Table(listOf(listOf("Page", "Path"), listOf(n.toString(), "Benchmark")), true),
        ))
    }, emptyMap())

    private fun contractJson(contract: PageContentContract): JSONObject = JSONObject()
        .put("contract", PageContentContract.CONTRACT_NAME)
        .put("version", 1)
        .put("meta", JSONObject().put("title", contract.meta.title))
        .put("pages", JSONArray().apply {
            contract.pages.forEach { page ->
                put(JSONObject().put("blocks", JSONArray().apply {
                    page.blocks.forEach { block ->
                        put(when (block) {
                            is Block.Heading -> JSONObject().put("type", "heading").put("level", block.level).put("text", block.text)
                            is Block.Paragraph -> JSONObject().put("type", "paragraph").put("runs", JSONArray().apply {
                                block.runs.forEach { put(JSONObject().put("text", it.text).put("size", it.size.toDouble()).put("color", it.color)) }
                            })
                            is Block.Table -> JSONObject().put("type", "table").put("rows", JSONArray().apply {
                                block.rows.forEach { row -> put(JSONArray(row)) }
                            }).put("headerRow", block.headerRow)
                            is Block.Image -> error("Benchmark text fixtures contain no images")
                            is Block.Layout -> error("Benchmark text fixtures contain no structured layouts")
                        })
                    }
                }))
            }
        })
        .put("resources", JSONObject())
        .also { ContractParser.parse(it.toString()) }

    private data class Outcome(val sizeBytes: Long, val transferMs: Long? = null)

    private data class Record(
        val path: String,
        val pages: Int,
        val temperature: String,
        val forcedGc: Boolean,
        val status: String,
        val success: Boolean,
        val durationMs: Long? = null,
        val rssPeakKb: Long? = null,
        val transferMs: Long? = null,
        val sizeBytes: Long? = null,
        val error: String? = null,
    ) {
        fun json() = JSONObject()
            .put("path", path).put("pages", pages).put("temperature", temperature)
            .put("forcedGc", forcedGc).put("status", status).put("success", success)
            .put("durationMs", durationMs ?: JSONObject.NULL)
            .put("rssPeakKb", rssPeakKb ?: JSONObject.NULL)
            .put("transferMs", transferMs ?: JSONObject.NULL)
            .put("sizeBytes", sizeBytes ?: JSONObject.NULL)
            .put("error", error ?: JSONObject.NULL)

        fun csv(): String = listOf(
            Instant.now().toString(), Build.MODEL, Build.VERSION.RELEASE, Build.VERSION.SDK_INT.toString(),
            pages.toString(), path, temperature, if (forcedGc) "on" else "off",
            durationMs?.toString() ?: "", rssPeakKb?.toString() ?: "", success.toString(), status,
            transferMs?.toString() ?: "", sizeBytes?.toString() ?: "", error ?: "",
        ).joinToString(",") { value -> "\"${value.replace("\"", "\"\"")}\"" }
    }

    private class RssSampler {
        private val running = AtomicBoolean(true)
        private val peak = AtomicLong(0)
        private val thread = Thread {
            while (running.get()) {
                peak.accumulateAndGet(currentRssKb(), ::maxOf)
                try { Thread.sleep(10) } catch (_: InterruptedException) { }
            }
        }.apply { name = "Blitzkrieg-RSS-Sampler"; isDaemon = true }
        fun start() = thread.start()
        fun close(): Long {
            running.set(false)
            thread.join(500)
            return maxOf(peak.get(), currentRssKb())
        }
        private fun currentRssKb(): Long = try {
            File("/proc/self/status").useLines { lines ->
                lines.firstOrNull { it.startsWith("VmRSS:") }?.split(Regex("\\s+"))?.getOrNull(1)?.toLong() ?: 0L
            }
        } catch (_: Throwable) { 0L }
    }

    companion object {
        private const val CSV_HEADER = "timestamp,device,androidVersion,sdk,pages,path,temperature,forcedGc,durationMs,rssPeakKb,success,status,transferMs,sizeBytes,error"
    }
}
