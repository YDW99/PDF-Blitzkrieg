package dev.pdfblitzkrieg

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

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
        val pending = OutputStore(context).create("cleanup-pending")
        pending.outputStream.use { it.write(byteArrayOf(4, 5, 6)) }
        val pendingUri = latestTestEntry("cleanup-pending")!!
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
        } finally {
            context.contentResolver.delete(committedUri, null, null)
        }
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
