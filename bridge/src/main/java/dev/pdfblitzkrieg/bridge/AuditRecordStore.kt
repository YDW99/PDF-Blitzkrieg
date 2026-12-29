// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import android.util.Log
import dev.pdfblitzkrieg.core.PathSafety
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import org.json.JSONObject

/**
 * Local, non-sensitive append-only JSONL security audit store (STR SD-07 / A09).
 * - Lives inside a canonical private base directory (PathSafety enforced, symlinks refused).
 * - Stores timestamps, event names, URL SHA-256 digests and counters — never raw URLs, page bodies or tokens.
 * - Bounded disk usage: rotates to a single previous segment (.1) once maxBytes is exceeded.
 */
class AuditRecordStore(
    directory: File,
    private val maxBytes: Long = 256L * 1024L,
) {
    private val baseDir: File = PathSafety.normalizePrivateDirectory(directory)
    private val currentFile: File = PathSafety.resolveChild(baseDir, FILE_NAME)
    private val rotatedFile: File = PathSafety.resolveChild(baseDir, ROTATED_NAME)

    init {
        require(maxBytes in 256L..16L * 1024L * 1024L) { "Invalid audit log size bound" }
    }

    @Synchronized
    fun record(eventType: String, fields: Map<String, Any?> = emptyMap()) {
        try {
            val target = PathSafety.assertWithinDirectory(baseDir, currentFile)
            val rotated = PathSafety.assertWithinDirectory(baseDir, rotatedFile)
            if (Files.isSymbolicLink(target.toPath())) return
            val json = JSONObject()
            json.put("ts", System.currentTimeMillis())
            json.put("event", if (eventType.matches(EVENT_REGEX)) eventType else "event")
            for ((key, value) in fields) {
                if (value == null) continue
                when (value) {
                    is Int, is Long, is Short, is Byte -> json.put(key.take(40), value)
                    is Boolean -> json.put(key.take(40), value)
                    is String -> {
                        val clean = when {
                            key == "jobId" && JOB_ID_UUID_REGEX.matches(value) -> value
                            key.endsWith("Sha256") -> {
                                if (value.matches(SHA256_REGEX)) value else "[invalid-hash]"
                            }
                            else -> ErrorSanitizer.redactForLog(value).take(96)
                        }
                        json.put(key.take(40), clean)
                    }
                }
            }
            val bytes = (json.toString() + "\n").toByteArray(Charsets.UTF_8)
            if (target.isFile && target.length() > maxBytes) {
                Files.move(target.toPath(), rotated.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            if (!Files.isSymbolicLink(target.toPath())) target.appendBytes(bytes)
        } catch (_: Throwable) {
            // Audit logging must never crash the bridge or PDF generation; fixed message only.
            logAuditFailure()
        }
    }

    private fun logAuditFailure() {
        try {
            Log.w(TAG, AUDIT_FAILURE_MESSAGE)
        } catch (_: Throwable) {
            // Plain JVM unit tests do not mock android.util.Log; never let logging escape either.
        }
    }

    @Synchronized
    fun readAll(): List<JSONObject> {
        val out = mutableListOf<JSONObject>()
        for (file in listOf(rotatedFile, currentFile)) {
            val target = PathSafety.assertWithinDirectory(baseDir, file)
            if (target.isFile && !Files.isSymbolicLink(target.toPath())) {
                for (line in target.readLines(Charsets.UTF_8)) {
                    if (line.isBlank()) continue
                    try { out.add(JSONObject(line)) } catch (_: Exception) { }
                }
            }
        }
        return out
    }

    private fun File.appendBytes(bytes: ByteArray) {
        this.parentFile?.mkdirs()
        java.io.FileOutputStream(this, true).use { it.write(bytes) }
    }

    companion object {
        const val FILE_NAME = "audit-log.jsonl"
        const val ROTATED_NAME = "audit-log.1.jsonl"
        private const val TAG = "AuditRecordStore"
        private const val AUDIT_FAILURE_MESSAGE = "Audit record write skipped"
        private val EVENT_REGEX = Regex("^[a-z][a-z0-9_]{0,31}$")
        private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")
        private val JOB_ID_UUID_REGEX = Regex(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
        )
    }
}
