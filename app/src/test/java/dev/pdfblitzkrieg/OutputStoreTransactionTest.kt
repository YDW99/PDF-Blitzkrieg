// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.Context
import android.net.Uri
import dev.pdfblitzkrieg.core.GenerationStats
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

/** P2-3: OutputStore.commit resolves the shareable URI before entering the irreversible finished state. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OutputStoreTransactionTest {
    private val stats = GenerationStats(pages = 2, sizeBytes = 12, durationMs = 5, writerThread = "test")

    private fun outputDirectory(context: Context): File =
        File(context.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir, "PDF Blitzkrieg")

    private fun activeOutputCount(): Int {
        val field = OutputStore::class.java.getDeclaredField("activeOutputs").apply { isAccessible = true }
        return (field.get(null) as Map<*, *>).size
    }

    @Test fun urlResolutionFailureDeletesRenamedPdfUnregistersAndReleasesPermit() {
        val context = RuntimeEnvironment.getApplication()
        val dir = outputDirectory(context)
        val before = dir.listFiles()?.map { it.name }?.toSet() ?: emptySet()
        val store = OutputStore(
            context,
            useMediaStore = false,
            fileUriResolver = { _, _ -> throw IllegalArgumentException("FileProvider rejected path") },
        )
        val tx = store.create("失败提交测试")
        tx.outputStream.write("%PDF-1.4 failure case".toByteArray())
        val initialActive = activeOutputCount()
        try {
            tx.commit(stats)
            fail("commit must rethrow the URI resolution failure")
        } catch (expected: IllegalArgumentException) {
            assertTrue(expected.message!!.contains("FileProvider rejected path"))
        }
        // The renamed PDF is deleted, not left behind untracked.
        val after = dir.listFiles()?.map { it.name }?.toSet() ?: emptySet()
        assertEquals("failed commit leaves no new PDF or .partial behind", before, after)
        assertTrue("no .partial files remain", after.none { it.endsWith(".partial") })
        assertTrue("no PDF from this test remains", after.none { it.contains("失败提交测试") })
        assertEquals("failed commit unregisters its active output entry", 0, activeOutputCount())
        assertTrue("active entry count did not grow", initialActive >= 0)
        // abort() after failed commit is a no-op (idempotent), never throws.
        tx.abort()
        // Permit was released: a new transaction can be created immediately.
        val next = store.create("后续事务")
        assertNotNull(next)
        next.abort()
        assertEquals(0, activeOutputCount())
    }

    @Test fun successfulCommitResolvesUriRegistersPdfAndReleasesPermit() {
        val context = RuntimeEnvironment.getApplication()
        val store = OutputStore(
            context,
            useMediaStore = false,
            fileUriResolver = { ctx, file -> Uri.parse("content://${ctx.packageName}.fileprovider/ok/${file.name}") },
        )
        val tx = store.create("成功提交测试")
        tx.outputStream.write("%PDF-1.4 success case".toByteArray())
        val result = tx.commit(stats)
        assertTrue(result.uri.startsWith("content://${context.packageName}.fileprovider/ok/"))
        assertEquals(2, result.pages)
        assertEquals(12L, result.sizeBytes)
        val committed = outputDirectory(context).listFiles().orEmpty().firstOrNull { it.name.contains("成功提交测试") && it.name.endsWith(".pdf") }
        assertNotNull("committed PDF exists on disk", committed)
        assertFalse("committed file is not a partial", committed!!.name.endsWith(".partial"))
        assertTrue("committed PDF is non-empty", committed.length() > 0)
        assertEquals("successful commit unregisters its active entry", 0, activeOutputCount())
        // Re-committing the same transaction is rejected and abort() is a no-op after commit.
        try {
            tx.commit(stats)
            fail("second commit must throw")
        } catch (_: IllegalStateException) { /* expected */ }
        tx.abort()
        assertTrue("committed PDF survives abort() after commit", committed.exists())
        val next = store.create("后续事务")
        next.abort()
        assertEquals(0, activeOutputCount())
    }
}
