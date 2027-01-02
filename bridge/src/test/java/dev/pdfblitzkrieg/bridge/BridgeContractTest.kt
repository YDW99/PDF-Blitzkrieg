// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.GenerationStats
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicReference

class BridgeContractTest {
    private lateinit var server: BridgeServer
    private val token = "test-token"
    private val capturedText = AtomicReference<String?>(null)

    @Before fun start() {
        server = BridgeServer("0.1.0-test", { token }, memoryOutput(), syncTimeoutMs = 5_000, jobStore = controlledJobs(memoryOutput()))
        server.start()
    }

    @After fun stop() { server.stop() }

    @Test fun healthIdentifiesAppWithoutLeakingToken() {
        val response = request("GET", "/v1/health")
        assertEquals(200, response.status)
        assertTrue(response.body.contains("\"appVersion\":\"0.1.0-test\""))
        assertTrue(response.body.contains("\"contractVersions\":[4]"))
        assertTrue(!response.body.contains(token))
        assertEquals(null, response.headers["access-control-allow-origin"])
    }

    @Test fun preflightAllowsOnlyExactExtensionOriginAndRejectsWebOrigin() {
        val extOrigin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
        val webPreflight = request("OPTIONS", "/v1/generate", extraHeaders = mapOf(
            "Origin" to "https://example.com",
            "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "content-type,x-blitzkrieg-token",
            "Access-Control-Request-Private-Network" to "true",
        ))
        assertEquals(403, webPreflight.status)
        assertEquals(null, webPreflight.headers["access-control-allow-origin"])
        assertEquals(null, webPreflight.headers["access-control-allow-private-network"])

        val extPreflight = request("OPTIONS", "/v1/generate", extraHeaders = mapOf(
            "Origin" to extOrigin,
            "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "content-type,x-blitzkrieg-token",
            "Access-Control-Request-Private-Network" to "true",
        ))
        assertEquals(204, extPreflight.status)
        assertEquals(extOrigin, extPreflight.headers["access-control-allow-origin"])
        assertEquals("true", extPreflight.headers["access-control-allow-private-network"])
        assertTrue(extPreflight.headers["access-control-allow-headers"]!!.contains("X-Blitzkrieg-Token"))
        assertEquals(401, request("POST", "/v1/generate", body = "{}", token = "wrong").status)
    }

    @Test fun rejectsWrongTokenBeforeBodyProcessing() {
        val response = request("POST", "/v1/generate", body = "{}", token = "wrong")
        assertEquals(401, response.status)
    }

    @Test fun rejectsOversizedDeclaredBody() {
        val response = request("POST", "/v1/generate", body = "", token = token, declaredLength = 50L * 1024 * 1024 + 1)
        assertEquals(413, response.status)
    }

    @Test fun unknownVersionReturns415AndSupportList() {
        listOf(1, 2, 3, 99).forEach { old ->
            val response = request("POST", "/v1/generate", body = contract(version = old), token = token)
            assertEquals(415, response.status)
            assertTrue(response.body, response.body.contains("supportedVersions"))
            assertTrue(response.body, response.body.contains("\"code\":\"UNSUPPORTED_CONTRACT_VERSION\""))
            assertTrue(response.body, response.body.contains("upgrade"))
            assertTrue(response.body, response.body.contains("v4"))
        }
    }

    @Test fun structuredV4ContractIsAccepted() {
        val structured = """
            {"contract":"pdf-blitzkrieg/page-content","version":4,
             "meta":{"title":"Structured","layout":"structured"},
             "pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
               {"type":"text","text":"Independent","x":10,"y":10,"width":100,"height":20,"fontSize":14}
             ]}]}],"resources":{}}
        """.trimIndent()
        val response = request("POST", "/v1/generate", body = structured, token = token)
        assertEquals(response.body, 200, response.status)
        assertTrue(response.body.contains("\"state\":\"COMPLETE\""))
    }

    @Test fun malformedContractIs400NotInternalError() {
        val response = request("POST", "/v1/generate", body = "{}", token = token)
        assertEquals(400, response.status)
    }

    @Test fun generationReturnsTerminalSnapshotWithStableFieldNames() {
        val response = request("POST", "/v1/generate", body = contract(), token = token)
        assertEquals(response.body, 200, response.status)
        assertTrue(response.body, response.body.contains("\"state\":\"COMPLETE\""))
        assertTrue(response.body, response.body.contains("\"outputUri\":\"memory://test\""))
        val jobs = request("GET", "/v1/jobs", token = token)
        assertEquals(200, jobs.status)
        assertTrue(jobs.body.contains("\"jobs\""))
    }

    @Test fun generationFailureSettlesAs500() {
        server.stop()
        server = BridgeServer("0.1.0-test", { token }, memoryOutput(), syncTimeoutMs = 5_000, jobStore = controlledJobs(memoryOutput(), failRender = true))
        server.start()
        val response = request("POST", "/v1/generate", body = contract(), token = token)
        assertEquals(response.body, 500, response.status)
        assertTrue(response.body, response.body.contains("error"))
    }

    @Test fun unknownCancellationIs404() {
        assertEquals(404, request("POST", "/v1/jobs/not-a-job/cancel", body = "{}", token = token).status)
    }

    @Test fun charsetlessContentTypePreservesChineseAcrossSplitPackets() {
        val expected = "中文标题：仓库文件与闪电战 🚀"
        capturedText.set(null)
        server.stop()
        server = BridgeServer("0.1.0-test", { token }, memoryOutput(), syncTimeoutMs = 5_000, jobStore = controlledJobs(memoryOutput()) { contract ->
            capturedText.set(contract.pages[0].blocks.filterIsInstance<dev.pdfblitzkrieg.core.Block.Heading>().first().text)
        })
        server.start()
        val body = """
            {"contract":"pdf-blitzkrieg/page-content","version":4,
             "meta":{"title":"中文标题"},"pages":[{"blocks":[{"type":"heading","level":1,"text":"$expected"}]}],"resources":{}}
        """.trimIndent().toByteArray(StandardCharsets.UTF_8)
        Socket(BridgeServer.LOOPBACK, server.boundPort!!).use { socket ->
            socket.soTimeout = 10_000
            val out = socket.getOutputStream()
            out.write((
                "POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n" +
                    "X-Blitzkrieg-Token: $token\r\nContent-Type: application/json\r\n" +
                    "Content-Length: ${body.size}\r\n\r\n"
                ).toByteArray(StandardCharsets.US_ASCII))
            var offset = 0
            while (offset < body.size) {
                val end = minOf(body.size, offset + 7)
                out.write(body, offset, end - offset)
                out.flush()
                offset = end
            }
            val raw = socket.getInputStream().readBytes().toString(StandardCharsets.UTF_8)
            val status = raw.substringBefore("\r\n").split(" ")[1].toInt()
            assertEquals(raw, 200, status)
        }
        assertEquals(expected, capturedText.get())
        assertTrue(!capturedText.get()!!.contains('\uFFFD'))
    }

    @Test fun malformedUtf8IsRejectedWithoutQueueingJob() {
        val prefix = """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"x"},"pages":[{"blocks":[{"type":"heading","level":1,"text":"""".toByteArray(StandardCharsets.UTF_8)
        val suffix = """"}]}],"resources":{}}""".toByteArray(StandardCharsets.UTF_8)
        val bytes = prefix + byteArrayOf(0xE4.toByte(), 0xB8.toByte(), 0x28.toByte()) + suffix
        val response = rawRequest(bytes)
        assertEquals(response.body, 400, response.status)
        val jobs = request("GET", "/v1/jobs", token = token)
        assertTrue(jobs.body, !jobs.body.contains("\"jobId\""))
    }

    private fun rawRequest(bytes: ByteArray): Raw {
        Socket(BridgeServer.LOOPBACK, server.boundPort!!).use { socket ->
            socket.soTimeout = 10_000
            val head = buildString {
                append("POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n")
                append("X-Blitzkrieg-Token: $token\r\nContent-Type: application/json\r\n")
                append("Content-Length: ${bytes.size}\r\n\r\n")
            }.toByteArray(StandardCharsets.US_ASCII)
            socket.getOutputStream().write(head + bytes)
            socket.getOutputStream().flush()
            val raw = socket.getInputStream().readBytes().toString(StandardCharsets.UTF_8)
            val headText = raw.substringBefore("\r\n\r\n")
            val status = headText.lineSequence().first().split(" ")[1].toInt()
            return Raw(status, raw.substringAfter("\r\n\r\n"), emptyMap())
        }
    }

    private fun contract(version: Int = 4) = """
        {"contract":"pdf-blitzkrieg/page-content","version":$version,
         "meta":{"title":"Bridge test"},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"Hello"}]}]}],"resources":{}}
    """.trimIndent()

    private data class Raw(val status: Int, val body: String, val headers: Map<String, String>)

    private fun request(
        method: String,
        path: String,
        body: String = "",
        token: String? = null,
        declaredLength: Long? = null,
        extraHeaders: Map<String, String> = emptyMap(),
    ): Raw {
        Socket(BridgeServer.LOOPBACK, server.boundPort!!).use { socket ->
            socket.soTimeout = 10_000
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            val requestHeaders = buildString {
                append("$method $path HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n")
                if (token != null) append("X-Blitzkrieg-Token: $token\r\n")
                if (body.isNotEmpty() || method == "POST") append("Content-Type: application/json\r\n")
                extraHeaders.forEach { (name, value) -> append("$name: $value\r\n") }
                append("Content-Length: ${declaredLength ?: bytes.size}\r\n\r\n")
            }
            socket.getOutputStream().write(requestHeaders.toByteArray() + bytes)
            socket.getOutputStream().flush()
            val raw = socket.getInputStream().readBytes().toString(StandardCharsets.UTF_8)
            val head = raw.substringBefore("\r\n\r\n")
            val status = head.lineSequence().first().split(" ")[1].toInt()
            val responseHeaders = head.lineSequence().drop(1).mapNotNull { line ->
                val colon = line.indexOf(':')
                if (colon < 1) null else line.substring(0, colon).lowercase() to line.substring(colon + 1).trim()
            }.toMap()
            return Raw(status, raw.substringAfter("\r\n\r\n"), responseHeaders)
        }
    }

    private fun memoryOutput() = object : OutputProvider {
        override fun create(title: String): OutputTransaction = object : OutputTransaction {
            private val bytes = ByteArrayOutputStream()
            override val outputStream: OutputStream = bytes
            override fun commit(stats: GenerationStats) = OutputResult("memory://test", stats.sizeBytes, stats.durationMs, stats.pages)
            override fun abort() = Unit
        }
    }

    private fun controlledJobs(
        output: OutputProvider,
        failRender: Boolean = false,
        onContract: (dev.pdfblitzkrieg.core.PageContentContract) -> Unit = {},
    ) = JobStore(output).apply {
        generator = { contract, _, progress, _ ->
            if (failRender) throw IllegalStateException("injected render failure")
            onContract(contract)
            progress(contract.pages.size, contract.pages.size)
            GenerationStats(contract.pages.size, 10, 1, "test-writer")
        }
    }
}
