// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.ContractException
import dev.pdfblitzkrieg.core.ImageLimitException
import dev.pdfblitzkrieg.core.UnsupportedContractVersion
import java.io.IOException
import org.json.JSONException
import org.json.JSONObject

/**
 * W17 SD-09 error & log sanitization. HTTP error bodies and persisted job failure reasons use
 * fixed strings keyed only by stable codes; raw Throwable.message is never echoed or persisted
 * because it can carry internal paths, source URLs, tokens or page text.
 */
object ErrorSanitizer {
    const val UPGRADE_MESSAGE =
        "Unsupported contract version; only Contract v4 is supported (supportedVersions=[4]). " +
            "Please upgrade PDF Blitzkrieg App and userscript to v0.4.0-rc.14 or newer (请升级至 v0.4.0-rc.14 及以上以支持 Contract v4)"

    fun safeHttpMessage(code: String): String = when (code) {
        "INVALID_REQUEST" -> "Invalid request payload"
        "INVALID_JSON" -> "Request body is not valid JSON"
        "INVALID_UTF8" -> "Request body is not valid UTF-8"
        "INVALID_CONTENT_LENGTH" -> "A valid Content-Length header is required"
        "UNSUPPORTED_TRANSFER_ENCODING" -> "Transfer-Encoding is not supported"
        "REQUEST_TOO_LARGE" -> "Request body exceeds size limit"
        "BODY_READ_FAILED" -> "Request body could not be read"
        "INVALID_PATH" -> "Invalid request path"
        "INVALID_JOB_ID" -> "Invalid job identifier"
        "METHOD_NOT_ALLOWED" -> "Method not allowed"
        "FORBIDDEN_ORIGIN" -> "Origin is not allowed"
        "ORIGIN_PREFLIGHT_FORBIDDEN" -> "CORS preflight is not allowed for this origin"
        "INVALID_TOKEN" -> "Invalid or missing token"
        "UNSUPPORTED_CONTRACT_VERSION" -> UPGRADE_MESSAGE
        "IMAGE_LIMIT_EXCEEDED" -> "Image exceeds the size limit"
        "CONTRACT_VALIDATION_FAILED" -> "Contract validation failed"
        "JOB_BUSY" -> "Another PDF generation is active"
        "JOB_STORE_UNAVAILABLE" -> "Bridge job store is unavailable"
        "NOT_FOUND" -> "Not found"
        "INTERNAL_ERROR", "GENERATION_FAILED" -> "PDF generation failed"
        else -> "Request failed"
    }

    fun safeHttpErrorBody(code: String, extra: JSONObject? = null): String {
        val body = JSONObject()
            .put("ok", false)
            .put("code", code)
            .put("error", safeHttpMessage(code))
        if (extra != null) {
            val keys = extra.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                body.put(key, extra.get(key))
            }
        }
        return body.toString()
    }

    fun safeFailureCode(error: Throwable): String = when (error) {
        is UnsupportedContractVersion -> "UNSUPPORTED_CONTRACT_VERSION"
        is ImageLimitException -> "IMAGE_LIMIT_EXCEEDED"
        is ContractException, is IllegalArgumentException, is JSONException -> "CONTRACT_VALIDATION_FAILED"
        is IOException -> "IO_ERROR"
        else -> "RENDER_ERROR"
    }

    fun safeFailureReason(error: Throwable): String = when (safeFailureCode(error)) {
        "IO_ERROR" -> "Storage or file I/O error during PDF generation"
        "CONTRACT_VALIDATION_FAILED" -> "Contract validation failed"
        "IMAGE_LIMIT_EXCEEDED" -> "Image exceeds the size limit"
        "UNSUPPORTED_CONTRACT_VERSION" -> "Unsupported contract version; upgrade to Contract v4"
        else -> "PDF generation failed"
    }

    /** Redact URLs, tokens/long hex or base64 blobs and control characters from diagnostic strings. */
    fun redactForLog(raw: String?): String {
        if (raw.isNullOrEmpty()) return ""
        return raw
            .replace(Regex("(?i)(https?|file|content|intent|data)://[^\\s\"'<>]+"), "[url-redacted]")
            .replace(Regex("[A-Za-z0-9+/=_-]{32,}"), "[token-or-b64-redacted]")
            .replace(Regex("[\\u0000-\\u001F\\u007F\\r\\n]+"), " ")
            .take(120)
    }
}
