// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.Intent
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pdfblitzkrieg.bridge.BridgeServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.HttpURLConnection
import java.net.URL

@RunWith(AndroidJUnit4::class)
class BridgeEndToEndTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun contractToMediaStoreAndReadablePdfBytes() {
        val tokens = TokenStore(context)
        val server = BridgeServer(BuildConfig.VERSION_NAME, tokens::token, OutputStore(context), 20_000)
        server.start()
        var resultUri: Uri? = null
        try {
            val health = request(server.boundPort!!, "GET", "/v1/health")
            assertEquals(health.second, 200, health.first)
            assertTrue(JSONObject(health.second).getBoolean("ok"))

            val body = """
                {"contract":"pdf-blitzkrieg/page-content","version":4,
                 "meta":{"title":"Bridge instrumentation"},"pages":[{"blocks":[
                   {"type":"heading","level":1,"text":"End to end"},
                   {"type":"paragraph","runs":[{"text":"Loopback request to MediaStore bytes."}]},
                   {"type":"table","rows":[["Check","State"],["Bridge","Passed"]],"headerRow":true}
                 ]}],"resources":{}}
            """.trimIndent()
            val response = request(server.boundPort!!, "POST", "/v1/generate", body, tokens.token())
            assertEquals(response.second, 200, response.first)
            val json = JSONObject(response.second)
            assertEquals("COMPLETE", json.getString("state"))
            assertTrue(json.getLong("sizeBytes") > 1_000)
            resultUri = Uri.parse(json.getString("uri"))
            val bytes = context.contentResolver.openInputStream(resultUri)!!.use { it.readBytes() }
            assertEquals("%PDF", bytes.copyOfRange(0, 4).toString(Charsets.US_ASCII))
        } finally {
            server.stop()
            resultUri?.let { try { context.contentResolver.delete(it, null, null) } catch (_: Throwable) { } }
        }
    }

    @Test fun shareAndDeepLinkFallbacksAreRealIntents() {
        val share = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "Shared title")
            .putExtra(Intent.EXTRA_TEXT, "First paragraph\n\nSecond paragraph")
        val payload = ShareInlet.extract(share)!!
        assertEquals("Shared title", payload.title)
        assertEquals(1, payload.toContract().pages.size)

        val withCharset = Intent(Intent.ACTION_SEND).setType("text/plain; charset=utf-8")
            .putExtra(Intent.EXTRA_TEXT, "Charset parameter should be accepted")
        assertTrue(ShareInlet.extract(withCharset) != null)

        val deepLink = Intent(Intent.ACTION_VIEW, Uri.parse("blitzkrieg://generate"))
        assertTrue(DeepLinkInlet.isGenerate(deepLink))
        assertTrue(DeepLinkInlet.isGenerate(Intent(Intent.ACTION_VIEW, Uri.parse("pdfblitzkrieg://connect"))))
        assertEquals(null, DeepLinkInlet.token(Intent(Intent.ACTION_VIEW, Uri.parse("pdfblitzkrieg://connect?token=" + "中".repeat(40)))))
    }

    private fun request(port: Int, method: String, path: String, body: String = "", token: String = ""): Pair<Int, String> {
        val connection = (URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 30_000
            if (token.isNotEmpty()) setRequestProperty("X-Blitzkrieg-Token", token)
        }
        if (body.isNotEmpty()) {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        }
        val status = connection.responseCode
        val stream = if (status >= 400) connection.errorStream else connection.inputStream
        val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
        connection.disconnect()
        return status to text
    }
}
