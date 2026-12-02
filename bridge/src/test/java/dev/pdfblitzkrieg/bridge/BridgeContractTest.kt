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

class BridgeContractTest {
    private lateinit var server: BridgeServer
    private val token = "test-token"

    @Before fun start() {
        server = BridgeServer("0.1.0-test", { token }, memoryOutput(), syncTimeoutMs = 5_000)
        server.start()
    }

    @After fun stop() { server.stop() }

    @Test fun healthIdentifiesAppWithoutLeakingToken() {
        val response = request("GET", "/v1/health")
        assertEquals(200, response.status)
        assertTrue(response.body.contains("\"appVersion\":\"0.1.0-test\""))
        assertTrue(!response.body.contains(token))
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
        val response = request("POST", "/v1/generate", body = contract(version = 2), token = token)
        assertEquals(415, response.status)
        assertTrue(response.body.contains("supportedVersions"))
    }

    @Test fun malformedContractIs400NotInternalError() {
        val response = request("POST", "/v1/generate", body = "{}", token = token)
        assertEquals(400, response.status)
    }

    @Test fun generationFailureSettlesAs500() {
        val response = request("POST", "/v1/generate", body = contract(), token = token)
        assertEquals(500, response.status)
        assertTrue(response.body.contains("error"))
    }

    private fun contract(version: Int = 1) = """
        {"contract":"pdf-blitzkrieg/page-content","version":$version,
         "meta":{"title":"Bridge test"},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"Hello"}]}]}],"resources":{}}
    """.trimIndent()

    private data class Raw(val status: Int, val body: String)

    private fun request(method: String, path: String, body: String = "", token: String? = null, declaredLength: Long? = null): Raw {
        Socket(BridgeServer.LOOPBACK, server.boundPort!!).use { socket ->
            socket.soTimeout = 10_000
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            val headers = buildString {
                append("$method $path HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n")
                if (token != null) append("X-Blitzkrieg-Token: $token\r\n")
                if (body.isNotEmpty() || method == "POST") append("Content-Type: application/json\r\n")
                append("Content-Length: ${declaredLength ?: bytes.size}\r\n\r\n")
            }
            socket.getOutputStream().write(headers.toByteArray() + bytes)
            socket.getOutputStream().flush()
            val raw = socket.getInputStream().readBytes().toString(StandardCharsets.UTF_8)
            val status = raw.lineSequence().first().split(" ")[1].toInt()
            return Raw(status, raw.substringAfter("\r\n\r\n"))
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
}
