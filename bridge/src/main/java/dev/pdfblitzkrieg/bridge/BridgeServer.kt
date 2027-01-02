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
    private val auditStore: AuditRecordStore? = null,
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
        auditStore = auditStore,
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

    private data class OriginDecision(
        val allowed: Boolean,
        val echoCors: Boolean,
        val origin: String?,
    )

    private class RequestHandler(
        private val appVersion: String,
        private val auth: BridgeAuth,
        private val jobs: JobStore,
        private val syncTimeoutMs: Long,
    ) {
        fun handle(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
            val originDecision = classifyOrigin(header(session, "Origin"))
            val dispatched: Pair<NanoHTTPD.Response, Boolean> = try {
                dispatch(session, originDecision)
            } catch (error: Throwable) {
                when (error) {
                    is UnsupportedContractVersion -> contractVersionError(originDecision) to false
                    is ImageLimitException -> error(413, "IMAGE_LIMIT_EXCEEDED", originDecision) to false
                    is ContractException, is JSONException, is IllegalArgumentException ->
                        error(400, "INVALID_REQUEST", originDecision) to false
                    else -> error(500, "INTERNAL_ERROR", originDecision) to false
                }
            }
            val response = dispatched.first
            val bodyFullyConsumed = dispatched.second
            val contentLength = header(session, "Content-Length")?.toLongOrNull()
            val hasTransferEncoding = header(session, "Transfer-Encoding") != null
            val unreadBody = hasTransferEncoding ||
                (contentLength != null && contentLength != 0L && !bodyFullyConsumed) ||
                (session.method == NanoHTTPD.Method.POST && !bodyFullyConsumed)
            if (unreadBody) response.closeConnection(true)
            return response
        }

        private fun dispatch(
            session: NanoHTTPD.IHTTPSession,
            originDecision: OriginDecision,
        ): Pair<NanoHTTPD.Response, Boolean> {
            val uri = session.uri ?: ""
            if (!originDecision.allowed) return error(403, "FORBIDDEN_ORIGIN", originDecision) to false
            if (!isValidPath(uri)) return error(400, "INVALID_PATH", originDecision) to false
            if (session.method != NanoHTTPD.Method.GET &&
                session.method != NanoHTTPD.Method.POST &&
                session.method != NanoHTTPD.Method.OPTIONS
            ) {
                return methodNotAllowed(originDecision) to false
            }
            if (session.method == NanoHTTPD.Method.OPTIONS) {
                return preflight(session, uri, originDecision) to false
            }
            if (uri == "/v1/health" && session.method == NanoHTTPD.Method.GET) {
                return json(200, JSONObject()
                    .put("ok", true)
                    .put("appVersion", appVersion)
                    .put("contractVersions", JSONArray(ContractValidator.supportedVersions)), originDecision) to false
            }
            if (!auth.isAuthorized(session)) return error(401, "INVALID_TOKEN", originDecision) to false

            return when {
                uri == "/v1/generate" && session.method == NanoHTTPD.Method.POST -> generate(session, originDecision)
                uri == "/v1/jobs" && session.method == NanoHTTPD.Method.GET -> json(200, JSONObject()
                    .put("ok", true)
                    .put("jobs", JSONArray().apply { jobs.snapshot().forEach { put(jobs.json(it)) } }), originDecision) to false
                uri.startsWith("/v1/jobs/") -> jobRoute(session, uri, originDecision)
                else -> error(404, "NOT_FOUND", originDecision) to false
            }
        }

        private fun jobRoute(
            session: NanoHTTPD.IHTTPSession,
            uri: String,
            originDecision: OriginDecision,
        ): Pair<NanoHTTPD.Response, Boolean> {
            val cancelMatch = JOB_CANCEL_PATH.find(uri)
            val getMatch = JOB_PATH.find(uri)
            // Method dispatch precedes INVALID_JOB_ID shape checks: GET /v1/jobs/active/cancel and
            // POST /v1/jobs/active are method mismatches (405), not malformed job IDs (400).
            if (cancelMatch != null) {
                return if (session.method == NanoHTTPD.Method.POST) cancel(cancelMatch.groupValues[1], originDecision) to false
                else methodNotAllowed(originDecision) to false
            }
            if (getMatch != null) {
                return if (session.method == NanoHTTPD.Method.GET) job(getMatch.groupValues[1], originDecision) to false
                else methodNotAllowed(originDecision) to false
            }
            val shapeOnly = JOB_SHAPE_REGEX.matches(uri)
            return when {
                shapeOnly -> error(400, "INVALID_JOB_ID", originDecision) to false
                (uri.matches(Regex("^/v1/jobs/[A-Za-z0-9-]+(/cancel)?$"))) ->
                    methodNotAllowed(originDecision) to false
                else -> error(404, "NOT_FOUND", originDecision) to false
            }
        }

        private fun isValidPath(uri: String): Boolean {
            if (uri.isEmpty() || uri.length > MAX_PATH_CHARS || !uri.startsWith("/")) return false
            if (!uri.startsWith("/v1/") && uri != "/v1") return false
            if (uri.contains("..") || uri.contains('\\') || uri.contains('%') || uri.contains("//")) return false
            if (uri.endsWith("/")) return false
            return uri.none { it.code <= 0x20 || it.code == 0x7f }
        }

        private fun classifyOrigin(origin: String?): OriginDecision {
            if (origin == null || origin.isEmpty()) return OriginDecision(true, false, null)
            if (origin == "null") return OriginDecision(true, false, null)
            if (origin.length > 512 || origin.any { it.code <= 0x20 || it.code == 0x7f }) {
                return OriginDecision(false, false, null)
            }
            if (EXTENSION_ORIGIN_REGEX.matches(origin)) {
                return OriginDecision(true, true, origin)
            }
            if (origin.startsWith("http://") || origin.startsWith("https://")) {
                val parsed = try { java.net.URI(origin) } catch (_: Exception) { return OriginDecision(false, false, null) }
                val scheme = parsed.scheme?.lowercase()
                if (scheme !in setOf("http", "https") || parsed.host.isNullOrBlank() ||
                    parsed.userInfo != null || !parsed.query.isNullOrEmpty() || !parsed.fragment.isNullOrEmpty() ||
                    (!parsed.rawPath.isNullOrEmpty() && parsed.rawPath != "/")
                ) {
                    return OriginDecision(false, false, null)
                }
                // Ordinary web origins may still reach the token-gated API via GM_xmlhttpRequest,
                // but never receive Access-Control-Allow-Origin or PNA (browser fetch cannot read responses).
                return OriginDecision(true, false, origin)
            }
            return OriginDecision(false, false, null)
        }

        private fun generate(
            session: NanoHTTPD.IHTTPSession,
            originDecision: OriginDecision,
        ): Pair<NanoHTTPD.Response, Boolean> {
            // Read raw bytes ourselves: parseBody() uses Content-Type charset (US-ASCII default).
            if (header(session, "Transfer-Encoding") != null) {
                return error(400, "UNSUPPORTED_TRANSFER_ENCODING", originDecision) to false
            }
            val lengthHeader = header(session, "Content-Length")
                ?: return error(411, "INVALID_CONTENT_LENGTH", originDecision) to false
            val declaredLength = lengthHeader.toLongOrNull()
                ?: return error(400, "INVALID_CONTENT_LENGTH", originDecision) to false
            if (declaredLength > Limits.REQUEST_BYTES) return error(413, "REQUEST_TOO_LARGE", originDecision) to false
            if (declaredLength < 0 || declaredLength > Int.MAX_VALUE) {
                return error(400, "INVALID_CONTENT_LENGTH", originDecision) to false
            }
            val raw = try {
                readBody(session, declaredLength)
            } catch (error: IOException) {
                return error(400, "BODY_READ_FAILED", originDecision) to false
            }
            if (raw.size.toLong() != declaredLength) {
                return error(400, "BODY_READ_FAILED", originDecision) to false
            }
            // Body is now completely drained from the socket; JSON failures below keep keep-alive safe.
            val bodyConsumed = true
            val body = try {
                decodeUtf8(raw)
            } catch (error: CharacterCodingException) {
                return error(400, "INVALID_UTF8", originDecision) to bodyConsumed
            }

            val contract = try { ContractValidator.validate(body) } catch (error: Throwable) {
                return when (error) {
                    is UnsupportedContractVersion -> contractVersionError(originDecision) to bodyConsumed
                    is ImageLimitException -> error(413, "IMAGE_LIMIT_EXCEEDED", originDecision) to bodyConsumed
                    is ContractException, is JSONException, is IllegalArgumentException ->
                        error(400, "INVALID_REQUEST", originDecision) to bodyConsumed
                    else -> error(500, "INTERNAL_ERROR", originDecision) to bodyConsumed
                }
            }
            val id = try { jobs.submit(contract) } catch (error: JobBusyException) {
                return error(409, "JOB_BUSY", originDecision) to bodyConsumed
            } catch (error: IllegalStateException) {
                return error(503, "JOB_STORE_UNAVAILABLE", originDecision) to bodyConsumed
            }
            val job = jobs.await(id, syncTimeoutMs)
            if (job == null) {
                val existing = jobs.get(id) ?: return error(404, "NOT_FOUND", originDecision) to bodyConsumed
                return json(200, jobs.json(existing), originDecision) to bodyConsumed
            }
            if (!job.terminal) return json(202, jobs.json(job), originDecision) to bodyConsumed
            return when (job.state) {
                JobStore.State.COMPLETE -> json(200, jobs.json(job), originDecision) to bodyConsumed
                JobStore.State.CANCELLED -> json(200, jobs.json(job), originDecision) to bodyConsumed
                else -> error(500, "GENERATION_FAILED", originDecision) to bodyConsumed
            }
        }

        private fun cancel(id: String, originDecision: OriginDecision): NanoHTTPD.Response {
            val job = jobs.cancel(id) ?: return error(404, "NOT_FOUND", originDecision)
            return json(200, jobs.json(job), originDecision)
        }

        private fun job(id: String, originDecision: OriginDecision): NanoHTTPD.Response {
            val job = jobs.get(id) ?: return error(404, "NOT_FOUND", originDecision)
            return json(200, jobs.json(job), originDecision)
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

        private fun preflight(
            session: NanoHTTPD.IHTTPSession,
            uri: String,
            originDecision: OriginDecision,
        ): NanoHTTPD.Response {
            if (!uri.startsWith("/v1/") || !originDecision.echoCors) {
                return error(403, "ORIGIN_PREFLIGHT_FORBIDDEN", originDecision)
            }
            val requestedMethod = header(session, "Access-Control-Request-Method") ?: ""
            if (requestedMethod != "GET" && requestedMethod != "POST") {
                return error(403, "ORIGIN_PREFLIGHT_FORBIDDEN", originDecision)
            }
            val requestedHeaders = header(session, "Access-Control-Request-Headers")
                ?.split(',')?.map { it.trim().lowercase() }?.filter { it.isNotEmpty() } ?: emptyList()
            if (requestedHeaders.any { it !in ALLOWED_PREFLIGHT_HEADERS }) {
                return error(403, "ORIGIN_PREFLIGHT_FORBIDDEN", originDecision)
            }
            val status = NanoHTTPD.Response.Status.lookup(204) ?: NanoHTTPD.Response.Status.INTERNAL_ERROR
            return NanoHTTPD.newFixedLengthResponse(status, "text/plain", "").apply {
                addHeader("Access-Control-Allow-Origin", originDecision.origin)
                addHeader("Vary", "Origin")
                addHeader("Access-Control-Allow-Methods", "GET, POST")
                addHeader("Access-Control-Allow-Headers", BridgeServer.CORS_ALLOW_HEADERS.joinToString(", "))
                addHeader("Access-Control-Max-Age", "600")
                if (header(session, "Access-Control-Request-Private-Network")?.equals("true", ignoreCase = true) == true) {
                    addHeader("Access-Control-Allow-Private-Network", "true")
                }
            }
        }

        private fun methodNotAllowed(originDecision: OriginDecision): NanoHTTPD.Response =
            error(405, "METHOD_NOT_ALLOWED", originDecision).apply {
                addHeader("Allow", "GET, POST, OPTIONS")
            }

        private fun contractVersionError(originDecision: OriginDecision): NanoHTTPD.Response =
            error(
                415, "UNSUPPORTED_CONTRACT_VERSION", originDecision,
                JSONObject()
                    .put("supportedVersions", JSONArray(ContractValidator.supportedVersions))
                    .put("upgradeRequired", true),
            )

        private fun json(code: Int, body: JSONObject, originDecision: OriginDecision): NanoHTTPD.Response {
            val status = NanoHTTPD.Response.Status.lookup(code) ?: NanoHTTPD.Response.Status.INTERNAL_ERROR
            return NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", body.toString()).apply {
                if (originDecision.echoCors && originDecision.origin != null) {
                    addHeader("Access-Control-Allow-Origin", originDecision.origin)
                    addHeader("Vary", "Origin")
                }
            }
        }

        private fun error(
            code: Int,
            errorCode: String,
            originDecision: OriginDecision,
            extra: JSONObject? = null,
        ): NanoHTTPD.Response {
            val status = NanoHTTPD.Response.Status.lookup(code) ?: NanoHTTPD.Response.Status.INTERNAL_ERROR
            return NanoHTTPD.newFixedLengthResponse(
                status, "application/json; charset=utf-8", ErrorSanitizer.safeHttpErrorBody(errorCode, extra),
            ).apply {
                if (originDecision.echoCors && originDecision.origin != null) {
                    addHeader("Access-Control-Allow-Origin", originDecision.origin)
                    addHeader("Vary", "Origin")
                }
            }
        }

        companion object {
            private const val MAX_PATH_CHARS = 2_048
            private val EXTENSION_ORIGIN_REGEX =
                Regex("^(chrome-extension|moz-extension|edge-extension|safari-web-extension)://[A-Za-z0-9._-]{1,128}$")
            private val JOB_PATH = Regex("^/v1/jobs/(active|[A-Za-z0-9-]{1,64})$")
            private val JOB_CANCEL_PATH = Regex("^/v1/jobs/(active|[A-Za-z0-9-]{1,64})/cancel$")
            private val JOB_SHAPE_REGEX = Regex("^/v1/jobs/[^/]+(/cancel)?$")
            private val ALLOWED_PREFLIGHT_HEADERS = BridgeServer.CORS_ALLOW_HEADERS.mapTo(HashSet()) { it.lowercase() }
        }
    }

    companion object {
        const val LOOPBACK = "127.0.0.1"
        val PORTS = 47500..47510
        val CORS_ALLOW_HEADERS = listOf("Content-Type", "X-Blitzkrieg-Token", "X-Blitzkrieg-Client")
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
