package dev.pdfblitzkrieg

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID

/** A committed PDF destination. [stream] remains owned by the caller and must be closed. */
data class OutputTarget(val id: String, val uri: Uri?, val stream: FileOutputStream, val displayName: String)

data class CleanupReport(
    val deletedFiles: Int,
    val reclaimedBytes: Long,
    val skippedActive: Int,
    val failures: Int,
)

/**
 * App-private, user-visible PDF output. Android 10+ uses an IS_PENDING MediaStore transaction;
 * Android 8/9 uses a same-directory hidden .partial file followed by an atomic rename. The
 * in-memory registry is deliberately process-local: it protects live writers without pretending
 * to coordinate independent processes. Recreated processes use the age gate for orphaned work.
 */
object OutputStore {
    const val DEFAULT_DIRECTORY = "PDF Blitzkrieg"
    private const val ORPHAN_AGE_MS = 10L * 60L * 1000L
    private val activeOutputs = mutableMapOf<String, String>()
    private val operationLock = Any()

    fun create(context: Context, title: String, directory: String): OutputTarget {
        val safeTitle = title.replace(Regex("[\\x00-\\x1f/\\\\]"), " ").trim().take(80).ifBlank { "webpage" }
        val id = UUID.randomUUID().toString()
        val name = "$safeTitle-${id.take(8)}.pdf"
        return if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
                put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/${directory.trim().trim('/')}" )
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("系统未允许创建 PDF 输出")
            activeOutputs[id] = uri.toString()
            try {
                val descriptor = context.contentResolver.openFileDescriptor(uri, "w")
                    ?: throw IOException("无法打开 PDF 输出")
                OutputTarget(id, uri, FileOutputStream(descriptor.fileDescriptor), name)
            } catch (error: Throwable) {
                activeOutputs.remove(id)
                context.contentResolver.delete(uri, null, null)
                throw error
            }
        } else {
            @Suppress("DEPRECATION")
            val root = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            val dir = File(root, directory.trim().trim('/'))
            if (!dir.exists() && !dir.mkdirs()) throw IOException("无法创建 Download 输出目录")
            val partial = File(dir, ".$name.partial")
            activeOutputs[id] = partial.canonicalPath
            try {
                OutputTarget(id, Uri.fromFile(partial), FileOutputStream(partial), name)
            } catch (error: Throwable) {
                activeOutputs.remove(id)
                partial.delete()
                throw error
            }
        }
    }

    fun commit(context: Context, target: OutputTarget) {
        if (Build.VERSION.SDK_INT >= 29 && target.uri != null) {
            val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            if (context.contentResolver.update(target.uri, values, null, null) != 1) {
                throw IOException("PDF 提交失败；临时输出已中止")
            }
        } else if (target.uri != null) {
            val partial = File(requireNotNull(target.uri.path))
            val final = File(partial.parentFile, partial.name.removePrefix(".").removeSuffix(".partial"))
            if (!partial.renameTo(final)) throw IOException("PDF 提交失败；无法完成原子改名")
        }
        activeOutputs.remove(target.id)
    }

    fun abort(context: Context, target: OutputTarget) {
        runCatching { target.stream.close() }
        if (Build.VERSION.SDK_INT >= 29 && target.uri != null) {
            context.contentResolver.delete(target.uri, null, null)
        } else if (target.uri != null) {
            File(requireNotNull(target.uri.path)).delete()
        }
        activeOutputs.remove(target.id)
    }

    /** Called when a new capture starts and when the app opens. Live writers are never selected. */
    fun cleanupOrphans(context: Context): Int = synchronized(operationLock) {
        val result = CleanupAccumulator()
        cleanupPending(context, System.currentTimeMillis(), ORPHAN_AGE_MS, result)
        result.deletedFiles
    }

    /**
     * Explicit user action: delete this app's cache contents and uncommitted PDF outputs only.
     * No age gate is applied, but identities registered by live writers are skipped. Committed
     * MediaStore downloads, preferences, databases and filesDir are deliberately out of scope.
     */
    fun cleanupTemporaryFiles(context: Context): CleanupReport = synchronized(operationLock) {
        val result = CleanupAccumulator()
        cleanupPending(context, System.currentTimeMillis(), null, result)
        listOfNotNull(context.cacheDir, context.externalCacheDir).forEach { root ->
            deleteCacheContents(root, result)
        }
        result.report()
    }

    private fun cleanupPending(
        context: Context,
        now: Long,
        minimumAgeMs: Long?,
        result: CleanupAccumulator,
    ) {
        if (Build.VERSION.SDK_INT >= 29) {
            val selection = "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME}=? AND " +
                "${MediaStore.MediaColumns.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.IS_PENDING}=1"
            val args = arrayOf(context.packageName, "${Environment.DIRECTORY_DOWNLOADS}/$DEFAULT_DIRECTORY/")
            val projection = arrayOf(
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.SIZE,
            )
            context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                projection,
                selection,
                args,
                null,
            )?.use { cursor ->
                val idColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val dateColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED)
                val sizeColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                while (cursor.moveToNext()) {
                    val uri = Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(idColumn).toString())
                    if (uri.toString() in activeOutputs.values) {
                        result.skippedActive++
                        continue
                    }
                    val ageMs = now - cursor.getLong(dateColumn) * 1000L
                    if (minimumAgeMs != null && ageMs < minimumAgeMs) continue
                    val size = cursor.getLong(sizeColumn).coerceAtLeast(0L)
                    try {
                        if (context.contentResolver.delete(uri, null, null) == 1) {
                            result.deletedFiles++
                            result.reclaimedBytes += size
                        } else {
                            result.failures++
                        }
                    } catch (_: RuntimeException) {
                        result.failures++
                    }
                }
            }
        } else {
            @Suppress("DEPRECATION")
            val root = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            File(root, DEFAULT_DIRECTORY).listFiles()?.forEach { file ->
                if (!file.name.startsWith(".") || !file.name.endsWith(".pdf.partial")) return@forEach
                if (runCatching { file.canonicalPath }.getOrNull() in activeOutputs.values) {
                    result.skippedActive++
                    return@forEach
                }
                if (minimumAgeMs != null && now - file.lastModified() < minimumAgeMs) return@forEach
                val size = file.length()
                try {
                    if (file.delete()) {
                        result.deletedFiles++
                        result.reclaimedBytes += size
                    } else if (file.exists()) {
                        result.failures++
                    }
                } catch (_: RuntimeException) {
                    result.failures++
                }
            }
        }
    }

    private fun deleteCacheContents(root: File, result: CleanupAccumulator) {
        val canonicalRoot = try {
            root.canonicalFile
        } catch (_: IOException) {
            result.failures++
            return
        }
        val children = try {
            canonicalRoot.listFiles()
        } catch (_: RuntimeException) {
            null
        } ?: return
        children.forEach { child -> deleteCacheEntry(child, canonicalRoot, result) }
    }

    private fun deleteCacheEntry(file: File, root: File, result: CleanupAccumulator) {
        val canonical = try {
            file.canonicalFile
        } catch (_: IOException) {
            result.failures++
            return
        }
        // Do not follow a cache symlink outside the app-owned cache root. Deleting the link itself
        // is safe; recursively deleting its target is not.
        val insideRoot = canonical.path == root.path || canonical.path.startsWith(root.path + File.separator)
        if (insideRoot && canonical.isDirectory && canonical.absolutePath == file.absolutePath) {
            val children = try {
                canonical.listFiles()
            } catch (_: RuntimeException) {
                null
            }
            if (children == null) {
                result.failures++
                return
            }
            children.forEach { child -> deleteCacheEntry(child, root, result) }
        }
        val size = if (canonical.isFile) canonical.length() else 0L
        try {
            if (file.delete()) {
                result.deletedFiles++
                result.reclaimedBytes += size
            } else if (file.exists()) {
                result.failures++
            }
        } catch (_: SecurityException) {
            result.failures++
        }
    }

    private class CleanupAccumulator {
        var deletedFiles = 0
        var reclaimedBytes = 0L
        var skippedActive = 0
        var failures = 0

        fun report() = CleanupReport(deletedFiles, reclaimedBytes, skippedActive, failures)
    }
}

internal fun readArtifact(context: Context, artifact: Artifact, out: FileOutputStream) {
    if (artifact.uri != null) {
        context.contentResolver.openInputStream(Uri.parse(artifact.uri))?.use { input ->
            input.copyTo(out)
        } ?: throw IOException("无法读取已上传页面")
    } else {
        val payload = requireNotNull(artifact.payloadBase64)
        FileInputStream(File(context.cacheDir, "upload-$payload.bin")).use { input -> input.copyTo(out) }
    }
}
