// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.benchmark

import android.content.Context
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pdfblitzkrieg.OutputStore
import dev.pdfblitzkrieg.TokenStore
import dev.pdfblitzkrieg.bridge.BridgeServer
import dev.pdfblitzkrieg.core.Block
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
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.ceil
import kotlin.math.min

/**
 * One invocation produces one record for one matrix cell. Samples (default 3, configurable via
 * benchmarkSamples) are repeated inside that cell and summarized with p50/p95/min/max; durationMs
 * remains the pure PDF conversion/render segment (p50 across samples for backward compatibility).
 */
@RunWith(AndroidJUnit4::class)
class BenchmarkInstrumentedTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context: Context get() = instrumentation.targetContext

    @Test fun benchmarkSingleRun() {
        val args = InstrumentationRegistry.getArguments()
        val rawPath = args.getString("benchmarkPath", "core") ?: "core"
        val rawPages = args.getString("benchmarkPages", "1") ?: "1"
        val rawTemp = args.getString("benchmarkTemperature", "cold") ?: "cold"
        val rawGc = args.getString("benchmarkGc", "off") ?: "off"
        val fallbackPages = parseStrictPositiveInt(rawPages) ?: 1
        val fallbackPath = sanitizeIdPart(rawPath)
        val fallbackTemp = sanitizeIdPart(rawTemp)
        val forcedGcFallback = rawGc == "on"
        val id = "$fallbackPath-$fallbackPages-$fallbackTemp-${if (forcedGcFallback) "gc-on" else "gc-off"}"

        var phase = "args"
        var pages = fallbackPages
        var path = rawPath
        var temperature = rawTemp
        var forcedGc = forcedGcFallback
        var sampleCount = 1
        var rssPeakKb: Long? = null
        var rssBaselineKb: Long? = null
        var rssSampleCount = 0L
        var rssErrorCount = 0L
        val outcomes = mutableListOf<Outcome>()
        var failure: Throwable? = null

        val externalRoot = context.getExternalFilesDir(null) ?: File(context.filesDir, "benchmark-external-fallback")
        val resultDir = File(externalRoot, "benchmark")
        val jsonFile = File(resultDir, "$id.json")
        val csvFile = File(resultDir, "$id.csv")

        try {
            pages = parseStrictPositiveInt(rawPages)
                ?: throw IllegalArgumentException("benchmarkPages must be a single positive integer, got '$rawPages'")
            require(temperature in setOf("cold", "warm")) { "benchmarkTemperature must be cold or warm, got '$temperature'" }
            require(path in setOf("core", "bridge_e2e", "printmanager", "print_adapter")) { "Unsupported benchmarkPath '$path'" }
            require(rawGc in setOf("on", "off")) { "benchmarkGc must be on or off, got '$rawGc'" }
            sampleCount = (args.getString("benchmarkSamples", DEFAULT_SAMPLES.toString()) ?: DEFAULT_SAMPLES.toString())
                .toIntOrNull() ?: throw IllegalArgumentException("benchmarkSamples must be a positive integer")
            require(sampleCount in 1..100) { "benchmarkSamples out of range: $sampleCount" }

            phase = "setup"
            check(resultDir.isDirectory || resultDir.mkdirs()) { "Cannot create benchmark output directory ${resultDir.absolutePath}" }

            if (path == "printmanager") {
                val record = Record(
                    path = path, pages = pages, temperature = temperature, forcedGc = forcedGc,
                    status = "not_run", success = false, phase = "setup",
                    error = "PrintManager spooler/print UI requires user confirmation; not unattended and not Edge Save-as-PDF",
                )
                write(record, jsonFile, csvFile, rssIntervalMs = 25, rssSampleCount = 0, rssErrorCount = 0, matrixSeed = matrixSeed(args))
                return
            }

            if (temperature == "warm") {
                phase = "warmup"
                execute(path, pages, forcedGc = false, retainPdf = false, resultDir = resultDir, cellId = id)
            }

            val cellId = "$path-$pages-$temperature-${if (forcedGc) "gc-on" else "gc-off"}"
            val sampler = RssSampler(25)
            sampler.start()
            try {
                repeat(sampleCount) { index ->
                    phase = "measured"
                    outcomes.add(execute(path, pages, forcedGc = forcedGc, retainPdf = index == 0, resultDir = resultDir, cellId = cellId))
                }
            } finally {
                rssPeakKb = sampler.close()
                rssBaselineKb = sampler.baselineKb
                rssSampleCount = sampler.sampleCount
                rssErrorCount = sampler.errorCount
            }
        } catch (error: Throwable) {
            failure = error
        }

        val durations = outcomes.map { it.durationMs }.sorted()
        val record = Record(
            path = path, pages = pages, temperature = temperature, forcedGc = forcedGc,
            appVersion = appVersionName(),
            status = if (failure == null) "passed" else "failed",
            success = failure == null,
            phase = if (failure == null) "measured" else phase,
            durationMs = if (durations.isEmpty()) null else percentile(durations, 0.50).toLong(),
            p50Ms = durations.takeIf { it.isNotEmpty() }?.let { percentile(it, 0.50).toLong() },
            p95Ms = durations.takeIf { it.isNotEmpty() }?.let { percentile(it, 0.95).toLong() },
            minMs = durations.firstOrNull(),
            maxMs = durations.lastOrNull(),
            sampleCount = if (durations.isEmpty()) 0 else durations.size,
            samplesDurationMs = durations.takeIf { it.isNotEmpty() }?.let { JSONArray(it) } ?: JSONArray(),
            rssPeakKb = rssPeakKb,
            rssBaselineKb = rssBaselineKb,
            rssPeakDeltaKb = if (rssPeakKb != null && rssBaselineKb != null) rssPeakKb - rssBaselineKb else null,
            setupMs = outcomes.map { it.setupMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            writeMs = outcomes.map { it.writeMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            readbackMs = outcomes.map { it.readbackMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            bridgeRoundTripMs = outcomes.mapNotNull { it.bridgeRoundTripMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            totalMs = outcomes.map { it.totalMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            transferMs = outcomes.mapNotNull { it.transferMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            gcDurationMs = outcomes.mapNotNull { it.gcDurationMs }.takeIf { it.isNotEmpty() }?.average()?.toLong(),
            sizeBytes = outcomes.firstOrNull()?.sizeBytes,
            pdfRetained = outcomes.any { it.pdfRetained },
            pdfFile = outcomes.firstOrNull { it.pdfRetained }?.pdfFileName,
            error = failure?.let { "${it.javaClass.simpleName}: ${it.message}" }?.take(500),
        )
        write(record, jsonFile, csvFile, rssIntervalMs = 25, rssSampleCount = rssSampleCount, rssErrorCount = rssErrorCount, matrixSeed = matrixSeed(args))
        if (failure != null) {
            throw AssertionError("Benchmark $id failed in phase $phase; see ${jsonFile.absolutePath}", failure)
        }
    }

    private fun execute(path: String, pages: Int, forcedGc: Boolean, retainPdf: Boolean, resultDir: File, cellId: String): Outcome = when (path) {
        "core" -> coreRun(pages, forcedGc, retainPdf, resultDir, cellId)
        "bridge_e2e" -> bridgeRun(pages, forcedGc, retainPdf, resultDir, cellId)
        "print_adapter" -> adapterRun(pages, forcedGc, retainPdf, resultDir, cellId)
        else -> throw IllegalArgumentException("Path $path cannot be timed unattended")
    }

    private fun runForcedGc(): Pair<Long, String> {
        val started = System.nanoTime()
        System.gc()
        System.runFinalization()
        Thread.sleep(150)
        return Pair((System.nanoTime() - started) / 1_000_000, "java.lang.System.gc+sleep150ms")
    }

    private fun coreRun(pages: Int, forcedGc: Boolean, retainPdf: Boolean, resultDir: File, cellId: String): Outcome {
        val totalStart = System.nanoTime()
        val fixtureStart = System.nanoTime()
        val contract = contract(pages)
        val buffer = ByteArrayOutputStream(256 * 1024)
        val setupMs = (System.nanoTime() - fixtureStart) / 1_000_000

        val (gcMs, _) = if (forcedGc) runForcedGc() else Pair(null, "none")
        // Pure core segment: fixture ready, GC done, timer only wraps PdfForge.generate.
        val started = System.nanoTime()
        val stats = PdfForge.generate(contract, buffer)
        val durationMs = (System.nanoTime() - started) / 1_000_000
        assertEquals(pages, stats.pages)
        assertTrue(stats.sizeBytes > 100)

        val target = File(resultDir, if (retainPdf) "$cellId.pdf" else ".tmp-$cellId-${System.nanoTime()}.pdf")
        val writeStarted = System.nanoTime()
        target.writeBytes(buffer.toByteArray())
        val writeMs = (System.nanoTime() - writeStarted) / 1_000_000
        val verifyStarted = System.nanoTime()
        verifyPdfWithRenderer(target, pages)
        val readbackMs = (System.nanoTime() - verifyStarted) / 1_000_000
        if (!retainPdf) target.delete()
        val totalMs = (System.nanoTime() - totalStart) / 1_000_000
        return Outcome(
            durationMs = durationMs, setupMs = setupMs, writeMs = writeMs, readbackMs = readbackMs, totalMs = totalMs,
            sizeBytes = stats.sizeBytes, gcDurationMs = gcMs, pdfRetained = retainPdf, pdfFileName = target.name,
        )
    }

    private fun bridgeRun(pages: Int, forcedGc: Boolean, retainPdf: Boolean, resultDir: File, cellId: String): Outcome {
        val totalStart = System.nanoTime()
        val setupStart = System.nanoTime()
        val body = contractJson(contract(pages)).toString().toByteArray(Charsets.UTF_8)
        val tokens = TokenStore(context)
        val server = BridgeServer(appVersionName(), tokens::token, OutputStore(context), 120_000)
        server.start()
        val setupMs = (System.nanoTime() - setupStart) / 1_000_000
        var resultUri: Uri? = null
        val target = File(resultDir, if (retainPdf) "$cellId.pdf" else ".tmp-$cellId-${System.nanoTime()}.pdf")
        try {
            val (gcMs, _) = if (forcedGc) runForcedGc() else Pair(null, "none")
            // Client round trip to bridge completion is recorded separately from pure engine durationMs.
            val rtStart = System.nanoTime()
            val response = request(server.boundPort!!, "POST", "/v1/generate", body, tokens.token(), readTimeoutMs = 30_000)
            val uploadMs = response.third
            var status = response.first
            assertTrue("POST /v1/generate unexpected status $status: ${response.second.take(200)}", status in listOf(200, 202))
            var json = JSONObject(response.second)
            if (status == 202) {
                val deadline = System.nanoTime() + 600_000_000_000L
                while (json.getString("state") !in TERMINAL_STATES) {
                    val remainingMs = (deadline - System.nanoTime()) / 1_000_000
                    assertTrue("Bridge job polling exceeded 600 s", remainingMs > 0)
                    Thread.sleep(250)
                    val perReadMs = minOf(remainingMs, 10_000L).coerceAtLeast(500L)
                    val polled = request(server.boundPort!!, "GET", "/v1/jobs/${json.getString("jobId")}",
                        token = tokens.token(), readTimeoutMs = perReadMs, connectTimeoutMs = perReadMs.toInt())
                    status = polled.first
                    json = parseJsonResponse(status, polled.second, "GET /v1/jobs")
                    if (json.getString("state") in setOf("FAILED", "CANCELLED")) {
                        throw AssertionError("Bridge job terminated with ${json.getString("state")}: ${json.optString("reason", json.optString("error"))}")
                    }
                }
            }
            val bridgeRoundTripMs = (System.nanoTime() - rtStart) / 1_000_000
            assertEquals(json.toString(), 200, status)
            assertEquals("COMPLETE", json.getString("state"))
            assertEquals("Bridge result page count mismatch", pages, json.getInt("pages"))
            // Server-reported pure PdfForge duration (JobStore OutputResult.durationMs).
            val durationMs = json.getLong("durationMs")

            resultUri = Uri.parse(json.getString("uri"))
            val readStarted = System.nanoTime()
            val bytes = context.contentResolver.openInputStream(resultUri)!!.use { it.readBytes() }
            val readbackMs = (System.nanoTime() - readStarted) / 1_000_000
            assertTrue("PDF too small", bytes.size > 100)
            assertEquals("%PDF", bytes.copyOfRange(0, 4).toString(Charsets.US_ASCII))
            assertEquals(bytes.size.toLong(), json.getLong("sizeBytes"))

            val writeStarted = System.nanoTime()
            target.writeBytes(bytes)
            val writeMs = (System.nanoTime() - writeStarted) / 1_000_000
            val verifyStarted = System.nanoTime()
            verifyPdfWithRenderer(target, pages)
            val verifyMs = (System.nanoTime() - verifyStarted) / 1_000_000
            if (!retainPdf) target.delete()
            val totalMs = (System.nanoTime() - totalStart) / 1_000_000
            return Outcome(
                durationMs = durationMs, setupMs = setupMs, writeMs = writeMs, readbackMs = readbackMs + verifyMs,
                totalMs = totalMs, bridgeRoundTripMs = bridgeRoundTripMs, transferMs = uploadMs,
                sizeBytes = bytes.size.toLong(), gcDurationMs = gcMs, pdfRetained = retainPdf, pdfFileName = target.name,
            )
        } finally {
            server.stop()
            resultUri?.let { runCatching { context.contentResolver.delete(it, null, null) } }
            if (!retainPdf) target.delete()
        }
    }

    /**
     * Explicit synthetic adapter measurement using the exact pure layout geometry and PDF writePages
     * implementation called by SystemPrintPath.Adapter. Framework callbacks have package-private
     * constructors, so we honestly label this direct adapter core (never PrintSpooler or Edge UI).
     */
    private fun adapterRun(pages: Int, forcedGc: Boolean, retainPdf: Boolean, resultDir: File, cellId: String): Outcome {
        val totalStart = System.nanoTime()
        val target = File(resultDir, if (retainPdf) "$cellId.pdf" else ".tmp-$cellId-${System.nanoTime()}.pdf")
        val setupStart = System.nanoTime()
        val attributes = PrintAttributes.Builder()
            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .build()
        val (widthPt, heightPt) = SystemPrintPath.pageGeometry(attributes)
        val info = SystemPrintPath.buildPrintDocumentInfo("blitzkrieg-$pages.pdf", pages)
        check(info.pageCount == pages && widthPt > 0 && heightPt > 0) { "Unexpected layout geometry/info" }
        val setupMs = (System.nanoTime() - setupStart) / 1_000_000
        val (gcMs, _) = if (forcedGc) runForcedGc() else Pair(null, "none")

        val writeStarted = System.nanoTime()
        val cancelSignal = CancellationSignal()
        java.io.FileOutputStream(target).use { out ->
            out.buffered().use { buffered ->
                SystemPrintPath.writePages(pages, widthPt, heightPt, arrayOf(PageRange(0, pages - 1)), buffered, cancelSignal)
            }
        }
        val durationMs = (System.nanoTime() - writeStarted) / 1_000_000
        assertTrue("Adapter write produced no bytes", target.length() > 100)
        val writeMs = durationMs
        val verifyStarted = System.nanoTime()
        verifyPdfWithRenderer(target, pages)
        val readbackMs = (System.nanoTime() - verifyStarted) / 1_000_000
        val sizeBytes = target.length()
        if (!retainPdf) target.delete()
        return Outcome(
            durationMs = durationMs, setupMs = setupMs, writeMs = writeMs, readbackMs = readbackMs,
            totalMs = (System.nanoTime() - totalStart) / 1_000_000, sizeBytes = sizeBytes,
            gcDurationMs = gcMs, pdfRetained = retainPdf, pdfFileName = target.name,
        )
    }

    private fun verifyPdfWithRenderer(file: File, expectedPages: Int) {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                assertEquals("PdfRenderer page count mismatch", expectedPages, renderer.pageCount)
                val page = renderer.openPage(0)
                try {
                    assertTrue(page.width > 0 && page.height > 0)
                } finally {
                    page.close()
                }
            }
        }
    }

    private fun parseJsonResponse(status: Int, text: String, label: String): JSONObject {
        assertEquals("$label returned non-200: ${text.take(300)}", 200, status)
        return JSONObject(text)
    }

    private fun request(
        port: Int,
        method: String,
        path: String,
        body: ByteArray = ByteArray(0),
        token: String = "",
        readTimeoutMs: Long = 30_000L,
        connectTimeoutMs: Int = 10_000,
    ): Triple<Int, String, Long> {
        val connection = (URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection)
        try {
            connection.requestMethod = method
            connection.connectTimeout = connectTimeoutMs.coerceIn(1, 60_000)
            connection.readTimeout = readTimeoutMs.coerceAtLeast(1L).coerceAtMost(600_000L).toInt()
            if (token.isNotEmpty()) connection.setRequestProperty("X-Blitzkrieg-Token", token)
            if (body.isNotEmpty()) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(body.size)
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
            return Triple(status, text, uploadMs)
        } finally {
            connection.disconnect()
        }
    }

    private fun write(
        record: Record,
        jsonFile: File,
        csvFile: File,
        rssIntervalMs: Int,
        rssSampleCount: Long,
        rssErrorCount: Long,
        matrixSeed: Long,
    ) {
        val args = InstrumentationRegistry.getArguments()
        val metadata = JSONObject()
            .put("schemaVersion", 1)
            .put("timestamp", Instant.now().toString())
            .put("device", Build.MODEL)
            .put("buildModel", Build.MODEL)
            .put("deviceFingerprint", Build.FINGERPRINT)
            .put("emulator", isEmulator())
            .put("androidVersion", Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("appVersion", appVersionName())
            .put("buildFingerprint", "${appVersionName()}+${apkSha256()}")
            .put("cpuGovernor", readFirstLine("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"))
            .put("thermalStatus", thermalStatus())
            .put("thermalZone0Celsius", readFirstLine("/sys/class/thermal/thermal_zone0/temp"))
            .put("matrixSeed", matrixSeed)
            .put("matrixOrderNote", "Seeded shuffle in run-android.sh; matrixSeed/matrixIndex recorded")
            .put("matrixIndex", args.getString("benchmarkMatrixIndex", null)?.toIntOrNull() ?: JSONObject.NULL)
            .put("coldDefinition", "fresh instrumentation process for first sample; N samples run sequentially in that process")
            .put("warmDefinition", "one unmeasured execution before the measured samples")
            .put("gcTimingScope", GC_TIMING_SCOPE)
            .put("gcMechanism", "java.lang.System.gc+sleep150ms")
            .put("rssDefinition", "observed process VmRSS sampled on background thread outside main thread; close() does not mix in end RSS")
            .put("rssIntervalMs", rssIntervalMs)
            .put("rssSampleCount", rssSampleCount)
            .put("rssErrorCount", rssErrorCount)
            .put("transferDefinition", "client-measured Contract request-body socket write time; not server receipt")
            .put("userscriptExtractionIncluded", false)
            .put("workloadProfile", workloadMetadata())
            .put("printmanagerEquivalence", JSONObject()
                .put("syntheticPrintAdapter", record.path == "print_adapter")
                .put("pipeline", "syntheticPrintAdapterCore")
                .put("printSpoolerIncluded", false)
                .put("edgeSaveAsPdfEquivalent", false)
                .put("note", "print_adapter measures direct adapter onLayout/onWrite only; PrintManager UI and Edge UI are separate"))

        val jsonText = JSONObject().put("metadata", metadata).put("record", record.json()).toString(2)
        atomicWrite(File(jsonFile.path + ".tmp"), jsonText.toByteArray(StandardCharsets.UTF_8), jsonFile)
        val csvText = CSV_HEADER + "\n" + record.csv() + "\n"
        atomicWrite(File(csvFile.path + ".tmp"), csvText.toByteArray(StandardCharsets.UTF_8), csvFile)
        System.out.println("BLITZKRIEG_BENCHMARK=${jsonFile.absolutePath}")
    }

    private fun atomicWrite(tmp: File, bytes: ByteArray, target: File) {
        tmp.writeBytes(bytes)
        try {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: Throwable) {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }

    private fun contract(pages: Int) = PageContentContract(Meta(BenchmarkWorkload.title(pages)), (1..pages).map { n ->
        PageContent(listOf(
            Block.Heading(1, BenchmarkWorkload.heading(n)),
            Block.Paragraph(listOf(TextRun(BenchmarkWorkload.PARAGRAPH))),
            Block.Table(BenchmarkWorkload.tableRows(n), true),
        ))
    }, emptyMap())

    private fun workloadMetadata(): JSONObject {
        val canonical = BenchmarkWorkload.canonicalPageText(1)
        return JSONObject()
            .put("id", BenchmarkWorkload.PROFILE_ID)
            .put("paragraph", BenchmarkWorkload.PARAGRAPH)
            .put("paragraphChars", BenchmarkWorkload.PARAGRAPH.length)
            .put("page1ContentSha256", BenchmarkWorkload.sha256(canonical))
    }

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

    private fun parseStrictPositiveInt(raw: String): Int? {
        if (!Regex("^[1-9][0-9]*$").matches(raw.trim())) return null
        return raw.trim().toIntOrNull()?.takeIf { it <= 10_000 }
    }

    private fun sanitizeIdPart(raw: String) = raw.replace(Regex("[^A-Za-z0-9_-]"), "_").take(32)

    private fun percentile(sorted: List<Long>, p: Double): Double {
        if (sorted.size == 1) return sorted[0].toDouble()
        val rank = ceil(p * sorted.size).toInt().coerceIn(1, sorted.size) - 1
        return sorted[rank].toDouble()
    }

    private fun matrixSeed(args: android.os.Bundle): Long = args.getString("benchmarkMatrixSeed", "42")?.toLongOrNull() ?: 42L

    private fun isEmulator() = listOf(Build.FINGERPRINT, Build.MODEL, Build.HARDWARE).any {
        it.contains("generic", true) || it.contains("emulator", true) || it.contains("sdk_", true)
    }

    private fun appVersionName(): String = runCatching {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "unknown"
    }.getOrDefault("unknown")

    private fun apkSha256(): String = runCatching {
        val file = File(context.applicationInfo.sourceDir)
        file.inputStream().use { input ->
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
            }
            digest.digest().joinToString("") { "%02x".format(it) }.take(16)
        }
    }.getOrElse { "unavailable:${Build.FINGERPRINT.hashCode()}" }

    private fun readFirstLine(path: String): String? = runCatching {
        File(path).useLines { it.firstOrNull()?.trim() }
    }.getOrNull()

    private fun thermalStatus(): Any = if (Build.VERSION.SDK_INT >= 29) {
        runCatching { context.getSystemService(PowerManager::class.java)?.currentThermalStatus ?: -1 }.getOrDefault(-1)
    } else "unavailable"

    private data class Outcome(
        val durationMs: Long,
        val setupMs: Long,
        val writeMs: Long,
        val readbackMs: Long,
        val totalMs: Long,
        val sizeBytes: Long,
        val bridgeRoundTripMs: Long? = null,
        val transferMs: Long? = null,
        val gcDurationMs: Long? = null,
        val pdfRetained: Boolean = false,
        val pdfFileName: String? = null,
    )

    private class Record(
        val path: String,
        val pages: Int,
        val temperature: String,
        val forcedGc: Boolean,
        val status: String,
        val success: Boolean,
        val phase: String? = null,
        val durationMs: Long? = null,
        val p50Ms: Long? = null,
        val p95Ms: Long? = null,
        val minMs: Long? = null,
        val maxMs: Long? = null,
        val sampleCount: Int = 0,
        val samplesDurationMs: JSONArray = JSONArray(),
        val rssPeakKb: Long? = null,
        val rssBaselineKb: Long? = null,
        val rssPeakDeltaKb: Long? = null,
        val setupMs: Long? = null,
        val writeMs: Long? = null,
        val readbackMs: Long? = null,
        val bridgeRoundTripMs: Long? = null,
        val totalMs: Long? = null,
        val transferMs: Long? = null,
        val gcDurationMs: Long? = null,
        val sizeBytes: Long? = null,
        val pdfRetained: Boolean = false,
        val pdfFile: String? = null,
        val error: String? = null,
        val appVersion: String = "unknown",
    ) {
        fun json() = JSONObject()
            .put("path", path).put("pages", pages).put("temperature", temperature)
            .put("forcedGc", forcedGc).put("status", status).put("success", success)
            .put("phase", phase ?: JSONObject.NULL)
            .put("durationMs", durationMs ?: JSONObject.NULL)
            .put("p50Ms", p50Ms ?: JSONObject.NULL)
            .put("p95Ms", p95Ms ?: JSONObject.NULL)
            .put("minMs", minMs ?: JSONObject.NULL)
            .put("maxMs", maxMs ?: JSONObject.NULL)
            .put("sampleCount", sampleCount)
            .put("samplesDurationMs", samplesDurationMs)
            .put("rssPeakKb", rssPeakKb ?: JSONObject.NULL)
            .put("rssBaselineKb", rssBaselineKb ?: JSONObject.NULL)
            .put("rssPeakDeltaKb", rssPeakDeltaKb ?: JSONObject.NULL)
            .put("setupMs", setupMs ?: JSONObject.NULL)
            .put("writeMs", writeMs ?: JSONObject.NULL)
            .put("readbackMs", readbackMs ?: JSONObject.NULL)
            .put("bridgeRoundTripMs", bridgeRoundTripMs ?: JSONObject.NULL)
            .put("totalMs", totalMs ?: JSONObject.NULL)
            .put("transferMs", transferMs ?: JSONObject.NULL)
            .put("gcDurationMs", gcDurationMs ?: JSONObject.NULL)
            .put("gcAvailable", true)
            .put("forcedGcEffective", if (forcedGc) true else JSONObject.NULL)
            .put("timingScope", when (path) {
                "core" -> "PdfForge.generate only (fixture & write outside)"
                "bridge_e2e" -> "server PdfForge durationMs only (round-trip/setup/readback/write outside)"
                else -> "synthetic adapter pageGeometry + shared writePages PDF render/write stream (not framework callback)"
            })
            .put("syntheticPrintAdapter", path == "print_adapter")
            .put("edgeEquivalent", false)
            .put("pdfRetained", pdfRetained)
            .put("pdfVerification", if (status == "passed" && path != "printmanager") JSONObject()
                .put("onDeviceMethod", "android.graphics.pdf.PdfRenderer.pageCount + page0 open")
                .put("expectedPages", pages).put("passed", true) else JSONObject.NULL)
            .put("pdfFile", pdfFile ?: JSONObject.NULL)
            .put("sizeBytes", sizeBytes ?: JSONObject.NULL)
            .put("error", error ?: JSONObject.NULL)

        fun csv(): String {
            val values = listOf(
                Instant.now().toString(), Build.MODEL, Build.VERSION.RELEASE, Build.VERSION.SDK_INT.toString(),
                pages.toString(), path, temperature, if (forcedGc) "on" else "off",
                durationMs?.toString() ?: "", rssPeakKb?.toString() ?: "", if (success) "true" else "false", status,
                transferMs?.toString() ?: "", sizeBytes?.toString() ?: "", error ?: "",
                appVersion, phase ?: "", sampleCount.toString(), p50Ms?.toString() ?: "",
                p95Ms?.toString() ?: "", minMs?.toString() ?: "", maxMs?.toString() ?: "",
                setupMs?.toString() ?: "", writeMs?.toString() ?: "", readbackMs?.toString() ?: "",
            )
            return values.joinToString(",") { value -> "\"${value.replace("\"", "\"\"")}\"" }
        }
    }

    /** Dedicated background thread; no per-sample Regex allocation, never mixes end RSS into peak, null on failure. */
    private class RssSampler(private val intervalMs: Long) {
        private val running = AtomicBoolean(true)
        private val peak = AtomicLong(-1L)
        private val baseline = AtomicLong(-1L)
        private val samples = AtomicLong(0)
        private val errors = AtomicLong(0)
        private val thread = Thread({
            while (running.get()) {
                sampleOnce()
                if (!running.get()) break
                try { Thread.sleep(intervalMs) } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    break
                }
            }
        }, "Blitzkrieg-RSS-Sampler").apply { isDaemon = true }

        private fun sampleOnce() {
            val rss: Long? = try {
                BufferedReader(FileReader("/proc/self/status"), 2048).use { reader ->
                    var line = reader.readLine()
                    var found: Long? = null
                    while (line != null && found == null) {
                        if (line.startsWith("VmRSS:")) {
                            var value = 0L
                            var digit = false
                            var i = 6
                            while (i < line.length) {
                                val ch = line[i]
                                if (ch in '0'..'9') { value = value * 10 + (ch - '0'); digit = true }
                                else if (digit) break
                                i++
                            }
                            if (digit) found = value
                        }
                        line = reader.readLine()
                    }
                    found
                }
            } catch (_: Throwable) { null }
            if (rss != null) {
                baseline.compareAndSet(-1L, rss)
                peak.accumulateAndGet(rss, ::maxOf)
                samples.incrementAndGet()
            } else errors.incrementAndGet()
        }

        fun start() = thread.start()
        fun close(): Long? {
            running.set(false)
            thread.join(1_000)
            val value = peak.get()
            return if (value >= 0) value else null
        }

        val baselineKb: Long? get() = baseline.get().takeIf { it >= 0 }
        val sampleCount: Long get() = samples.get()
        val errorCount: Long get() = errors.get()
    }

    companion object {
        private const val DEFAULT_SAMPLES = 3
        private const val GC_TIMING_SCOPE = "after fixture/setup, outside durationMs and RSS sampling window"
        private val TERMINAL_STATES = setOf("COMPLETE", "FAILED", "CANCELLED")
        private const val CSV_HEADER = "timestamp,device,androidVersion,sdk,pages,path,temperature,forcedGc,durationMs,rssPeakKb,success,status,transferMs,sizeBytes,error,appVersion,phase,sampleCount,p50Ms,p95Ms,minMs,maxMs,setupMs,writeMs,readbackMs"
    }
}
