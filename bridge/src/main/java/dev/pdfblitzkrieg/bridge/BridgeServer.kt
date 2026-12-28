// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import android.content.Context
import android.content.res.AssetManager
import dev.pdfblitzkrieg.core.ContractException
import dev.pdfblitzkrieg.core.ContractParser
import dev.pdfblitzkrieg.core.ImageLimitException
import dev.pdfblitzkrieg.core.Limits
import dev.pdfblitzkrieg.core.UnsupportedContractVersion
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

class BridgeServer(
    private val appVersion: String,
    tokenProvider: () -> String,
    private val outputProvider: OutputProvider,
    private val syncTimeoutMs: Long = 120_000,
    jobStore: JobStore? = null,
    private val visualTextAssets: AssetManager? = null,
    private val linkContext: Context? = null,
    private val temporaryDirectory: File? = null,
) {
    private val auth = BridgeAuth(tokenProvider)
    @Volatile private var jobs: JobStore = jobStore ?: newJobStore()
    @Volatile private var handler: RequestHandler = RequestHandler(appVersion, auth, jobs, syncTimeoutMs)
    private val lifecycleLock = Any()
    private var server: Httpd? = null
    @Volatile var boundPort: Int? = null; private set

    val isRunning: Boolean get() = synchronized(lifecycleLock) { server?.wasStarted() == true }

    private fun newJobStore() = JobStore(
        outputProvider,
        visualTextAssets = visualTextAssets,
        linkContext = linkContext,
        temporaryDirectory = temporaryDirectory,
    )

    fun start() {
        synchronized(lifecycleLock) {
            if (server?.wasStarted() == true) return
            if (jobs.isClosed) {
                val previous = jobs
                val replacement = newJobStore()
                replacement.generator = previous.generator
                jobs = replacement
            }
            handler = RequestHandler(appVersion, auth, jobs, syncTimeoutMs)
            var lastError: IOException? = null
            for (port in PORTS) {
                val candidate = Httpd(port, handler)
                candidate.setAsyncRunner(BoundedAsyncRunner())
                try {
                    candidate.start(SOCKET_READ_TIMEOUT_MS, false)
                    server = candidate
                    boundPort = port
                    return
                } catch (error: IOException) {
                    lastError = error
                    candidate.stop()
                }
            }
            throw lastError ?: IOException("No local bridge port available")
        }
    }

    fun stop() {
        synchronized(lifecycleLock) {
            server?.stop()
            server = null
            boundPort = null
            jobs.close()
        }
    }

    /** Bounded connection pool: excess sockets are closed immediately instead of spawning threads. */
    private class BoundedAsyncRunner : NanoHTTPD.AsyncRunner {
        private val running: MutableList<NanoHTTPD.ClientHandler> = Collections.synchronizedList(ArrayList())
        private val pool = ThreadPoolExecutor(
            8, 24, 30L, TimeUnit.SECONDS,
            ArrayBlockingQueue(8),
            { runnable -> Thread(runnable, "Bridge-HTTP").apply { isDaemon = true } },
            { _, _ -> throw java.util.concurrent.RejectedExecutionException("Bridge connection pool full") },
        )

        override fun exec(handler: NanoHTTPD.ClientHandler) {
            val task = object : Runnable {
                override fun run() {
                    try { handler.run() } finally { running.remove(handler) }
                }
            }
            running.add(handler)
            try {
                pool.execute(task)
            } catch (error: Throwable) {
                // Never rethrow to NanoHTTPD's accept loop: ServerRunnable only catches IOException,
                // so an unchecked RejectedExecutionException would permanently kill accept().
                running.remove(handler)
                handler.close()
            }
        }

        override fun closed(handler: NanoHTTPD.ClientHandler) { running.remove(handler) }

        override fun closeAll() {
            val snapshot = synchronized(running) { running.toList() }
            snapshot.forEach { it.close() }
            pool.shutdownNow()
            running.clear()
        }
    }

    /** Tracks EOF so an aborted request header cannot trigger NanoHTTPD's Broken-pipe retry loop. */
    private class EofTrackingInputStream(delegate: InputStream) : java.io.FilterInputStream(delegate) {
        @Volatile var eofReached: Boolean = false
            private set

        override fun read(): Int = super.read().also { if (it < 0) eofReached = true }
        override fun read(b: ByteArray, off: Int, len: Int): Int = super.read(b, off, len).also { if (it < 0) eofReached = true }
    }

    private class Httpd(port: Int, private val handler: RequestHandler) : NanoHTTPD(LOOPBACK, port) {
        override fun serve(session: IHTTPSession): Response = handler.handle(session)

        override fun createClientHandler(acceptSocket: java.net.Socket, inputStream: java.io.InputStream): ClientHandler {
            val eofStream = EofTrackingInputStream(inputStream)
            val runner = asyncRunner
            return object : ClientHandler(eofStream, acceptSocket) {
                override fun run() {
                    val tempFiles = tempFileManagerFactory.create()
                    val output = try { acceptSocket.getOutputStream() } catch (_: IOException) { null }
                    try {
                        if (output == null) return
                        val session = HTTPSession(tempFiles, eofStream, output, acceptSocket.inetAddress)
                        while (!acceptSocket.isClosed && !Thread.currentThread().isInterrupted && !eofStream.eofReached) {
                            session.execute()
                        }
                    } catch (_: Throwable) {
                        // Client disconnect, socket close, or idle read timeout: close quietly below.
                    } finally {
                        runCatching { tempFiles.clear() }
                        runCatching { close() }
                        runner.closed(this)
                    }
                }
            }
        }
    }

    private class RequestHandler(
        private val appVersion: String,
        private val auth: BridgeAuth,
        private val jobs: JobStore,
        private val syncTimeoutMs: Long,
    ) {
        fun handle(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
            var bodyFullyConsumed = false
            val response = try {
                when {
                    session.method == NanoHTTPD.Method.OPTIONS && session.uri.startsWith("/v1/") -> preflight(session)
                    session.method == NanoHTTPD.Method.GET && session.uri == "/v1/health" -> json(200, JSONObject()
                        .put("ok", true)
                        .put("appVersion", appVersion)
                        .put("contractVersions", JSONArray(ContractValidator.supportedVersions)))
                    !auth.isAuthorized(session) -> error(401, "Invalid or missing token")
                    session.method == NanoHTTPD.Method.POST && session.uri == "/v1/generate" -> {
                        val generated = generate(session)
                        bodyFullyConsumed = generated.second
                        generated.first
                    }
                    session.method == NanoHTTPD.Method.GET && session.uri == "/v1/jobs" -> json(200, JSONObject()
                        .put("ok", true)
                        .put("jobs", JSONArray().apply { jobs.snapshot().forEach { put(jobs.json(it)) } }))
                    session.method == NanoHTTPD.Method.POST && session.uri.startsWith("/v1/jobs/") && session.uri.endsWith("/cancel") ->
                        cancel(session.uri.removePrefix("/v1/jobs/").removeSuffix("/cancel"))
                    session.method == NanoHTTPD.Method.GET && session.uri.startsWith("/v1/jobs/") -> job(session.uri.removePrefix("/v1/jobs/"))
                    else -> error(404, "Not found")
                }
            } catch (error: Throwable) {
                when (error) {
                    is UnsupportedContractVersion -> json(415, JSONObject()
                        .put("error", "Unsupported contract version")
                        .put("supportedVersions", JSONArray(ContractValidator.supportedVersions)))
                    is ImageLimitException -> error(413, error.message ?: "Image exceeds 5 MiB")
                    is ContractException, is JSONException, is IllegalArgumentException ->
                        error(400, (error.message ?: "Invalid request").take(300))
                    else -> error(500, error.message ?: error.javaClass.simpleName)
                }
            }
            val contentLength = header(session, "Content-Length")?.toLongOrNull()
            val hasTransferEncoding = header(session, "Transfer-Encoding") != null
            val unreadBody = hasTransferEncoding ||
                (contentLength != null && contentLength != 0L && !bodyFullyConsumed) ||
                (session.method == NanoHTTPD.Method.POST && !bodyFullyConsumed)
            if (unreadBody) response.closeConnection(true)
            return response
        }

        private fun generate(session: NanoHTTPD.IHTTPSession): Pair<NanoHTTPD.Response, Boolean> {
            // Read raw bytes ourselves: parseBody() uses Content-Type charset (US-ASCII default).
            if (header(session, "Transfer-Encoding") != null) {
                return error(400, "Transfer-Encoding is not supported; use Content-Length") to false
            }
            val lengthHeader = header(session, "Content-Length")
                ?: return error(411, "Content-Length required") to false
            val declaredLength = lengthHeader.toLongOrNull()
                ?: return error(400, "Invalid Content-Length") to false
            if (declaredLength > Limits.REQUEST_BYTES) return error(413, "Request body exceeds 50 MiB") to false
            if (declaredLength < 0) return error(400, "Invalid Content-Length") to false
            val raw = try {
                readBody(session, declaredLength)
            } catch (error: IOException) {
                return error(400, "Request body truncated or timed out") to false
            }
            if (raw.size.toLong() != declaredLength) {
                return error(400, "Request body truncated or unreadable") to false
            }
            // Body is now completely drained from the socket; JSON failures below keep keep-alive safe.
            val bodyConsumed = true
            val body = try {
                decodeUtf8(raw)
            } catch (error: CharacterCodingException) {
                return error(400, "Request body is not valid UTF-8") to bodyConsumed
            }

            val contract = try { ContractValidator.validate(body) } catch (error: Throwable) {
                return when (error) {
                    is UnsupportedContractVersion -> json(415, JSONObject()
                        .put("error", "Unsupported contract version")
                        .put("supportedVersions", JSONArray(ContractValidator.supportedVersions))) to bodyConsumed
                    is ImageLimitException -> error(413, error.message ?: "Image exceeds 5 MiB") to bodyConsumed
                    is ContractException, is JSONException, is IllegalArgumentException ->
                        error(400, (error.message ?: "Invalid contract").take(300)) to bodyConsumed
                    else -> error(500, (error.message ?: error.javaClass.simpleName).take(300)) to bodyConsumed
                }
            }
            val id = try { jobs.submit(contract) } catch (error: JobBusyException) {
                return error(409, error.message ?: "Another PDF generation is active") to bodyConsumed
            } catch (error: IllegalStateException) {
                return error(503, error.message ?: "Bridge job store unavailable") to bodyConsumed
            }
            val job = jobs.await(id, syncTimeoutMs)
            if (job == null) {
                val existing = jobs.get(id) ?: return error(404, "Unknown job") to bodyConsumed
                return json(200, jobs.json(existing)) to bodyConsumed
            }
            if (!job.terminal) return json(202, jobs.json(job)) to bodyConsumed
            return when (job.state) {
                JobStore.State.COMPLETE -> json(200, jobs.json(job)) to bodyConsumed
                JobStore.State.CANCELLED -> json(200, jobs.json(job)) to bodyConsumed
                else -> error(500, job.reason ?: "Generation failed") to bodyConsumed
            }
        }

        private fun cancel(id: String): NanoHTTPD.Response {
            val job = jobs.cancel(id) ?: return error(404, "Unknown job")
            return json(200, jobs.json(job))
        }

        private fun job(id: String): NanoHTTPD.Response {
            val job = jobs.get(id) ?: return error(404, "Unknown job")
            return json(200, jobs.json(job))
        }

        private fun header(session: NanoHTTPD.IHTTPSession, name: String): String? =
            session.headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

        private fun readBody(session: NanoHTTPD.IHTTPSession, expected: Long): ByteArray {
            val input = session.inputStream
            val buffer = ByteArray(expected.toInt())
            val deadline = System.nanoTime() + BODY_READ_DEADLINE_MS * 1_000_000L
            var offset = 0
            while (offset < expected) {
                if (System.nanoTime() > deadline) throw SocketTimeoutException("Request body read deadline exceeded")
                val read = input.read(buffer, offset, (expected - offset).toInt())
                if (read < 0) break
                offset += read
            }
            return buffer.copyOf(offset)
        }

        private fun preflight(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
            val status = NanoHTTPD.Response.Status.lookup(204) ?: NanoHTTPD.Response.Status.INTERNAL_ERROR
            return NanoHTTPD.newFixedLengthResponse(status, "text/plain", "").apply {
                addHeader("Access-Control-Allow-Origin", "*")
                addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                addHeader("Access-Control-Allow-Headers", "Content-Type, X-Blitzkrieg-Token")
                addHeader("Access-Control-Max-Age", "600")
                if (header(session, "Access-Control-Request-Private-Network")?.equals("true", ignoreCase = true) == true) {
                    addHeader("Access-Control-Allow-Private-Network", "true")
                }
            }
        }

        private fun json(code: Int, body: JSONObject): NanoHTTPD.Response {
            val status = NanoHTTPD.Response.Status.lookup(code) ?: NanoHTTPD.Response.Status.INTERNAL_ERROR
            // fetch fallback is constrained by normal CORS and the same token;
            // no credentials, LAN binding, URL refetch, or body logging are added.
            return NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", body.toString()).apply {
                addHeader("Access-Control-Allow-Origin", "*")
            }
        }

        private fun error(code: Int, message: String): NanoHTTPD.Response =
            json(code, JSONObject().put("error", message).put("ok", false))
    }

    companion object {
        const val LOOPBACK = "127.0.0.1"
        val PORTS = 47500..47510
        private const val SOCKET_READ_TIMEOUT_MS = 5_000
        private const val BODY_READ_DEADLINE_MS = 20_000L
        private val STRICT_UTF8 = StandardCharsets.UTF_8.newDecoder().apply {
            onMalformedInput(CodingErrorAction.REPORT)
            onUnmappableCharacter(CodingErrorAction.REPORT)
        }

        // CharsetDecoder is stateful and not thread-safe; serialize reuse of the preconfigured decoder.
        private fun decodeUtf8(bytes: ByteArray): String = synchronized(STRICT_UTF8) {
            STRICT_UTF8.decode(ByteBuffer.wrap(bytes)).toString()
        }
    }
}
