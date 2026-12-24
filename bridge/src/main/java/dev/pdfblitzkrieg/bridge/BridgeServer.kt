package dev.pdfblitzkrieg.bridge

import android.content.Context
import android.content.res.AssetManager
import dev.pdfblitzkrieg.core.ContractException
import dev.pdfblitzkrieg.core.ImageLimitException
import dev.pdfblitzkrieg.core.Limits
import dev.pdfblitzkrieg.core.UnsupportedContractVersion
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException

class BridgeServer(
    appVersion: String,
    tokenProvider: () -> String,
    outputProvider: OutputProvider,
    private val syncTimeoutMs: Long = 120_000,
    jobStore: JobStore? = null,
    visualTextAssets: AssetManager? = null,
    linkContext: Context? = null,
    temporaryDirectory: File? = null,
) {
    private val auth = BridgeAuth(tokenProvider)
    private val jobs = jobStore ?: JobStore(
        outputProvider,
        visualTextAssets = visualTextAssets,
        linkContext = linkContext,
        temporaryDirectory = temporaryDirectory,
    )
    private val handler = RequestHandler(appVersion, auth, jobs, syncTimeoutMs)
    private var server: Httpd? = null
    @Volatile var boundPort: Int? = null; private set

    val isRunning: Boolean get() = server?.wasStarted() == true

    fun start() {
        if (isRunning) return
        var lastError: IOException? = null
        for (port in PORTS) {
            val candidate = Httpd(port, handler)
            try {
                candidate.start(5_000, false)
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

    fun stop() {
        server?.stop()
        server = null
        boundPort = null
        jobs.close()
    }

    private class Httpd(port: Int, private val handler: RequestHandler) : NanoHTTPD(LOOPBACK, port) {
        override fun serve(session: IHTTPSession): Response = handler.handle(session)
    }

    private class RequestHandler(
        private val appVersion: String,
        private val auth: BridgeAuth,
        private val jobs: JobStore,
        private val syncTimeoutMs: Long,
    ) {
        fun handle(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
            return try {
                when {
                    session.method == NanoHTTPD.Method.OPTIONS && session.uri.startsWith("/v1/") -> preflight(session)
                    session.method == NanoHTTPD.Method.GET && session.uri == "/v1/health" -> json(200, JSONObject()
                        .put("ok", true)
                        .put("appVersion", appVersion)
                        .put("contractVersions", JSONArray(ContractValidator.supportedVersions)))
                    !auth.isAuthorized(session) -> error(401, "Invalid or missing token")
                    session.method == NanoHTTPD.Method.POST && session.uri == "/v1/generate" -> generate(session)
                    session.method == NanoHTTPD.Method.GET && session.uri == "/v1/jobs" -> json(200, JSONObject()
                        .put("ok", true)
                        .put("jobs", JSONArray().apply { jobs.snapshot().forEach { put(jobs.json(it)) } }))
                    session.method == NanoHTTPD.Method.POST && session.uri.startsWith("/v1/jobs/") && session.uri.endsWith("/cancel") ->
                        cancel(session.uri.removePrefix("/v1/jobs/").removeSuffix("/cancel"))
                    session.method == NanoHTTPD.Method.GET && session.uri.startsWith("/v1/jobs/") -> job(session.uri.removePrefix("/v1/jobs/"))
                    else -> error(404, "Not found")
                }
            } catch (error: Throwable) {
                error(500, error.message ?: error.javaClass.simpleName)
            }
        }

        private fun generate(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
            val declaredLength = header(session, "Content-Length")?.toLongOrNull()
            if (declaredLength != null && declaredLength > Limits.REQUEST_BYTES) return error(413, "Request body exceeds 50 MiB")
            val files = HashMap<String, String>()
            session.parseBody(files)
            val body = files["postData"] ?: return error(400, "JSON body required")
            if (body.toByteArray(Charsets.UTF_8).size > Limits.REQUEST_BYTES) return error(413, "Request body exceeds 50 MiB")

            val contract = try { ContractValidator.validate(body) } catch (error: Throwable) {
                return when (error) {
                    is UnsupportedContractVersion -> json(415, JSONObject()
                        .put("error", "Unsupported contract version")
                        .put("supportedVersions", JSONArray(ContractValidator.supportedVersions)))
                    is ImageLimitException -> error(413, error.message ?: "Image exceeds 5 MiB")
                    is ContractException -> error(400, error.message ?: "Invalid contract")
                    else -> throw error
                }
            }
            val id = try { jobs.submit(contract) } catch (error: JobBusyException) {
                return error(409, error.message ?: "Another PDF generation is active")
            }
            val job = jobs.await(id, syncTimeoutMs)!!
            if (!job.terminal) return json(202, jobs.json(job))
            return when (job.state) {
                JobStore.State.COMPLETE -> json(200, jobs.json(job))
                JobStore.State.CANCELLED -> json(200, jobs.json(job))
                else -> error(500, job.reason ?: "Generation failed")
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
    }
}
