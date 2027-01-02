// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.ContractParser
import dev.pdfblitzkrieg.core.GenerationStats
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class BridgeRobustnessTest {
    private val servers = mutableListOf<BridgeServer>()
    private val stores = mutableListOf<JobStore>()
    private val token = "bridge-robust-token"

    @After fun tearDown() {
        servers.forEach { it.stop() }
        stores.forEach { it.close() }
    }

    @Test fun supportedVersionsComeFromCoreConstant() {
        assertEquals(ContractParser.SUPPORTED_VERSIONS.toList().sorted(), ContractValidator.supportedVersions)
    }

    @Test fun malformedJsonStructuresOverRealSocketNeverReturn500() {
        val server = newServer()
        val cases = listOf(
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"x"},"pages":[[]],"resources":{}}""" to 400,
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"x"},"pages":[{"blocks":[123]}],"resources":{}}""" to 400,
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"x"},"pages":[],"resources":{"img://a":"not-object"}}""" to 400,
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"x"},"pages":[{"blocks":[{"type":"table","rows":[["数量",12]],"headerRow":true}]}],"resources":{}}""" to 400,
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"unclosed,"pages":[]""" to 400,
        )
        for ((body, expected) in cases) {
            val response = rawHttp("POST", "/v1/generate", body.toByteArray(StandardCharsets.UTF_8), mapOf(
                "X-Blitzkrieg-Token" to token,
                "Connection" to "close",
            ), port = server.boundPort!!)
            assertEquals(body.take(60), expected, response.status)
            assertTrue(response.body.isNotEmpty())
        }
        // Non-integer version types ("2" string, 2.9 float) and non-array links are client syntax errors -> 400.
        val stringVersion = """{"contract":"pdf-blitzkrieg/page-content","version":"4","meta":{},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"a"}]}]}]}"""
        val versionResponse = rawHttp("POST", "/v1/generate", stringVersion.toByteArray(), mapOf(
            "X-Blitzkrieg-Token" to token, "Connection" to "close",
        ), server.boundPort!!)
        assertEquals("body=${versionResponse.body}", 400, versionResponse.status)
        assertTrue(versionResponse.body.contains("error"))

        val linksObject = """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"L","layout":"structured"},"pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":{"bad":1}}]}],"resources":{}}"""
        val linksResponse = rawHttp("POST", "/v1/generate", linksObject.toByteArray(), mapOf(
            "X-Blitzkrieg-Token" to token, "Connection" to "close",
        ), server.boundPort!!)
        assertEquals("body=${linksResponse.body}", 400, linksResponse.status)

        val fractional = """{"contract":"pdf-blitzkrieg/page-content","version":4.9,"meta":{},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"a"}]}]}]}"""
        val fractionalResponse = rawHttp("POST", "/v1/generate", fractional.toByteArray(), mapOf(
            "X-Blitzkrieg-Token" to token, "Connection" to "close",
        ), server.boundPort!!)
        assertEquals("body=${fractionalResponse.body}", 400, fractionalResponse.status)
    }

    @Test fun oversizedImageOverRealSocketReturns413() {
        val server = newServer()
        val hugeData = "A".repeat(7_200_000)
        val payload = """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"big"},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"a"}]}]}],"resources":{"img://big":{"mime":"image/png","data":"$hugeData"}}}"""
        val response = rawHttp("POST", "/v1/generate", payload.toByteArray(StandardCharsets.UTF_8), mapOf(
            "X-Blitzkrieg-Token" to token, "Connection" to "close",
        ), server.boundPort!!)
        assertEquals(response.body.take(300), 413, response.status)
    }

    @Test fun earlyRejectionClosesKeepAliveConnectionWhileConsumedBodyReusesIt() {
        val server = newServer()
        val port = server.boundPort!!

        // 401 with unread body: server must send Connection: close and close cleanly.
        Socket(BridgeServer.LOOPBACK, port).use { socket ->
            socket.soTimeout = 5_000
            val body = """{"payload":"leftover bytes"}"""
            socket.getOutputStream().write((
                "POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Blitzkrieg-Token: wrong\r\n" +
                    "Content-Type: application/json\r\nContent-Length: ${body.toByteArray().size}\r\n\r\n$body"
                ).toByteArray(StandardCharsets.UTF_8))
            socket.getOutputStream().flush()
            val response = readHttpResponse(socket.getInputStream())
            assertEquals(401, response.status)
            assertEquals("close", response.headers["connection"]?.lowercase())
            assertEquals(-1, socket.getInputStream().read())
        }

        // 411 without Content-Length also closes connection rather than leaving chunk bytes.
        Socket(BridgeServer.LOOPBACK, port).use { socket ->
            socket.soTimeout = 5_000
            socket.getOutputStream().write((
                "POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Blitzkrieg-Token: $token\r\n\r\n"
                ).toByteArray(StandardCharsets.US_ASCII))
            socket.getOutputStream().flush()
            val response = readHttpResponse(socket.getInputStream())
            assertEquals(411, response.status)
            assertEquals("close", response.headers["connection"]?.lowercase())
        }

        // Malformed Content-Length -> 400 with Connection: close.
        Socket(BridgeServer.LOOPBACK, port).use { socket ->
            socket.soTimeout = 5_000
            socket.getOutputStream().write((
                "POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Blitzkrieg-Token: $token\r\nContent-Length: abc\r\n\r\n"
                ).toByteArray(StandardCharsets.US_ASCII))
            socket.getOutputStream().flush()
            val response = readHttpResponse(socket.getInputStream())
            assertEquals(400, response.status)
            assertEquals("close", response.headers["connection"]?.lowercase())
        }

        // Fully consumed body keeps keep-alive reusable across two responses on one socket.
        Socket(BridgeServer.LOOPBACK, port).use { socket ->
            socket.soTimeout = 5_000
            val out = socket.getOutputStream()
            val input = socket.getInputStream()
            val body = contractJson().toByteArray(StandardCharsets.UTF_8)
            out.write((
                "POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Blitzkrieg-Token: $token\r\n" +
                    "Content-Type: application/json\r\nContent-Length: ${body.size}\r\n\r\n"
                ).toByteArray(StandardCharsets.US_ASCII) + body)
            out.flush()
            val first = readHttpResponse(input)
            assertEquals(first.body, 200, first.status)
            assertEquals("COMPLETE", JSONObject(first.body).getString("state"))

            // Malformed JSON with a fully read body also closes safely? No: body consumed -> keep-alive allowed.
            val badJson = "{bad json".toByteArray(StandardCharsets.UTF_8)
            out.write((
                "POST /v1/generate HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Blitzkrieg-Token: $token\r\n" +
                    "Content-Length: ${badJson.size}\r\n\r\n"
                ).toByteArray(StandardCharsets.US_ASCII) + badJson)
            out.flush()
            val second = readHttpResponse(input)
            assertEquals(400, second.status)

            out.write("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
            val third = readHttpResponse(input)
            assertEquals(200, third.status)
        }
    }

    @Test fun bridgeServerCanRestartAfterStopAndGenerateAgain() {
        val server = newServer()
        val first = requestJson(server.boundPort!!, "POST", "/v1/generate", contractJson())
        assertEquals(200, first)
        server.stop()
        server.start()
        assertTrue(server.isRunning)
        val port = server.boundPort!!
        val second = requestJson(port, "POST", "/v1/generate", contractJson())
        assertEquals(200, second)
    }

    @Test fun concurrentCloseDuringSubmitNeverLeavesActiveStuck() {
        val pool = Executors.newFixedThreadPool(2)
        try {
            repeat(30) {
                val store = JobStore(memoryOutput(), jobTimeoutMs = 5_000)
                store.generator = { _, _, _, _ -> GenerationStats(1, 1, 1, "test") }
                stores.add(store)
                val startLatch = CountDownLatch(1)
                val submitted = java.util.Collections.synchronizedList(mutableListOf<String>())
                val f1 = pool.submit {
                    startLatch.await()
                    try { submitted.add(store.submit(sampleContract())) } catch (_: Throwable) { }
                }
                val f2 = pool.submit {
                    startLatch.await()
                    Thread.sleep(1)
                    store.close()
                }
                startLatch.countDown()
                f1.get(3, TimeUnit.SECONDS)
                f2.get(3, TimeUnit.SECONDS)
                assertTrue(store.isClosed)
                submitted.forEach { id ->
                    val job = store.get(id) ?: return@forEach
                    job.settled.await(2, TimeUnit.SECONDS)
                    assertTrue("Job $id stuck in ${job.state}", job.terminal)
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    @Test fun slowHeaderConnectionsAreBoundedByThreadPool() {
        val server = newServer()
        val port = server.boundPort!!
        val sockets = mutableListOf<Socket>()
        try {
            repeat(32) {
                sockets.add(Socket(BridgeServer.LOOPBACK, port).apply {
                    getOutputStream().write("GET /v1/hea".toByteArray())
                    getOutputStream().flush()
                })
            }
            Thread.sleep(400)
            val bridgeThreads = Thread.getAllStackTraces().keys.count {
                it.name == "Bridge-HTTP" && it.isAlive
            }
            assertTrue("Expected bounded Bridge-HTTP threads <= 24, saw $bridgeThreads", bridgeThreads <= 24)
        } finally {
            sockets.forEach { runCatching { it.close() } }
        }
        // Normal health request recovers once pool threads drain closed slow sockets.
        var healthStatus = -1
        var lastError: Throwable? = null
        repeat(15) {
            Thread.sleep(200)
            val attempt = runCatching {
                rawHttp("GET", "/v1/health", ByteArray(0), mapOf("Connection" to "close"), port).status
            }
            healthStatus = attempt.getOrDefault(-1)
            lastError = attempt.exceptionOrNull()
            if (healthStatus == 200) return@repeat
        }
        assertEquals("lastError=$lastError", 200, healthStatus)
    }

    private fun newServer(): BridgeServer {
        val output = memoryOutput()
        val store = JobStore(output)
        store.generator = { contract, _, progress, _ ->
            progress(contract.pages.size, contract.pages.size)
            GenerationStats(contract.pages.size, 100, 1, "test")
        }
        stores.add(store)
        return BridgeServer("0.3.3-test", { token }, output, syncTimeoutMs = 5_000, jobStore = store).also {
            it.start()
            servers.add(it)
        }
    }

    private fun memoryOutput() = object : OutputProvider {
        override fun create(title: String) = object : OutputTransaction {
            private val bytes = ByteArrayOutputStream()
            override val outputStream: OutputStream = bytes
            override fun commit(stats: GenerationStats) = OutputResult("memory://robust", stats.sizeBytes, stats.durationMs, stats.pages)
            override fun abort() = Unit
        }
    }

    private fun sampleContract() = ContractParser.parse(contractJson())

    private fun contractJson() = """
        {"contract":"pdf-blitzkrieg/page-content","version":4,
         "meta":{"title":"Bridge robustness"},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"Hello"}]}]}],"resources":{}}
    """.trimIndent()

    private fun requestJson(port: Int, method: String, path: String, body: String): Int {
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        return rawHttp(method, path, bytes, mapOf("X-Blitzkrieg-Token" to token, "Connection" to "close"), port).status
    }

    private fun rawHttp(method: String, path: String, body: ByteArray, headers: Map<String, String>, port: Int): RawResponse {
        Socket(BridgeServer.LOOPBACK, port).use { socket ->
            socket.soTimeout = 10_000
            val head = buildString {
                append("$method $path HTTP/1.1\r\nHost: 127.0.0.1\r\n")
                headers.forEach { (k, v) -> append("$k: $v\r\n") }
                if (headers.keys.none { it.equals("Content-Length", ignoreCase = true) }) append("Content-Length: ${body.size}\r\n")
                append("\r\n")
            }.toByteArray(StandardCharsets.US_ASCII)
            socket.getOutputStream().write(head + body)
            socket.getOutputStream().flush()
            return readHttpResponse(socket.getInputStream())
        }
    }

    private data class RawResponse(val status: Int, val headers: Map<String, String>, val body: String)

    private fun readHttpResponse(input: InputStream): RawResponse {
        val headBytes = ByteArrayOutputStream()
        var state = 0
        while (state < 4) {
            val b = input.read()
            if (b < 0) throw IllegalStateException("EOF while reading response headers")
            headBytes.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
        }
        val head = headBytes.toString(StandardCharsets.ISO_8859_1).trim()
        val lines = head.split("\r\n")
        val status = lines.first().split(" ")[1].toInt()
        val headers = lines.drop(1).mapNotNull { line ->
            val idx = line.indexOf(':')
            if (idx <= 0) null else line.substring(0, idx).lowercase() to line.substring(idx + 1).trim()
        }.toMap()
        val length = headers["content-length"]?.toIntOrNull() ?: 0
        val content = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val read = input.read(content, offset, length - offset)
            if (read < 0) break
            offset += read
        }
        return RawResponse(status, headers, content.copyOf(offset).toString(StandardCharsets.UTF_8))
    }
}
