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
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class JobStoreTest {
    @get:Rule val folder = TemporaryFolder()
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

    @Test fun rejectedExecutorMarksJobFailedAndAuditsExactlyOneSettledEvent() {
        val auditDir = folder.newFolder("audit-rejected-exec")
        val audit = AuditRecordStore(auditDir)
        val rejectingExecutor = Executors.newSingleThreadExecutor()
        rejectingExecutor.shutdown()
        // #132: use non-firing scheduler so the 5s real watchdog cannot pre-empt scheduling rejection.
        val output = RecordingOutput()
        val store = JobStore(
            output, executor = rejectingExecutor, jobTimeoutMs = 5_000,
            scheduler = nonFiringScheduler(), auditStore = audit,
        )
        stores += store

        val id = store.submit(contract())
        val job = store.get(id)!!
        assertEquals(JobStore.State.FAILED, job.state)
        assertEquals("Job scheduling failed", job.reason)
        assertTrue(job.settled.await(500, TimeUnit.MILLISECONDS))
        assertEquals(job, store.await(id, 100))
        assertEquals(null, job.contract.get())

        val events = audit.readAll()
        val submitted = events.filter { it.getString("event") == "job_submitted" && it.getString("jobId") == id }
        val settled = events.filter { it.getString("event") == "job_settled" && it.getString("jobId") == id }
        assertEquals(1, submitted.size)
        assertEquals(1, settled.size)
        assertEquals("FAILED", settled[0].getString("state"))

        // Active slot was released; another rejected submission also settles once instead of JobBusyException.
        val secondId = store.submit(contract())
        assertTrue(secondId != id)
        assertEquals(JobStore.State.FAILED, store.await(secondId, 500)!!.state)
        Thread.sleep(50)
        assertEquals(1, audit.readAll().count {
            it.getString("event") == "job_settled" && it.getString("jobId") == id
        })
        assertEquals(1, audit.readAll().count {
            it.getString("event") == "job_settled" && it.getString("jobId") == secondId
        })
    }

    @Test fun rejectedSchedulerMarksJobFailedWithoutRunningJobAndAuditsOnce() {
        val auditDir = folder.newFolder("audit-rejected-scheduler")
        val audit = AuditRecordStore(auditDir)
        val rejectingScheduler = Executors.newSingleThreadScheduledExecutor()
        rejectingScheduler.shutdown()
        val realExecutor = Executors.newSingleThreadExecutor()
        val runs = AtomicInteger(0)
        val store = JobStore(
            RecordingOutput(), executor = realExecutor, jobTimeoutMs = 5_000,
            scheduler = rejectingScheduler, auditStore = audit,
        )
        stores += store
        store.generator = { _, _, _, _ ->
            runs.incrementAndGet()
            GenerationStats(1, 1L, 1L, "test")
        }

        val id = store.submit(contract())
        val job = store.get(id)!!
        assertEquals(JobStore.State.FAILED, job.state)
        assertEquals("Job scheduling failed", job.reason)
        assertTrue(job.settled.await(500, TimeUnit.MILLISECONDS))
        Thread.sleep(50)
        assertEquals(0, runs.get())
        assertEquals(1, audit.readAll().count {
            it.getString("event") == "job_settled" && it.getString("jobId") == id
        })
    }

    @Test fun queuedJobCancelledBeforeRunStillWritesOneSettledEventAndCountsDownOnce() {
        val auditDir = folder.newFolder("audit-queued-cancel")
        val audit = AuditRecordStore(auditDir)
        val exec = Executors.newSingleThreadExecutor()
        val blockerStarted = CountDownLatch(1)
        val releaseBlocker = CountDownLatch(1)
        exec.execute {
            blockerStarted.countDown()
            releaseBlocker.await()
        }
        assertTrue(blockerStarted.await(1, TimeUnit.SECONDS))
        // #138: non-firing scheduler so 5s watchdog cannot cancel queued job before explicit test release.
        val store = JobStore(RecordingOutput(), executor = exec, jobTimeoutMs = 5_000, scheduler = nonFiringScheduler(), auditStore = audit)
        stores += store
        try {
            val id = store.submit(contract())
            val job = store.get(id)!!
            assertEquals(JobStore.State.QUEUED, job.state)
            store.cancel(id)
            assertEquals(JobStore.State.CANCELLED, job.state)
            assertTrue(job.settled.await(500, TimeUnit.MILLISECONDS))
            releaseBlocker.countDown()
            exec.shutdown()
            assertTrue(exec.awaitTermination(2, TimeUnit.SECONDS))
            Thread.sleep(50)
            assertEquals(1, audit.readAll().count {
                it.getString("event") == "job_settled" && it.getString("jobId") == id
            })
        } finally {
            releaseBlocker.countDown()
            store.close()
            exec.shutdownNow()
            assertTrue(exec.awaitTermination(2, TimeUnit.SECONDS))
        }
    }

    @Test fun rejectedExecutionAfterConcurrentCancelKeepsCancelledAndAuditsSettledOnce() {
        val audit = AuditRecordStore(folder.newFolder("audit-cancel-race-reject"))
        val enteredExecute = CountDownLatch(1)
        val allowReject = CountDownLatch(1)
        val calls = AtomicInteger(0)
        val blockingRejectExecutor = object : AbstractExecutorService() {
            @Volatile private var shutdown = false
            override fun execute(r: Runnable) {
                if (calls.getAndIncrement() == 0) {
                    enteredExecute.countDown()
                    try { allowReject.await() } catch (_: InterruptedException) { }
                    throw RejectedExecutionException("simulated rejection after concurrent cancel")
                }
                r.run()
            }
            override fun shutdown() { shutdown = true }
            override fun shutdownNow(): MutableList<Runnable> { shutdown = true; return mutableListOf() }
            override fun isShutdown() = shutdown
            override fun isTerminated() = shutdown
            override fun awaitTermination(timeout: Long, unit: TimeUnit) = shutdown
        }
        val store = JobStore(RecordingOutput(), executor = blockingRejectExecutor, jobTimeoutMs = 5_000, auditStore = audit)
        stores += store
        store.generator = { contract, _, _, _ -> GenerationStats(contract.pages.size, 32L, 1L, "ok") }
        val submittedId = java.util.concurrent.atomic.AtomicReference<String?>(null)
        val t = Thread({
            submittedId.set(store.submit(contract()))
        }, "submit-reject-thread").apply { isDaemon = true }
        try {
            t.start()
            assertTrue(enteredExecute.await(2, TimeUnit.SECONDS))
            val job = store.snapshot().firstOrNull() ?: throw AssertionError("Job not registered")
            val cancelled = store.cancel(job.id, "cancel during scheduling")
            assertEquals(JobStore.State.CANCELLED, cancelled?.state)
            allowReject.countDown()
            t.join(3_000)
            assertTrue("submit thread should return after rejection catch", !t.isAlive)
            assertEquals(job.id, submittedId.get())
            assertTrue(job.settled.await(1, TimeUnit.SECONDS))
            assertEquals("Cancelled state must not be overwritten by FAILED", JobStore.State.CANCELLED, job.state)
            assertEquals("cancel during scheduling", job.reason)
            assertEquals(null, job.contract.get())
            val settled = audit.readAll().filter {
                it.getString("event") == "job_settled" && it.getString("jobId") == job.id
            }
            assertEquals("Exactly one job_settled audit event", 1, settled.size)
            assertEquals("CANCELLED", settled[0].getString("state"))

            // Active slot was cleaned up and store can accept the next job.
            val nextId = store.submit(contract())
            assertTrue(nextId != job.id)
            assertEquals(JobStore.State.COMPLETE, store.await(nextId, 2_000)!!.state)
        } finally {
            allowReject.countDown()
            t.join(1_000)
        }
    }

    @Test fun concurrentRunStartAndCancelInterleavingSettlesCancelledOnceWithMatchingAudit() {
        val audit = AuditRecordStore(folder.newFolder("audit-run-cancel-interleave"))
        val tasks = java.util.concurrent.LinkedBlockingQueue<Runnable>()
        val manualExecutor = object : AbstractExecutorService() {
            @Volatile private var shutdown = false
            override fun execute(command: Runnable) { tasks.put(command) }
            override fun shutdown() { shutdown = true }
            override fun shutdownNow(): MutableList<Runnable> { shutdown = true; return mutableListOf() }
            override fun isShutdown() = shutdown
            override fun isTerminated() = shutdown
            override fun awaitTermination(timeout: Long, unit: TimeUnit) = shutdown
        }
        // #98: inject a non-firing scheduler so the 10s watchdog cannot pre-empt queued cancellation on slow
        // CI hosts; bounded join()/await() below still detect deadlocks. (#99) The 30-round gate race remains
        // non-deterministic by design (no test-only hook added to production JobStore.run).
        val store = JobStore(RecordingOutput(), executor = manualExecutor, jobTimeoutMs = 10_000, scheduler = nonFiringScheduler(), auditStore = audit)
        stores += store
        store.generator = { _, _, _, task ->
            // #126: no wall-clock self-exit — generator exits ONLY after real cancellation is observed;
            // finite bounds live exclusively on test-thread join()/await() below and cleanup cancel in finally.
            while (!task.cancellation.isCancelled) Thread.yield()
            throw CancellationException("cancelled by interleaved cancel()")
        }
        for (round in 0 until 30) {
            val id = store.submit(contract())
            val task = tasks.poll(2, TimeUnit.SECONDS) ?: run {
                store.cancel(id, "test cleanup")
                throw AssertionError("task not queued on round $round")
            }
            val gate = CountDownLatch(1)
            val runThread = Thread({ gate.await(); task.run() }, "run-$round").apply { isDaemon = true; start() }
            val cancelThread = Thread({ gate.await(); store.cancel(id, "concurrent start/cancel") }, "cancel-$round").apply { isDaemon = true; start() }
            try {
                gate.countDown()
                runThread.join(5_000)
                cancelThread.join(5_000)
                assertTrue("run thread finished round $round", !runThread.isAlive)
                assertTrue("cancel thread finished round $round", !cancelThread.isAlive)
                val job = store.get(id)!!
                assertTrue(job.settled.await(1, TimeUnit.SECONDS))
                assertEquals(JobStore.State.CANCELLED, job.state)
                assertEquals("concurrent start/cancel", job.reason)
                val settled = audit.readAll().filter {
                    it.getString("event") == "job_settled" && it.getString("jobId") == id
                }
                assertEquals("round $round must emit exactly one job_settled", 1, settled.size)
                assertEquals("round $round audit state must equal final CANCELLED state", job.state.name, settled[0].getString("state"))
                assertEquals("CANCELLED", settled[0].getString("state"))
            } finally {
                // Guarantee cancellation even on assertion failure so generator threads can never linger.
                gate.countDown()
                store.cancel(id, "test cleanup")
                runThread.join(1_000)
                cancelThread.join(1_000)
            }
        }
    }

    private fun nonFiringScheduler(): java.util.concurrent.ScheduledExecutorService {
        val pool = object : java.util.concurrent.ScheduledThreadPoolExecutor(1) {
            override fun schedule(command: Runnable, delay: Long, unit: TimeUnit): java.util.concurrent.ScheduledFuture<*> {
                return object : java.util.concurrent.ScheduledFuture<Any?> {
                    @Volatile private var cancelled = false
                    override fun cancel(mayInterruptIfRunning: Boolean): Boolean { cancelled = true; return true }
                    override fun isCancelled() = cancelled
                    override fun isDone() = cancelled
                    override fun get(): Any? = null
                    override fun get(timeout: Long, unit: TimeUnit): Any? = null
                    override fun getDelay(unit: TimeUnit): Long = unit.convert(1, TimeUnit.DAYS)
                    override fun compareTo(other: java.util.concurrent.Delayed): Int = 0
                }
            }
        }
        pool.prestartCoreThread()
        return pool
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
