package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.PdfForge
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class JobStore(
    private val outputProvider: OutputProvider,
    private val executor: ExecutorService = Executors.newCachedThreadPool { runnable ->
        Thread(runnable, "PDF-Blitzkrieg-Job").apply { isDaemon = true }
    },
) {
    enum class State { QUEUED, RUNNING, COMPLETE, FAILED }

    class Job(val id: String) {
        @Volatile var state = State.QUEUED
        @Volatile var preparedPages = 0
        @Volatile var totalPages = 0
        @Volatile var result: OutputResult? = null
        @Volatile var reason: String? = null
        @Volatile var createdAt = System.currentTimeMillis()
        internal val settled = CountDownLatch(1)
        internal val contract = AtomicReference<PageContentContract?>()
    }

    private val jobs = ConcurrentHashMap<String, Job>()

    fun submit(contract: PageContentContract): String {
        prune()
        val job = Job(UUID.randomUUID().toString())
        job.contract.set(contract)
        job.totalPages = contract.pages.size
        jobs[job.id] = job
        executor.execute { run(job) }
        return job.id
    }

    private fun run(job: Job) {
        job.state = State.RUNNING
        var transaction: OutputTransaction? = null
        try {
            val contract = job.contract.get() ?: throw IllegalStateException("Missing job contract")
            transaction = outputProvider.create(contract.meta.title)
            val stats = transaction.outputStream.use { stream ->
                PdfForge.generate(contract, stream, progress = { prepared, total ->
                    job.preparedPages = prepared
                    job.totalPages = total
                })
            }
            job.result = transaction.commit(stats)
            job.state = State.COMPLETE
        } catch (error: Throwable) {
            try { transaction?.abort() } catch (_: Throwable) { }
            job.reason = (error.message ?: error.javaClass.simpleName).take(500)
            job.state = State.FAILED
        } finally {
            job.contract.set(null)
            job.settled.countDown()
        }
    }

    fun await(id: String, timeoutMs: Long): Job? {
        val job = jobs[id] ?: return null
        if (job.state == State.COMPLETE || job.state == State.FAILED) return job
        job.settled.await(timeoutMs, TimeUnit.MILLISECONDS)
        return job
    }

    fun get(id: String): Job? = jobs[id]

    fun json(job: Job): JSONObject = JSONObject()
        .put("jobId", job.id)
        .put("state", job.state.name.lowercase())
        .put("preparedPages", job.preparedPages)
        .put("totalPages", job.totalPages)
        .also { json ->
            job.result?.let { result ->
                json.put("uri", result.uri)
                json.put("sizeBytes", result.sizeBytes)
                json.put("durationMs", result.durationMs)
                json.put("pages", result.pages)
            }
            job.reason?.let { json.put("reason", it) }
        }

    private fun prune() {
        if (jobs.size < 32) return
        jobs.entries.sortedBy { it.value.createdAt }.take(jobs.size - 31).forEach { (id, job) ->
            if (job.state == State.COMPLETE || job.state == State.FAILED) jobs.remove(id, job)
        }
    }

    fun close() { executor.shutdownNow() }
}
