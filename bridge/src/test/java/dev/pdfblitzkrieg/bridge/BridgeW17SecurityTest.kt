// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.GenerationStats
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** W17 bridge hardening tests over real loopback sockets. */
class BridgeW17SecurityTest {
    private val servers = mutableListOf<BridgeServer>()
    private val stores = mutableListOf<JobStore>()
    private val token = "w17-security-token"

    @After fun tearDown() {
        servers.forEach { it.stop() }
        stores.forEach { it.close() }
    }

    @Test fun extensionOriginGetsExactEchoAndPnaWhileWebOriginGetsNeither() {
        val server = newServer()
        val ext = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        val extResponse = request(server.boundPort!!, "GET", "/v1/health", headers = mapOf("Origin" to ext))
        assertEquals(200, extResponse.status)
        assertEquals(ext, extResponse.headers["access-control-allow-origin"])
        assertTrue(extResponse.headers.containsKey("vary"))

        val webResponse = request(server.boundPort!!, "GET", "/v1/health", headers = mapOf("Origin" to "https://evil.example"))
        assertEquals(200, webResponse.status)
        assertNull(webResponse.headers["access-control-allow-origin"])
        assertNull(webResponse.headers["access-control-allow-private-network"])

        val webTokenFetch = request(
            server.boundPort!!, "POST", "/v1/generate",
            body = contractJson(),
            headers = mapOf("Origin" to "https://evil.example", "X-Blitzkrieg-Token" to token),
        )
        assertEquals(200, webTokenFetch.status)
        assertNull("Web origin response must never carry ACAO even when request succeeds", webTokenFetch.headers["access-control-allow-origin"])

        val extPreflight = request(server.boundPort!!, "OPTIONS", "/v1/generate", headers = mapOf(
            "Origin" to ext,
            "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "content-type, x-blitzkrieg-token, x-blitzkrieg-client",
            "Access-Control-Request-Private-Network" to "true",
        ))
        assertEquals(204, extPreflight.status)
        assertEquals(ext, extPreflight.headers["access-control-allow-origin"])
        assertEquals("true", extPreflight.headers["access-control-allow-private-network"])
        assertEquals("GET, POST", extPreflight.headers["access-control-allow-methods"])
        val allowHeaders = extPreflight.headers["access-control-allow-headers"]!!
        assertTrue("Allow-Headers must include X-Blitzkrieg-Client: $allowHeaders",
            allowHeaders.split(',').any { it.trim().equals("X-Blitzkrieg-Client", ignoreCase = true) })

        val extBadHeaderPreflight = request(server.boundPort!!, "OPTIONS", "/v1/generate", headers = mapOf(
            "Origin" to ext,
            "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "x-attack-header",
        ))
        assertEquals(403, extBadHeaderPreflight.status)

        val extBadMethodPreflight = request(server.boundPort!!, "OPTIONS", "/v1/generate", headers = mapOf(
            "Origin" to ext,
            "Access-Control-Request-Method" to "DELETE",
        ))
        assertEquals(403, extBadMethodPreflight.status)
    }

    @Test fun preflightAllowHeadersDeriveFromSameWhitelistAsRequestValidation() {
        val server = newServer()
        val port = server.boundPort!!
        val ext = "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        val expected = BridgeServer.CORS_ALLOW_HEADERS.map { it.lowercase() }.toSet()
        assertTrue("Whitelist must include client header", "x-blitzkrieg-client" in expected)

        for (header in BridgeServer.CORS_ALLOW_HEADERS + "X-BLITZKRIEG-CLIENT") {
            val res = request(port, "OPTIONS", "/v1/generate", headers = mapOf(
                "Origin" to ext,
                "Access-Control-Request-Method" to "POST",
                "Access-Control-Request-Headers" to header,
            ))
            assertEquals("Preflight must allow $header", 204, res.status)
            val allow = res.headers["access-control-allow-headers"]!!.split(',').map { it.trim().lowercase() }.toSet()
            assertEquals(expected, allow)
            assertTrue(allow.contains("x-blitzkrieg-client"))
        }

        val combined = request(port, "OPTIONS", "/v1/generate", headers = mapOf(
            "Origin" to ext,
            "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to BridgeServer.CORS_ALLOW_HEADERS.joinToString(", "),
        ))
        assertEquals(204, combined.status)
        assertEquals(expected,
            combined.headers["access-control-allow-headers"]!!.split(',').map { it.trim().lowercase() }.toSet())

        val rejected = request(port, "OPTIONS", "/v1/generate", headers = mapOf(
            "Origin" to ext,
            "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "x-unlisted-header",
        ))
        assertEquals(403, rejected.status)
    }

    @Test fun nullOriginAndForbiddenSchemesNeverReceiveCorsAndDisallowedSchemesAre403() {
        val server = newServer()
        val port = server.boundPort!!
        val nullOrigin = request(port, "GET", "/v1/health", headers = mapOf("Origin" to "null"))
        assertEquals(200, nullOrigin.status)
        assertNull(nullOrigin.headers["access-control-allow-origin"])
        assertEquals(403, request(port, "OPTIONS", "/v1/generate", headers = mapOf("Origin" to "null")).status)

        listOf("file://", "file:///sdcard/a", "javascript:alert(1)", "data:text/html,x", "intent://scan", "about:blank", "https://evil.example/path").forEach { origin ->
            val res = request(port, "GET", "/v1/health", headers = mapOf("Origin" to origin))
            assertEquals("Origin $origin must be 403, body=${res.body}", 403, res.status)
            assertNull(res.headers["access-control-allow-origin"])
            assertEquals("FORBIDDEN_ORIGIN", JSONObject(res.body).getString("code"))
        }
    }

    @Test fun methodPathAndJobIdWhitelistsEnforced() {
        val server = newServer()
        val port = server.boundPort!!
        for (method in listOf("PUT", "DELETE", "PATCH", "HEAD")) {
            val res = request(port, method, "/v1/generate", headers = mapOf("X-Blitzkrieg-Token" to token))
            assertEquals("method=$method", 405, res.status)
            assertEquals("GET, POST, OPTIONS", res.headers["allow"])
            assertEquals("close", res.headers["connection"]?.lowercase())
        }

        val badPaths = listOf(
            "/v1/jobs/../health",
            "/v1/jobs/..%2f..%2fetc",
            "/v1/jobs/%252e%252e",
            "/v1/jobs/a%5cb",
            "/v1//jobs",
        )
        for (path in badPaths) {
            val res = request(port, "GET", path, headers = mapOf("X-Blitzkrieg-Token" to token))
            assertEquals("path=$path body=${res.body}", 400, res.status)
            assertEquals("INVALID_PATH", JSONObject(res.body).getString("code"))
        }

        for (badIdPath in listOf("/v1/jobs/bad!id", "/v1/jobs/" + "a".repeat(65))) {
            val invalidId = request(port, "GET", badIdPath, headers = mapOf("X-Blitzkrieg-Token" to token))
            assertEquals(400, invalidId.status)
            assertEquals("INVALID_JOB_ID", JSONObject(invalidId.body).getString("code"))
        }

        // Known job routes with the wrong HTTP method must return 405 before shape validation.
        val cancelWrongMethod = request(port, "GET", "/v1/jobs/active/cancel", headers = mapOf("X-Blitzkrieg-Token" to token))
        assertEquals(405, cancelWrongMethod.status)
        assertEquals("METHOD_NOT_ALLOWED", JSONObject(cancelWrongMethod.body).getString("code"))
        val jobWrongMethod = request(port, "POST", "/v1/jobs/active", body = "{}", headers = mapOf("X-Blitzkrieg-Token" to token))
        assertEquals(405, jobWrongMethod.status)
        assertEquals("METHOD_NOT_ALLOWED", JSONObject(jobWrongMethod.body).getString("code"))

        val notFound = request(port, "POST", "/v1/jobs/not-a-job/cancel", body = "{}", headers = mapOf("X-Blitzkrieg-Token" to token))
        assertEquals(404, notFound.status)
    }

    @Test fun httpErrorsAreFixedSanitizedCodesWithoutExceptionMessagesOrRefs() {
        val server = newServer()
        val port = server.boundPort!!
        val badContract = JSONObject(contractJson())
            .put("meta", JSONObject().put("title", "x").put("sourceUrl", "javascript:alert('secret-payload')"))
            .toString()
        val bad = request(port, "POST", "/v1/generate", body = badContract, headers = mapOf("X-Blitzkrieg-Token" to token))
        assertEquals(400, bad.status)
        assertEquals("INVALID_REQUEST", JSONObject(bad.body).getString("code"))
        assertEquals("Invalid request payload", JSONObject(bad.body).getString("error"))
        assertFalse(bad.body.contains("secret-payload"))
        assertFalse(bad.body.contains("sourceUrl"))

        val huge = "A".repeat(7_200_000)
        val big = request(
            port, "POST", "/v1/generate",
            body = """{"contract":"pdf-blitzkrieg/page-content","version":4,"meta":{"title":"x"},"pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"a"}]}]}],"resources":{"img://private-ref-secret":{"mime":"image/png","data":"$huge"}}}""",
            headers = mapOf("X-Blitzkrieg-Token" to token),
        )
        assertEquals(413, big.status)
        assertEquals("IMAGE_LIMIT_EXCEEDED", JSONObject(big.body).getString("code"))
        assertFalse(big.body.contains("private-ref-secret"))

        val old = request(
            port, "POST", "/v1/generate",
            body = """{"contract":"pdf-blitzkrieg/page-content","version":1,"pages":[{"blocks":[{"type":"heading","level":1,"text":"secret-heading"}]}]}""",
            headers = mapOf("X-Blitzkrieg-Token" to token),
        )
        assertEquals(415, old.status)
        val oldJson = JSONObject(old.body)
        assertEquals(true, oldJson.getBoolean("upgradeRequired"))
        assertEquals(4, oldJson.getJSONArray("supportedVersions").getInt(0))
        assertFalse(old.body.contains("secret-heading"))
        assertTrue(oldJson.getString("error").contains("upgrade"))
    }

    @Test fun jobStoreSanitizesFailureReasonAndHashesSourceUrlWithoutStoringUrl() {
        val sourceUrl = "https://private-portal.example.internal/salary/sheet?token=topsecret123"
        val rawSecret = "ENOSPC at /data/user/0/dev.pdfblitzkrieg/secret.txt?token=topsecret123 https://leak.example/x"
        val store = JobStore(memoryOutput())
        stores += store
        store.generator = { _, _, _, _ -> throw IOException(rawSecret) }
        val id = store.submit(
            dev.pdfblitzkrieg.core.PageContentContract(
                dev.pdfblitzkrieg.core.Meta("Audit", sourceUrl = sourceUrl),
                listOf(dev.pdfblitzkrieg.core.PageContent(listOf(dev.pdfblitzkrieg.core.Block.Paragraph(listOf(dev.pdfblitzkrieg.core.TextRun("body")))))),
                emptyMap(),
                losses = listOf(dev.pdfblitzkrieg.core.LossEntry(
                    code = "OPAQUE_REGION", count = 3, bbox = dev.pdfblitzkrieg.core.SourceRect(1f, 2f, 10f, 10f),
                    mechanism = "M1", reason = "opaque",
                )),
            ),
        )
        val job = store.await(id, 3_000)!!
        assertEquals(JobStore.State.FAILED, job.state)
        val rendered = store.json(job).toString()
        for (forbidden in listOf(rawSecret, "ENOSPC", "/data/user", "topsecret123", "private-portal.example.internal", "leak.example")) {
            assertFalse("Leaked $forbidden in $rendered", rendered.contains(forbidden))
        }
        val expectedSha = MessageDigest.getInstance("SHA-256").digest(sourceUrl.toByteArray(StandardCharsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        assertEquals(expectedSha, JSONObject(rendered).getString("sourceUrlSha256"))
        assertEquals(1, JSONObject(rendered).getInt("lossEntries"))
        assertEquals(3, JSONObject(rendered).getInt("lossCount"))
        assertEquals("U_sem", JSONObject(rendered).getString("coverageClass"))
        assertEquals("NOT_RUN", JSONObject(rendered).getString("attestationStatus"))
        assertTrue(job.reason!!.isNotBlank())

        val redacted = ErrorSanitizer.redactForLog("failed https://example.com/a?token=abc\n\t" + "b".repeat(64))
        assertFalse(redacted.contains("https://"))
        assertFalse(redacted.contains("token=abc"))
        assertFalse(redacted.contains("\n"))
        assertFalse(redacted.contains("b".repeat(32)))
        assertTrue(redacted.length <= 120)
    }

    private fun contractJson() = """
        {"contract":"pdf-blitzkrieg/page-content","version":4,
         "meta":{"title":"W17 test","scriptVersion":"0.4.0-rc.10"},
         "pages":[{"blocks":[{"type":"paragraph","runs":[{"text":"Hello"}]}]}],"resources":{}}
    """.trimIndent()

    private fun newServer(): BridgeServer {
        val output = memoryOutput()
        val store = JobStore(output)
        stores += store
        store.generator = { contract, _, progress, _ ->
            progress(contract.pages.size, contract.pages.size)
            GenerationStats(contract.pages.size, 10, 1, "test")
        }
        val server = BridgeServer("0.4.0-rc.10", { token }, output, syncTimeoutMs = 5_000, jobStore = store)
        server.start()
        servers += server
        return server
    }

    private fun memoryOutput() = object : OutputProvider {
        override fun create(title: String) = object : OutputTransaction {
            private val bytes = ByteArrayOutputStream()
            override val outputStream: OutputStream = bytes
            override fun commit(stats: GenerationStats) = OutputResult("memory://w17", stats.sizeBytes, stats.durationMs, stats.pages)
            override fun abort() = Unit
        }
    }

    private class Raw(val status: Int, val headers: Map<String, String>, val body: String)

    private fun request(
        port: Int,
        method: String,
        path: String,
        body: String = "",
        headers: Map<String, String> = emptyMap(),
    ): Raw {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 10_000
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            val head = buildString {
                append("$method $path HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n")
                for ((key, value) in headers) append("$key: $value\r\n")
                if (method == "POST") append("Content-Type: application/json\r\n")
                append("Content-Length: ${bytes.size}\r\n\r\n")
            }
            val out = socket.getOutputStream()
            out.write(head.toByteArray(StandardCharsets.US_ASCII) + bytes)
            out.flush()
            val raw = socket.getInputStream().readBytes().toString(StandardCharsets.UTF_8)
            val headPart = raw.substringBefore("\r\n\r\n")
            val status = headPart.lineSequence().first().split(" ")[1].toInt()
            val respHeaders = headPart.lineSequence().drop(1).mapNotNull { line ->
                val colon = line.indexOf(':')
                if (colon < 1) null else line.substring(0, colon).lowercase() to line.substring(colon + 1).trim()
            }.toMap()
            return Raw(status, respHeaders, raw.substringAfter("\r\n\r\n"))
        }
    }
}
