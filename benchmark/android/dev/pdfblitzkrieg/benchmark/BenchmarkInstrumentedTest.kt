package dev.pdfblitzkrieg.benchmark

import android.content.ContentValues
import android.content.Context
import android.provider.MediaStore
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import dev.pdfblitzkrieg.bridge.BridgeServer
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.Contract
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.Page
import dev.pdfblitzkrieg.core.PdfForge
import fi.iki.elonen.NanoHTTPD
import org.json.JSONObject
import org.junit.Test
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToLong

class BenchmarkInstrumentedTest {
    @Test
    fun matrixCell() {
        val arguments = InstrumentationRegistry.getArguments()
        val path = arguments.getString("path") ?: error("path is required")
        val pages = arguments.getString("pages")?.toInt() ?: error("pages required")
        val temperature = arguments.getString("temperature") ?: error("temperature required")
        val repetition = arguments.getString("repetition")?.toInt() ?: error("repetition required")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val runId = arguments.getString("runId") ?: Instant.now().toString()
        if (temperature == "warm") execute(path, pages, context)
        val sampler = RssSampler().apply { start() }
        val started = System.nanoTime()
        var outcome: Outcome? = null
        var failure: Throwable? = null
        try {
            outcome = execute(path, pages, context)
        } catch (error: Throwable) {
            failure = error
        }
        val durationMs = (System.nanoTime() - started) / 1_000_000
        val rssPeakKb = sampler.close()
        val record = JSONObject()
            .put("timestamp", Instant.now().toString())
            .put("run_id", runId)
            .put("path", path)
            .put("pages", pages)
            .put("temperature", temperature)
            .put("repetition", repetition)
            .put("device", android.os.Build.MODEL)
            .put("android_release", android.os.Build.VERSION.RELEASE)
            .put("sdk", android.os.Build.VERSION.SDK_INT)
            .put("app_version", "0.1.0")
            .put("duration_ms", durationMs)
            .put("rss_peak_kb", rssPeakKb)
            .put("output_bytes", outcome?.bytes ?: 0L)
            .put("upload_ms", outcome?.uploadMs ?: 0L)
            .put("status", if (failure == null) "passed" else "failed")
            .put("error", failure?.stackTraceToString() ?: "")
            .put("cold_definition", "new instrumentation process; no warm-up")
            .put("warm_definition", "same process after one unmeasured execution")
            .put("rss_definition", "peak periodically sampled VmRSS; not exact instantaneous peak")
        writeRecord(record)
        if (failure != null) throw AssertionError("Benchmark cell failed", failure)
        Log.i("BlitzkriegBench", record.toString())
    }

    private fun execute(path: String, pages: Int, context: Context): Outcome = when (path) {
        "core" -> coreRun(pages, context)
        "bridge_e2e" -> bridgeRun(pages, context)
        "printmanager" -> printManagerRun(pages, context)
        else -> error("Unknown path $path")
    }

    private fun coreRun(pages: Int, context: Context): Outcome {
        val output = File(context.cacheDir, "core-${System.nanoTime()}.pdf")
        try {
            output.outputStream().buffered().use { PdfForge.generate(contract(pages), it) }
            check(output.inputStream().use { input -> ByteArray(5).also { input.read(it) }.decodeToString() } == "%PDF-")
            return Outcome(output.length())
        } finally {
            output.delete()
        }
    }

    private fun bridgeRun(pages: Int, context: Context): Outcome {
        val token = "benchmark-token-not-a-secret"
        val server = BridgeServer(context, token, 47620)
        server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false)
        var connection: HttpURLConnection? = null
        try {
            val body = JSONObject()
                .put("version", "pdf-blitzkrieg/page-content")
                .put("meta", JSONObject().put("title", "Bridge benchmark"))
                .put("pages", contract(pages).pages.fold(org.json.JSONArray()) { array, page ->
                    array.put(JSONObject().put("blocks", page.blocks.fold(org.json.JSONArray()) { blocks, block ->
                        blocks.put(JSONObject().put("type", "text").put("text", (block as Block.Text).text))
                    }))
                }).toString().toByteArray()
            val uploadStarted = System.nanoTime()
            connection = (URL("http://127.0.0.1:47620/v1/generate").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5_000
                readTimeout = 180_000
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Content-Type", "application/json")
                setFixedLengthStreamingMode(body.size)
            }
            connection.outputStream.use { it.write(body) }
            val uploadMs = (System.nanoTime() - uploadStarted) / 1_000_000
            check(connection.responseCode == 202)
            val response = (if (connection.responseCode in 200..299) connection.inputStream else connection.errorStream).bufferedReader().readText()
            val jobId = JSONObject(response).getString("job_id")
            val output = File(context.cacheDir, "bridge-${System.nanoTime()}.pdf")
            try {
                val result = server.awaitJob(jobId, 180_000)
                result.output.outputStream().use { stream -> output.outputStream().use { stream.copyTo(it) } }
                check(output.inputStream().use { input -> ByteArray(5).also { input.read(it) }.decodeToString() } == "%PDF-")
                return Outcome(output.length(), uploadMs)
            } finally {
                output.delete()
            }
        } finally {
            connection?.disconnect()
            server.stop()
        }
    }

    private fun printManagerRun(pages: Int, context: Context): Outcome {
        val output = File(context.cacheDir, "print-${System.nanoTime()}.pdf")
        SystemPrintPath(context).start(contract(pages), output)
        // No automated completion is claimed: the system activity waits for user action.
        throw NotRun("PrintManager requires the system print UI and user confirmation; no automated timing claimed")
    }

    private fun contract(pages: Int) = Contract(
        meta = Meta("Benchmark $pages pages"),
        pages = List(pages) { index -> Page(listOf(Block.Text("Benchmark source page ${index + 1}. " + "Bounded native rendering. ".repeat(24)))) },
    )

    private fun writeRecord(record: JSONObject) {
        val resolver = InstrumentationRegistry.getInstrumentation().targetContext.contentResolver
        val relative = "Download/PDF Blitzkrieg/benchmark/${record.getString("run_id")}/"
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, "${record.getString("path")}-${record.getInt("pages")}-${record.getString("temperature")}-${record.getInt("repetition")}.json")
            put(MediaStore.Downloads.MIME_TYPE, "application/json")
            put(MediaStore.Downloads.RELATIVE_PATH, relative)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("Cannot create benchmark record")
        resolver.openOutputStream(uri, "w")?.bufferedWriter()?.use { it.write(record.toString(2)) } ?: error("Cannot write benchmark record")
    }

    private data class Outcome(val bytes: Long, val uploadMs: Long = 0)
    private class NotRun(message: String) : Exception(message)

    private class RssSampler : Thread("benchmark-rss") {
        @Volatile private var running = true
        @Volatile private var peak = 0L
        override fun run() {
            while (running) {
                peak = maxOf(peak, currentRss())
                try { sleep(10) } catch (_: InterruptedException) { }
            }
            peak = maxOf(peak, currentRss())
        }
        fun close(): Long {
            running = false
            join(1_000)
            return peak
        }
        private fun currentRss(): Long = File("/proc/self/status").useLines { lines ->
            lines.firstOrNull { it.startsWith("VmRSS:") }?.split(Regex("\\s+"))?.getOrNull(1)?.toLongOrNull() ?: 0L
        }
    }
}
