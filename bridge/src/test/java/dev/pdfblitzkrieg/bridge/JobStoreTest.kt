// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.GenerationStats
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.PageContent
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.TextRun
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class JobStoreTest {
    private val stores = mutableListOf<JobStore>()

    @After fun close() { stores.forEach { it.close() } }

    @Test fun cancellationAbortsUncommittedOutput() {
        val output = RecordingOutput()
        val store = store(output)
        val started = CountDownLatch(1)
        store.generator = { _, _, _, task ->
            started.countDown()
            while (!task.cancellation.isCancelled) Thread.sleep(5)
            throw CancellationException("cancelled at render checkpoint")
        }
        val id = store.submit(contract())
        assertTrue(started.await(2, TimeUnit.SECONDS))
        store.cancel("active")
        val job = store.await(id, 2_000)!!
        assertEquals(JobStore.State.CANCELLED, job.state)
        assertEquals(1, output.aborts)
        assertEquals(0, output.commits)
    }

    @Test fun timeoutUsesTheSameCancellationAndRollbackPath() {
        val output = RecordingOutput()
        val store = store(output, timeoutMs = 40)
        store.generator = { _, _, _, task ->
            while (!task.cancellation.isCancelled) Thread.sleep(5)
            throw CancellationException("watchdog cancellation")
        }
        val id = store.submit(contract())
        val job = store.await(id, 2_000)!!
        assertEquals(JobStore.State.CANCELLED, job.state)
        assertTrue(job.reason!!.contains("exceeded"))
        assertEquals(1, output.aborts)
    }

    @Test fun aSecondSubmissionIsRejectedInsteadOfQueuedForever() {
        val output = RecordingOutput()
        val store = store(output)
        val started = CountDownLatch(1)
        store.generator = { _, _, _, task ->
            started.countDown()
            while (!task.cancellation.isCancelled) Thread.sleep(5)
            throw CancellationException("done")
        }
        store.submit(contract())
        assertTrue(started.await(2, TimeUnit.SECONDS))
        try {
            store.submit(contract())
            fail("Concurrent job must be rejected")
        } catch (_: JobBusyException) { }
        store.close()
    }

    @Test fun failedGenerationRollsBackAndReleasesContract() {
        val output = RecordingOutput()
        val store = store(output)
        store.generator = { _, _, _, _ -> throw IOException("disk full") }
        val id = store.submit(contract())
        val job = store.await(id, 2_000)!!
        assertEquals(JobStore.State.FAILED, job.state)
        assertEquals("Storage or file I/O error during PDF generation", job.reason)
        assertTrue(!job.reason!!.contains("disk full"))
        assertEquals(1, output.aborts)
        assertEquals(null, job.contract.get())
    }

    @Test fun rendererFailureIsNotMisclassifiedAsExternalCancellation() {
        val output = RecordingOutput()
        val store = store(output)
        store.generator = { _, _, _, task ->
            task.cancellation.cancel() // PdfForge does this internally while unwinding any failure.
            throw IllegalStateException("real renderer failure")
        }
        val id = store.submit(contract())
        val job = store.await(id, 2_000)!!
        assertEquals(JobStore.State.FAILED, job.state)
        assertEquals("PDF generation failed", job.reason)
        assertTrue(!job.reason!!.contains("real renderer failure"))
        assertEquals(1, output.aborts)
    }

    @Test fun completedOutputCannotBeDeletedByLateCancellation() {
        val output = RecordingOutput()
        val store = store(output)
        store.generator = { contract, _, progress, _ ->
            progress(contract.pages.size, contract.pages.size)
            GenerationStats(contract.pages.size, 123, 4, "test-writer")
        }
        val id = store.submit(contract())
        val job = store.await(id, 2_000)!!
        assertEquals(JobStore.State.COMPLETE, job.state)
        store.cancel(id)
        assertEquals(JobStore.State.COMPLETE, job.state)
        assertEquals(0, output.aborts)
        assertEquals(1, output.commits)
        assertEquals("memory://result", store.json(job).getString("outputUri"))
        assertEquals("COMPLETE", store.json(job).getString("state"))
    }

    private fun store(output: RecordingOutput, timeoutMs: Long = 5_000) = JobStore(output, jobTimeoutMs = timeoutMs).also { stores += it }

    private fun contract() = PageContentContract(
        Meta("Job lifecycle"),
        listOf(PageContent(listOf(Block.Paragraph(listOf(TextRun("body")))))),
        emptyMap(),
    )

    private class RecordingOutput : OutputProvider {
        var aborts = 0
        var commits = 0
        override fun create(title: String): OutputTransaction = object : OutputTransaction {
            override val outputStream: OutputStream = ByteArrayOutputStream()
            override fun commit(stats: GenerationStats): OutputResult {
                commits++
                return OutputResult("memory://result", stats.sizeBytes, stats.durationMs, stats.pages)
            }
            override fun abort() { aborts++ }
        }
    }
}
