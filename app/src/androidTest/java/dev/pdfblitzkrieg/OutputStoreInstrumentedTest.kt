package dev.pdfblitzkrieg

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class OutputStoreInstrumentedTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test fun abortedPendingOutputIsDeleted() {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val transaction = OutputStore(context).create("cleanup-abort")
        transaction.outputStream.use { it.write(byteArrayOf(1, 2, 3)) }
        val uri = latestTestEntry("cleanup-abort")
        assertNotNull(uri)
        transaction.abort()
        assertEquals(0, queryUri(uri!!))
    }

    @Test fun orphanCleanupDeletesOnlyPendingAndNeverCommittedPdf() {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val pendingUri = insertOrphan("cleanup-pending", byteArrayOf(4, 5, 6))
        val future = System.currentTimeMillis() + 11 * 60_000L
        OutputStore.cleanupOrphans(context, future)
        assertEquals(0, queryUri(pendingUri))

        val committed = OutputStore(context).create("cleanup-committed")
        val result = try {
            val stats = dev.pdfblitzkrieg.core.GenerationStats(1, 8, 1, "instrumented-writer")
            committed.outputStream.use { it.write(byteArrayOf(0, 1, 2, 3, 4, 5, 6, 7)) }
            committed.commit(stats)
        } catch (error: Throwable) {
            committed.abort()
            throw error
        }
        val committedUri = Uri.parse(result.uri)
        try {
            OutputStore.cleanupOrphans(context, future + 60_000)
            assertEquals(1, queryUri(committedUri))
            OutputStore.cleanupTemporaryFiles(context)
            assertEquals(1, queryUri(committedUri))
        } finally {
            context.contentResolver.delete(committedUri, null, null)
        }
    }

    @Test fun activePendingOutputSurvivesAutomaticAndManualCleanup() {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val active = OutputStore(context).create("cleanup-active")
        active.outputStream.use { it.write(byteArrayOf(7, 8, 9, 10)) }
        val uri = latestTestEntry("cleanup-active")!!
        try {
            OutputStore.cleanupOrphans(context, System.currentTimeMillis() + 60 * 60_000L)
            assertEquals(1, queryUri(uri))
            val report = OutputStore.cleanupTemporaryFiles(context)
            assertTrue(report.skippedActive >= 1)
            assertEquals(1, queryUri(uri))
        } finally {
            active.abort()
        }
        assertEquals(0, queryUri(uri))
    }

    @Test fun manualCleanupRemovesOnlyPrivateCacheContents() {
        val nested = File(context.cacheDir, "pdf-blitzkrieg-cleanup-test/nested")
        assertTrue(nested.mkdirs() || nested.isDirectory)
        val first = File(nested, "stale.bin").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
        val second = File(nested, "empty-directory-marker.bin").apply { writeBytes(byteArrayOf(5, 6)) }
        val unrelated = File(context.filesDir, "pdf-blitzkrieg-cleanup-test-keep.bin").apply { writeText("keep") }
        try {
            val report = OutputStore.cleanupTemporaryFiles(context)
            assertFalse(first.exists())
            assertFalse(second.exists())
            assertFalse(nested.exists())
            assertTrue(unrelated.readText() == "keep")
            assertTrue(report.deletedFiles >= 2)
            assertTrue(report.reclaimedBytes >= 6)
            assertEquals(0, report.failures)
        } finally {
            first.delete(); second.delete(); nested.delete(); unrelated.delete()
        }
    }

    private fun insertOrphan(prefix: String, bytes: ByteArray): Uri {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, "$prefix-${System.nanoTime()}.pdf")
            put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/PDF Blitzkrieg")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
        resolver.openOutputStream(uri, "w")!!.use { it.write(bytes) }
        return uri
    }

    private fun latestTestEntry(prefix: String): Uri? {
        val resolver = context.contentResolver
        val selection = "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} LIKE ?"
        resolver.query(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            arrayOf(MediaStore.MediaColumns._ID),
            selection,
            arrayOf(context.packageName, "$prefix-%"),
            "${MediaStore.MediaColumns.DATE_ADDED} DESC",
        )?.use { cursor -> if (cursor.moveToFirst()) return ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(0)) }
        return null
    }

    private fun queryUri(uri: Uri): Int = context.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns._ID), null, null, null)?.use { cursor ->
        assertTrue(cursor.count <= 1)
        cursor.count
    } ?: 0
}
