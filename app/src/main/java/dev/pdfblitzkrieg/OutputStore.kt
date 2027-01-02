// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import dev.pdfblitzkrieg.bridge.OutputProvider
import dev.pdfblitzkrieg.bridge.OutputResult
import dev.pdfblitzkrieg.bridge.OutputTransaction
import dev.pdfblitzkrieg.core.GenerationStats
import dev.pdfblitzkrieg.core.PdfWorkRegistry
import java.io.File
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean

data class CleanupReport(
    val deletedFiles: Int,
    val reclaimedBytes: Long,
    val skippedActive: Int,
    val failures: Int,
)

class GenerationBusyException(message: String) : IllegalStateException(message)

class OutputStore(
    private val context: Context,
    private val useMediaStore: Boolean = Build.VERSION.SDK_INT >= 29,
    private val fileUriResolver: (Context, File) -> Uri = { ctx, file ->
        FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
    },
) : OutputProvider {
    override fun create(title: String): OutputTransaction {
        // Throttled, non-blocking orphan scan outside operationLock.
        val now = System.currentTimeMillis()
        val runCleanup = synchronized(cleanupThrottleLock) {
            if (now - lastOrphanCleanupMs >= ORPHAN_CLEANUP_INTERVAL_MS) {
                lastOrphanCleanupMs = now
                true
            } else false
        }
        if (runCleanup) {
            try { cleanupOrphans(context, now) } catch (_: Throwable) { }
        }
        // One PDF writer (bridge or direct App) at a time per process protects peak memory.
        if (!generationPermit.tryAcquire()) {
            throw GenerationBusyException("已有另一份 PDF 正在生成，请稍后重试")
        }
        try {
            return synchronized(operationLock) {
                val safeTitle = title.replace(Regex("[^\\p{L}\\p{N}._-]+"), "-").trim('-', '.').take(80).ifEmpty { "PDF-Blitzkrieg" }
                val name = "$safeTitle-${UUID.randomUUID().toString().take(8)}.pdf"
                if (useMediaStore) mediaStore(name) else appPrivate(name)
            }
        } catch (error: Throwable) {
            generationPermit.release()
            throw error
        }
    }

    private fun releasePermitOnce(released: AtomicBoolean) {
        if (released.compareAndSet(false, true)) generationPermit.release()
    }

    private fun mediaStore(name: String): OutputTransaction {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
            put(MediaStore.MediaColumns.RELATIVE_PATH, OUTPUT_DIRECTORY)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Cannot create Downloads entry")
        val id = UUID.randomUUID().toString()
        activeOutputs[id] = uri.toString()
        val stream = try { resolver.openOutputStream(uri, "w") } catch (error: Throwable) {
            activeOutputs.remove(id)
            try { resolver.delete(uri, null, null) } catch (_: Throwable) { }
            throw error
        }
        if (stream == null) {
            activeOutputs.remove(id)
            resolver.delete(uri, null, null)
            throw IllegalStateException("Cannot open Downloads output")
        }
        val released = AtomicBoolean(false)
        return object : OutputTransaction {
            @Volatile private var finished = false
            override val outputStream: OutputStream = stream
            override fun commit(stats: GenerationStats): OutputResult {
                if (finished) throw IllegalStateException("Output transaction is already finished")
                try {
                    val updated = resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                    if (updated != 1) throw IllegalStateException("Cannot publish Downloads entry")
                } catch (error: Throwable) {
                    throw error
                }
                finished = true
                unregister(id)
                releasePermitOnce(released)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                if (finished) return
                finished = true
                try { outputStream.close() } catch (_: Throwable) { }
                try {
                    resolver.delete(uri, null, null)
                } catch (_: Throwable) {
                    // Registration must always be released even if MediaStore delete fails.
                } finally {
                    unregister(id)
                    releasePermitOnce(released)
                }
            }
        }
    }

    private fun appPrivate(name: String): OutputTransaction {
        val directory = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir, "PDF Blitzkrieg")
        if (!directory.exists() && !directory.mkdirs()) throw IllegalStateException("Cannot create output directory")
        val file = File(directory, name)
        val partial = File(directory, ".$name.partial")
        val id = UUID.randomUUID().toString()
        activeOutputs[id] = partial.canonicalPath
        val stream = try { partial.outputStream() } catch (error: Throwable) {
            activeOutputs.remove(id)
            throw error
        }
        val released = AtomicBoolean(false)
        return object : OutputTransaction {
            @Volatile private var finished = false
            override val outputStream: OutputStream = stream
            override fun commit(stats: GenerationStats): OutputResult {
                if (finished) throw IllegalStateException("Output transaction is already finished")
                if (!partial.renameTo(file)) throw IllegalStateException("Cannot finalize PDF output")
                // Resolve the shareable URI BEFORE entering the irreversible finished state: if
                // FileProvider rejects the file, delete the renamed artifact, unregister it and
                // release the generation permit so abort()/cleanup cannot leak an untracked PDF.
                val uri: Uri = try {
                    fileUriResolver(context, file)
                } catch (error: Throwable) {
                    try { outputStream.close() } catch (_: Throwable) { }
                    try { file.delete() } catch (_: Throwable) { }
                    finished = true
                    unregister(id)
                    releasePermitOnce(released)
                    throw error
                }
                finished = true
                unregister(id)
                releasePermitOnce(released)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                if (finished) return
                finished = true
                try { outputStream.close() } catch (_: Throwable) { }
                try {
                    partial.delete()
                } catch (_: Throwable) {
                    // Always unregister in finally.
                } finally {
                    unregister(id)
                    releasePermitOnce(released)
                }
            }
        }
    }

    private class CleanupAccumulator {
        var deletedFiles = 0
        var reclaimedBytes = 0L
        var skippedActive = 0
        var failures = 0
        fun report() = CleanupReport(deletedFiles, reclaimedBytes, skippedActive, failures)
    }

    companion object {
        private val OUTPUT_DIRECTORY = "${Environment.DIRECTORY_DOWNLOADS}/PDF Blitzkrieg"
        private const val ORPHAN_AGE_MS = 10 * 60_000L
        private const val ORPHAN_CLEANUP_INTERVAL_MS = 10 * 60_000L
        private val operationLock = Any()
        private val cleanupThrottleLock = Any()
        @Volatile private var lastOrphanCleanupMs = 0L
        private val generationPermit = Semaphore(1, true)
        // Values are MediaStore URI strings or canonical .partial paths. An entry exists from
        // creation until commit/abort, including the interval after its stream is closed.
        private val activeOutputs = mutableMapOf<String, String>()
        private val claimedDeletions = mutableSetOf<String>()

        private fun unregister(id: String) {
            synchronized(operationLock) { activeOutputs.remove(id) }
        }

        /** Deletes only this app's stale, uncommitted outputs. Committed PDFs are never selected. */
        fun cleanupOrphans(context: Context, nowMs: Long = System.currentTimeMillis()): Int {
            val result = CleanupAccumulator()
            cleanupPending(context, nowMs, ORPHAN_AGE_MS, result)
            return result.deletedFiles
        }

        /**
         * User-requested cleanup of every inactive output transaction and this app's private
         * caches. All long-running MediaStore/cache IO happens outside operationLock; only brief
         * active-identity checks and deletion claims hold the lock.
         */
        fun cleanupTemporaryFiles(context: Context): CleanupReport {
            val result = CleanupAccumulator()
            cleanupPending(context, System.currentTimeMillis(), null, result)
            listOfNotNull(context.cacheDir, context.externalCacheDir).forEach { root ->
                deleteCacheContents(root, result)
            }
            return result.report()
        }

        private fun tryClaim(candidateKey: String, result: CleanupAccumulator): Boolean =
            synchronized(operationLock) {
                when {
                    candidateKey in activeOutputs.values -> { result.skippedActive++; false }
                    !claimedDeletions.add(candidateKey) -> false
                    else -> true
                }
            }

        private fun releaseClaim(candidateKey: String) {
            synchronized(operationLock) { claimedDeletions.remove(candidateKey) }
        }

        internal fun cleanupPrivatePartialsForTest(context: Context) {
            val result = CleanupAccumulator()
            cleanupPrivatePartials(context, System.currentTimeMillis(), null, result)
        }

        private fun cleanupPending(context: Context, nowMs: Long, maximumAgeMs: Long?, result: CleanupAccumulator) {
            if (Build.VERSION.SDK_INT >= 29) {
                cleanupMediaStore(context, nowMs, maximumAgeMs, result)
            } else {
                cleanupPrivatePartials(context, nowMs, maximumAgeMs, result)
            }
        }

        private fun cleanupMediaStore(context: Context, nowMs: Long, maximumAgeMs: Long?, result: CleanupAccumulator) {
            val resolver = context.contentResolver
            var selection = "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ? AND " +
                "${MediaStore.MediaColumns.IS_PENDING} = 1 AND " +
                "(${MediaStore.MediaColumns.RELATIVE_PATH} = ? OR ${MediaStore.MediaColumns.RELATIVE_PATH} = ?)"
            val args = mutableListOf(context.packageName, OUTPUT_DIRECTORY, "$OUTPUT_DIRECTORY/")
            if (maximumAgeMs != null) {
                selection += " AND ${MediaStore.MediaColumns.DATE_ADDED} < ?"
                args += ((nowMs - maximumAgeMs) / 1000).toString()
            }
            val candidates = mutableListOf<Pair<String, Long>>()
            try {
                resolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.SIZE),
                    selection, args.toTypedArray(), null,
                )?.use { cursor ->
                    val idColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                    val sizeColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                    while (cursor.moveToNext()) {
                        val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(idColumn))
                        val size = if (cursor.isNull(sizeColumn)) 0L else cursor.getLong(sizeColumn).coerceAtLeast(0L)
                        candidates += uri.toString() to size
                    }
                } ?: run { result.failures++; return }
            } catch (_: RuntimeException) {
                result.failures++
                return
            }
            candidates.forEach { (uriString, size) ->
                val uri = Uri.parse(uriString)
                if (!tryClaim(uriString, result)) return@forEach
                try {
                    if (resolver.delete(uri, null, null) > 0) {
                        result.deletedFiles++
                        result.reclaimedBytes += size
                    } else result.failures++
                } catch (_: RuntimeException) {
                    result.failures++
                } finally {
                    releaseClaim(uriString)
                }
            }
        }

        private fun cleanupPrivatePartials(context: Context, nowMs: Long, maximumAgeMs: Long?, result: CleanupAccumulator) {
            val roots = listOfNotNull(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), context.filesDir)
            roots.forEach roots@{ root ->
                val directory = File(root, "PDF Blitzkrieg")
                val files = try { directory.listFiles() } catch (_: RuntimeException) { null }
                if (files == null) {
                    if (directory.exists()) result.failures++
                    return@roots
                }
                files.forEach files@{ file ->
                    if (!file.isFile || !file.name.startsWith(".") || !file.name.endsWith(".pdf.partial")) return@files
                    if (maximumAgeMs != null && file.lastModified() >= nowMs - maximumAgeMs) return@files
                    val key = try { file.canonicalPath } catch (_: Exception) { result.failures++; return@files }
                    if (!tryClaim(key, result)) return@files
                    try {
                        val size = file.length().coerceAtLeast(0L)
                        if (file.delete()) {
                            result.deletedFiles++
                            result.reclaimedBytes += size
                        } else if (file.exists()) result.failures++
                    } catch (_: RuntimeException) {
                        result.failures++
                    } finally {
                        releaseClaim(key)
                    }
                }
            }
        }

        private fun deleteCacheContents(root: File, result: CleanupAccumulator) {
            if (!root.exists()) return
            val children = try { root.listFiles() } catch (_: RuntimeException) { null }
            if (children == null) { result.failures++; return }
            children.forEach { deleteCacheEntry(root, it, result) }
        }

        private fun deleteCacheEntry(root: File, file: File, result: CleanupAccumulator) {
            val rootPath = try { root.canonicalPath } catch (_: Exception) { result.failures++; return }
            val path = try { file.canonicalPath } catch (_: Exception) { result.failures++; return }
            if (path == rootPath || !path.startsWith("$rootPath${File.separator}")) {
                result.failures++
                return
            }
            if (PdfWorkRegistry.protects(path)) {
                result.skippedActive++
                return
            }
            val directory = file.isDirectory
            if (directory) {
                val children = try { file.listFiles() } catch (_: RuntimeException) { null }
                if (children == null) { result.failures++; return }
                children.forEach { deleteCacheEntry(root, it, result) }
            }
            val size = if (directory) 0L else file.length().coerceAtLeast(0L)
            if (file.delete()) {
                if (!directory) {
                    result.deletedFiles++
                    result.reclaimedBytes += size
                }
            } else if (file.exists()) result.failures++
        }
    }
}
