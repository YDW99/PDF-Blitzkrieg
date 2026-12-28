// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import android.content.Context
import android.content.res.AssetManager
import dev.pdfblitzkrieg.core.GenerationOptions
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.PdfForge
import dev.pdfblitzkrieg.core.RenderTask
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class JobBusyException : IllegalStateException("Another PDF generation is already active")

class JobStore(
    private val outputProvider: OutputProvider,
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "PDF-Blitzkrieg-Job").apply { isDaemon = true }
    },
    private val jobTimeoutMs: Long = 6 * 60_000,
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "PDF-Blitzkrieg-Timeout").apply { isDaemon = true }
    },
    private val visualTextAssets: AssetManager? = null,
    private val linkContext: Context? = null,
    private val temporaryDirectory: File? = null,
) {
    enum class State { QUEUED, RUNNING, COMPLETE, FAILED, CANCELLED }

    class Job(val id: String) {
        @Volatile var state = State.QUEUED
        @Volatile var preparedPages = 0
        @Volatile var totalPages = 0
        @Volatile var result: OutputResult? = null
        @Volatile var reason: String? = null
        @Volatile var warnings: List<String> = emptyList()
        @Volatile var createdAt = System.currentTimeMillis()
        internal val settled = CountDownLatch(1)
        internal val contract = AtomicReference<PageContentContract?>()
        internal val renderTask = RenderTask(id)
        internal var timeout: ScheduledFuture<*>? = null
        internal val terminal: Boolean get() = state == State.COMPLETE || state == State.FAILED || state == State.CANCELLED
    }

    private val jobs = ConcurrentHashMap<String, Job>()
    private val active = AtomicReference<String?>(null)
    private val submitLock = Any()
    @Volatile private var closed = false
    val isClosed: Boolean get() = closed
    internal var generator: (PageContentContract, OutputStream, (Int, Int) -> Unit, RenderTask) -> dev.pdfblitzkrieg.core.GenerationStats =
        { contract, stream, progress, task ->
            PdfForge.generate(
                contract, stream,
                options = GenerationOptions(
                    visualTextAssets = visualTextAssets,
                    linkContext = linkContext,
                    temporaryDirectory = temporaryDirectory,
                ),
                progress = progress, task = task,
            )
        }

    fun submit(contract: PageContentContract): String {
        prune()
        synchronized(submitLock) {
            if (closed) throw IllegalStateException("Job store is closed")
            active.get()?.let { id ->
                val existing = jobs[id]
                if (existing != null && !existing.terminal) throw JobBusyException()
                active.compareAndSet(id, null)
            }
            val job = Job(UUID.randomUUID().toString())
            job.contract.set(contract)
            job.warnings = scriptVersionWarnings(contract.meta.scriptVersion)
            job.totalPages = contract.pages.size
            jobs[job.id] = job
            active.set(job.id)
            try {
                job.timeout = scheduler.schedule({ cancel(job.id, "Generation exceeded ${jobTimeoutMs} ms") }, jobTimeoutMs, TimeUnit.MILLISECONDS)
                executor.execute { run(job) }
            } catch (error: Throwable) {
                active.compareAndSet(job.id, null)
                job.timeout?.cancel(false)
                job.contract.set(null)
                job.renderTask.cancel()
                job.state = if (closed || error is java.util.concurrent.RejectedExecutionException) State.CANCELLED else State.FAILED
                job.reason = error.message ?: "Job scheduling failed"
                job.settled.countDown()
                throw error
            }
            return job.id
        }
    }

    private fun run(job: Job) {
        if (job.terminal) return
        if (job.renderTask.cancellation.isCancelled) {
            settleCancelled(job, "PDF generation cancelled")
            return
        }
        job.state = State.RUNNING
        var transaction: OutputTransaction? = null
        var committed = false
        try {
            val contract = job.contract.get() ?: throw IllegalStateException("Missing job contract")
            job.renderTask.cancellation.throwIfCancelled()
            transaction = outputProvider.create(contract.meta.title)
            val stats = transaction.outputStream.use { stream ->
                generator(contract, stream, { prepared, total ->
                    job.preparedPages = prepared
                    job.totalPages = total
                }, job.renderTask)
            }
            job.renderTask.cancellation.throwIfCancelled()
            // Cancellation and commit are linearized: once commit wins, cancellation must not
            // delete a user-visible PDF. Otherwise cancellation wins and the transaction aborts.
            synchronized(job) {
                job.renderTask.cancellation.throwIfCancelled()
                job.result = transaction.commit(stats)
                committed = true
                job.state = State.COMPLETE
            }
        } catch (error: Throwable) {
            if (job.reason == null || !job.renderTask.isCancellationRequested) {
                job.reason = (error.message ?: error.javaClass.simpleName).take(500)
            }
            job.state = if (job.renderTask.isCancellationRequested) State.CANCELLED else State.FAILED
        } finally {
            if (!committed) try { transaction?.abort() } catch (_: Throwable) { }
            job.contract.set(null)
            job.timeout?.cancel(false)
            active.compareAndSet(job.id, null)
            job.settled.countDown()
        }
    }

    private fun settleCancelled(job: Job, reason: String) {
        if (job.reason == null) job.reason = reason
        job.state = State.CANCELLED
        job.contract.set(null)
        job.timeout?.cancel(false)
        active.compareAndSet(job.id, null)
        job.settled.countDown()
    }

    fun cancel(id: String, reason: String = "PDF generation cancelled"): Job? {
        val actualId = if (id == "active") active.get() ?: return null else id
        val job = jobs[actualId] ?: return null
        synchronized(job) {
            if (job.terminal) return job
            job.reason = reason
            job.renderTask.cancel()
            if (job.state == State.QUEUED) {
                job.state = State.CANCELLED
                job.contract.set(null)
                job.timeout?.cancel(false)
                active.compareAndSet(job.id, null)
                job.settled.countDown()
            }
        }
        return job
    }

    fun await(id: String, timeoutMs: Long): Job? {
        val job = jobs[id] ?: return null
        if (job.terminal) return job
        job.settled.await(timeoutMs, TimeUnit.MILLISECONDS)
        return job
    }

    fun get(id: String): Job? = jobs[id]
    fun snapshot(): List<Job> = jobs.values.sortedByDescending { it.createdAt }

    fun json(job: Job): JSONObject = JSONObject()
        .put("jobId", job.id)
        .put("id", job.id)
        .put("state", job.state.name)
        .put("preparedPages", job.preparedPages)
        .put("completedPages", job.preparedPages)
        .put("totalPages", job.totalPages)
        .put("createdAt", job.createdAt)
        .also { json ->
            job.result?.let { result ->
                json.put("uri", result.uri)
                json.put("outputUri", result.uri)
                json.put("sizeBytes", result.sizeBytes)
                json.put("durationMs", result.durationMs)
                json.put("pages", result.pages)
            }
            job.reason?.let {
                json.put("reason", it)
                json.put("error", it)
            }
            json.put("warnings", org.json.JSONArray(job.warnings))
        }

    private fun prune() {
        if (jobs.size < 32) return
        val cutoff = System.currentTimeMillis() - PRUNE_RETENTION_MS
        jobs.entries.sortedBy { it.value.createdAt }.take(jobs.size - 31).forEach { (id, job) ->
            if (job.terminal && job.createdAt < cutoff) jobs.remove(id, job)
        }
    }

    fun close() {
        val running: Job?
        synchronized(submitLock) {
            if (closed) return
            closed = true
            running = active.get()?.let { id -> cancel(id, "Local bridge stopped") }
        }
        scheduler.shutdownNow()
        executor.shutdownNow()
        // PdfForge checks cancellation at 100 ms boundaries. A short bounded wait prevents an
        // old writer from overlapping a replacement service while still avoiding an ANR.
        if (running != null && !running.terminal) running.settled.await(1_500, TimeUnit.MILLISECONDS)
    }

    private companion object {
        const val PRUNE_RETENTION_MS = 10 * 60_000L
        const val EXPECTED_SCRIPT_VERSION = "0.3.34"

        /** A bridge cannot tell which userscript build a browser tab runs; this catches stale installs. */
        fun scriptVersionWarnings(version: String): List<String> = when {
            version.isBlank() -> listOf(
                "浏览器里的油猴脚本缺少版本号（应为 v$EXPECTED_SCRIPT_VERSION，当前仍是 v0.3.5 或更早），请卸载旧脚本并安装 v$EXPECTED_SCRIPT_VERSION 后重新生成"
            )
            version != EXPECTED_SCRIPT_VERSION -> listOf(
                "油猴脚本版本 v$version 与 App 需要的 v$EXPECTED_SCRIPT_VERSION 不一致，请安装 v$EXPECTED_SCRIPT_VERSION 脚本后重新生成"
            )
            else -> emptyList()
        }
    }
}
