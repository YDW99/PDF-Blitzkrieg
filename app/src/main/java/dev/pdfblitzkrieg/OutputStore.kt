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
import java.io.File
import java.io.OutputStream
import java.util.UUID

class OutputStore(private val context: Context) : OutputProvider {
    override fun create(title: String): OutputTransaction {
        cleanupOrphans(context)
        val safeTitle = title.replace(Regex("[^\\p{L}\\p{N}._-]+"), "-").trim('-', '.').take(80).ifEmpty { "PDF-Blitzkrieg" }
        val name = "$safeTitle-${UUID.randomUUID().toString().take(8)}.pdf"
        return if (Build.VERSION.SDK_INT >= 29) mediaStore(name) else appPrivate(name)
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
        val stream = try { resolver.openOutputStream(uri, "w") } catch (error: Throwable) {
            resolver.delete(uri, null, null)
            throw error
        }
        if (stream == null) {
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
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                if (finished) return
                finished = true
                try { outputStream.close() } catch (_: Throwable) { }
                resolver.delete(uri, null, null)
            }
        }
    }

    private fun appPrivate(name: String): OutputTransaction {
        val directory = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir, "PDF Blitzkrieg")
        if (!directory.exists() && !directory.mkdirs()) throw IllegalStateException("Cannot create output directory")
        val file = File(directory, name)
        val partial = File(directory, ".$name.partial")
        val stream = partial.outputStream()
        return object : OutputTransaction {
            private var finished = false
            override val outputStream: OutputStream = stream
            override fun commit(stats: GenerationStats): OutputResult {
                if (finished) throw IllegalStateException("Output transaction is already finished")
                if (!partial.renameTo(file)) throw IllegalStateException("Cannot finalize PDF output")
                finished = true
                val uri: Uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                if (finished) return
                finished = true
                try { outputStream.close() } catch (_: Throwable) { }
                partial.delete()
            }
        }
    }

    companion object {
        private val OUTPUT_DIRECTORY = "${Environment.DIRECTORY_DOWNLOADS}/PDF Blitzkrieg"
        private const val ORPHAN_AGE_MS = 10 * 60_000L

        /** Deletes only this app's stale, uncommitted outputs. Committed PDFs are never selected. */
        fun cleanupOrphans(context: Context, nowMs: Long = System.currentTimeMillis()): Int {
            var deleted = 0
            if (Build.VERSION.SDK_INT >= 29) {
                val resolver = context.contentResolver
                val cutoffSeconds = (nowMs - ORPHAN_AGE_MS) / 1000
                val selection = "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ? AND " +
                    "${MediaStore.MediaColumns.IS_PENDING} = 1 AND " +
                    "${MediaStore.MediaColumns.DATE_ADDED} < ? AND " +
                    "(${MediaStore.MediaColumns.RELATIVE_PATH} = ? OR ${MediaStore.MediaColumns.RELATIVE_PATH} = ?)"
                val args = arrayOf(context.packageName, cutoffSeconds.toString(), OUTPUT_DIRECTORY, "$OUTPUT_DIRECTORY/")
                val projection = arrayOf(MediaStore.MediaColumns._ID)
                try {
                    resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection, args, null)?.use { cursor ->
                        val idColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                        val stale = mutableListOf<Uri>()
                        while (cursor.moveToNext()) stale += ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(idColumn))
                        stale.forEach { uri -> if (resolver.delete(uri, null, null) > 0) deleted++ }
                    }
                } catch (_: RuntimeException) {
                    // Cleanup must never prevent a new explicit generation attempt.
                }
            } else {
                val roots = listOfNotNull(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), context.filesDir)
                roots.forEach { root ->
                    val directory = File(root, "PDF Blitzkrieg")
                    directory.listFiles()?.forEach { file ->
                        if (file.isFile && file.name.startsWith(".") && file.name.endsWith(".pdf.partial") &&
                            file.lastModified() < nowMs - ORPHAN_AGE_MS && file.delete()) deleted++
                    }
                }
            }
            return deleted
        }
    }
}
