package dev.pdfblitzkrieg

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
        val safeTitle = title.replace(Regex("[^\\p{L}\\p{N}._-]+"), "-").trim('-', '.').take(80).ifEmpty { "PDF-Blitzkrieg" }
        val name = "$safeTitle-${UUID.randomUUID().toString().take(8)}.pdf"
        return if (Build.VERSION.SDK_INT >= 29) mediaStore(name) else appPrivate(name)
    }

    private fun mediaStore(name: String): OutputTransaction {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/PDF Blitzkrieg")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Cannot create Downloads entry")
        val stream = resolver.openOutputStream(uri, "w")
        if (stream == null) {
            resolver.delete(uri, null, null)
            throw IllegalStateException("Cannot open Downloads output")
        }
        return object : OutputTransaction {
            override val outputStream: OutputStream = stream
            override fun commit(stats: GenerationStats): OutputResult {
                resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                try { outputStream.close() } catch (_: Throwable) { }
                resolver.delete(uri, null, null)
            }
        }
    }

    private fun appPrivate(name: String): OutputTransaction {
        val directory = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir, "PDF Blitzkrieg")
        if (!directory.exists() && !directory.mkdirs()) throw IllegalStateException("Cannot create output directory")
        val file = File(directory, name)
        return object : OutputTransaction {
            override val outputStream: OutputStream = file.outputStream()
            override fun commit(stats: GenerationStats): OutputResult {
                val uri: Uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                return OutputResult(uri.toString(), stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() {
                try { outputStream.close() } catch (_: Throwable) { }
                file.delete()
            }
        }
    }
}
