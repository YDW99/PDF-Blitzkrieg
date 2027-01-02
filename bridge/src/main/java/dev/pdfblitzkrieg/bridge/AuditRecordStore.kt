// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import android.util.Log
import dev.pdfblitzkrieg.core.PathSafety
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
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
            val basePath = baseDir.toPath()
            // Check unresolved child paths: canonicalFile would resolve a swapped-in same-directory
            // symlink (audit-log.jsonl -> keep.dat) and hide the link from Files.isSymbolicLink.
            val currentPath = basePath.resolve(FILE_NAME)
            val rotatedPath = basePath.resolve(ROTATED_NAME)
            if (hasSymlinkConflict(basePath, currentPath, rotatedPath)) {
                logAuditFailure()
                return
            }
            PathSafety.assertWithinDirectory(baseDir, currentFile)
            PathSafety.assertWithinDirectory(baseDir, rotatedFile)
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
            if (hasSymlinkConflict(basePath, currentPath, rotatedPath)) {
                logAuditFailure()
                return
            }
            if (Files.isRegularFile(currentPath, LinkOption.NOFOLLOW_LINKS) && Files.size(currentPath) > maxBytes) {
                Files.move(currentPath, rotatedPath, StandardCopyOption.REPLACE_EXISTING)
            }
            if (Files.isSymbolicLink(currentPath)) {
                logAuditFailure()
                return
            }
            // Kernel O_NOFOLLOW via LinkOption.NOFOLLOW_LINKS also blocks a last-moment link swap.
            Files.newOutputStream(
                currentPath,
                StandardOpenOption.CREATE,
                StandardOpenOption.WRITE,
                StandardOpenOption.APPEND,
                LinkOption.NOFOLLOW_LINKS,
            ).use { it.write(bytes) }
        } catch (_: Throwable) {
            // Audit logging must never crash the bridge or PDF generation; fixed message only.
            logAuditFailure()
        }
    }

    private fun hasSymlinkConflict(basePath: Path, currentPath: Path, rotatedPath: Path): Boolean =
        Files.isSymbolicLink(basePath) || Files.isSymbolicLink(currentPath) || Files.isSymbolicLink(rotatedPath)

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
        for (name in listOf(ROTATED_NAME, FILE_NAME)) {
            val lexical = baseDir.toPath().resolve(name)
            if (Files.isSymbolicLink(lexical)) continue
            val target = PathSafety.assertWithinDirectory(baseDir, File(baseDir, name))
            if (target.isFile && !Files.isSymbolicLink(lexical)) {
                val text = try {
                    Files.newInputStream(lexical, LinkOption.NOFOLLOW_LINKS).use { stream ->
                        String(stream.readBytes(), Charsets.UTF_8)
                    }
                } catch (_: Exception) {
                    continue
                }
                for (line in text.split("\n")) {
                    if (line.isBlank()) continue
                    try { out.add(JSONObject(line)) } catch (_: Exception) { }
                }
            }
        }
        return out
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
