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

data class CleanupReport(
    val deletedFiles: Int,
    val reclaimedBytes: Long,
    val skippedActive: Int,
    val failures: Int,
)

class OutputStore(private val context: Context) : OutputProvider {
    override fun create(title: String): OutputTransaction = synchronized(operationLock) {
        // Registration and cleanup are serialized only for these short filesystem/MediaStore
        // operations. The PDF writer never holds this lock while generating a document.
        cleanupPending(context, System.currentTimeMillis(), ORPHAN_AGE_MS, CleanupAccumulator())
        val safeTitle = title.replace(Regex("[^\\p{L}\\p{N}._-]+"), "-").trim('-', '.').take(80).ifEmpty { "PDF-Blitzkrieg" }
        val name = "$safeTitle-${UUID.randomUUID().toString().take(8)}.pdf"
        if (Build.VERSION.SDK_INT >= 29) mediaStore(name) else appPrivate(name)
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
            resolver.delete(uri, null, null)
            throw error
        }
        if (stream == null) {
            activeOutputs.remove(id)
            resolver.delete(uri, null, null)
            throw IllegalStateException("Cannot open Downloads output")
        }
        return object : OutputTransaction {
            private var finished = false
            override val outputStream: OutputStream = stream
            override fun commit(stats: GenerationStats): OutputResult {
                if (finished) throw IllegalStateException("Output transaction is already finished")
                val updated = resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                if (updated != 1) throw IllegalStateException("Cannot publish Downloads entry")
                finished = true
                unregister(id)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                if (finished) return
                finished = true
                try { outputStream.close() } catch (_: Throwable) { }
                resolver.delete(uri, null, null)
                unregister(id)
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
        return object : OutputTransaction {
            private var finished = false
            override val outputStream: OutputStream = stream
            override fun commit(stats: GenerationStats): OutputResult {
                if (finished) throw IllegalStateException("Output transaction is already finished")
                if (!partial.renameTo(file)) throw IllegalStateException("Cannot finalize PDF output")
                finished = true
                unregister(id)
                val uri: Uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                if (finished) return
                finished = true
                try { outputStream.close() } catch (_: Throwable) { }
                partial.delete()
                unregister(id)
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
        private val operationLock = Any()
        // Values are MediaStore URI strings or canonical .partial paths. An entry exists from
        // creation until commit/abort, including the interval after its stream is closed.
        private val activeOutputs = mutableMapOf<String, String>()

        private fun unregister(id: String) {
            synchronized(operationLock) { activeOutputs.remove(id) }
        }

        /** Deletes only this app's stale, uncommitted outputs. Committed PDFs are never selected. */
        fun cleanupOrphans(context: Context, nowMs: Long = System.currentTimeMillis()): Int = synchronized(operationLock) {
            val result = CleanupAccumulator()
            cleanupPending(context, nowMs, ORPHAN_AGE_MS, result)
            result.deletedFiles
        }

        /**
         * User-requested cleanup of every inactive output transaction and this app's private
         * caches. Age is irrelevant here; active output identity, not a timeout, protects writers.
         */
        fun cleanupTemporaryFiles(context: Context): CleanupReport = synchronized(operationLock) {
            val result = CleanupAccumulator()
            cleanupPending(context, System.currentTimeMillis(), null, result)
            listOfNotNull(context.cacheDir, context.externalCacheDir).forEach { root ->
                deleteCacheContents(root, result)
            }
            result.report()
        }

        private fun cleanupPending(context: Context, nowMs: Long, maximumAgeMs: Long?, result: CleanupAccumulator) {
            val active = activeOutputs.values.toSet()
            if (Build.VERSION.SDK_INT >= 29) {
                cleanupMediaStore(context, nowMs, maximumAgeMs, active, result)
            } else {
                cleanupPrivatePartials(context, nowMs, maximumAgeMs, active, result)
            }
        }

        private fun cleanupMediaStore(context: Context, nowMs: Long, maximumAgeMs: Long?, active: Set<String>, result: CleanupAccumulator) {
            val resolver = context.contentResolver
            var selection = "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ? AND " +
                "${MediaStore.MediaColumns.IS_PENDING} = 1 AND " +
                "(${MediaStore.MediaColumns.RELATIVE_PATH} = ? OR ${MediaStore.MediaColumns.RELATIVE_PATH} = ?)"
            val args = mutableListOf(context.packageName, OUTPUT_DIRECTORY, "$OUTPUT_DIRECTORY/")
            if (maximumAgeMs != null) {
                selection += " AND ${MediaStore.MediaColumns.DATE_ADDED} < ?"
                args += ((nowMs - maximumAgeMs) / 1000).toString()
            }
            try {
                resolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.SIZE),
                    selection, args.toTypedArray(), null,
                )?.use { cursor ->
                    val idColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                    val sizeColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                    val candidates = mutableListOf<Pair<Uri, Long>>()
                    while (cursor.moveToNext()) {
                        val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(idColumn))
                        val size = if (cursor.isNull(sizeColumn)) 0L else cursor.getLong(sizeColumn).coerceAtLeast(0L)
                        candidates += uri to size
                    }
                    candidates.forEach { (uri, size) ->
                        if (uri.toString() in active) { result.skippedActive++; return@forEach }
                        if (resolver.delete(uri, null, null) > 0) {
                            result.deletedFiles++
                            result.reclaimedBytes += size
                        } else result.failures++
                    }
                } ?: result.failures++
            } catch (_: RuntimeException) {
                // Cleanup must never prevent a new explicit generation attempt. Manual callers
                // receive a failure count instead of a false success.
                result.failures++
            }
        }

        private fun cleanupPrivatePartials(context: Context, nowMs: Long, maximumAgeMs: Long?, active: Set<String>, result: CleanupAccumulator) {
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
                    if (key in active) { result.skippedActive++; return@files }
                    val size = file.length().coerceAtLeast(0L)
                    if (file.delete()) {
                        result.deletedFiles++
                        result.reclaimedBytes += size
                    } else if (file.exists()) result.failures++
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
            // Never traverse a symlink that escapes the selected private cache root.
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
