package dev.pdfblitzkrieg.core

import java.io.OutputStream
import java.util.ArrayDeque
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

object PdfForge {
    /**
     * Deterministic page-content -> PDF bytes. The bounded sliding window includes work in the
     * preparer pool, completed Future results and queued chunks; no unbounded producer exists.
     */
    @JvmStatic
    @JvmOverloads
    fun generate(
        contract: PageContentContract,
        outputStream: OutputStream,
        options: GenerationOptions = GenerationOptions(),
        progress: (Int, Int) -> Unit = { _, _ -> },
        task: RenderTask = RenderTask(),
    ): GenerationStats {
        validateContractLinks(contract)
        val geometry = PageGeometry.from(contract.meta.print)
        val selection = PageSelection.parse(contract.meta.print.pageRange)
        val writeLinks = contract.pages.any { page ->
            page.blocks.filterIsInstance<Block.Layout>().any { it.links.isNotEmpty() }
        }
        RenderTaskRegistry.start(task)
        val queue = BoundedPageQueue<PreparedChunk>(options.queueCapacity)
        val writer = PdfWriter(
            outputStream, task.cancellation, progress, writeLinks,
            options.linkContext, options.temporaryDirectory, geometry, selection,
        )
        var preparer: ExecutorService? = null
        val pending = ArrayDeque<Future<PreparedChunk>>()
        var writerFuture: Future<GenerationStats>? = null
        var inTransit: PreparedChunk? = null
        try {
            writerFuture = writer.start(queue, contract.pages.size)
            preparer = Executors.newFixedThreadPool(options.preparerThreads) { runnable ->
                Thread(runnable, "PDF-Blitzkrieg-Preparer-${System.nanoTime()}").apply { isDaemon = true }
            }
            val engine = PagePreparer(task.cancellation, options.visualTextAssets, geometry)
            var next = 0

            fun submitOne() {
                val index = next++
                val content = contract.pages[index]
                pending.addLast(preparer.submit(Callable { engine.prepare(index, content, contract.resources) }))
            }
            while (next < contract.pages.size && pending.size < options.maxInFlight) submitOne()

            while (pending.isNotEmpty()) {
                task.cancellation.throwIfCancelled()
                val first = pending.first()
                val chunk = await(first, task, writerFuture)
                pending.removeFirst()
                inTransit = chunk
                queue.put(chunk) {
                    if (writerFuture.isDone) awaitWriter(writerFuture, task)
                    task.cancellation.isCancelled
                }
                inTransit = null
                while (next < contract.pages.size && pending.size < options.maxInFlight) submitOne()
            }
            queue.finish()
            return awaitWriter(writerFuture, task)
        } catch (error: Throwable) {
            task.cancellation.cancel()
            inTransit?.close()
            queue.fail(error)
            pending.forEach { future ->
                if (future.isDone) {
                    try { future.get().close() } catch (_: Throwable) { }
                } else future.cancel(true)
            }
            queue.drain().forEach { it.close() }
            writerFuture?.cancel(true)
            throw unwrap(error)
        } finally {
            queue.drain().forEach { it.close() }
            preparer?.shutdownNow()
            writer.shutdown()
            RenderTaskRegistry.finish(task)
        }
    }

    private fun await(
        future: Future<PreparedChunk>,
        task: RenderTask,
        writer: Future<GenerationStats>,
    ): PreparedChunk {
        while (true) {
            task.cancellation.throwIfCancelled()
            if (writer.isDone) awaitWriter(writer, task)
            try { return future.get(100, TimeUnit.MILLISECONDS) } catch (_: TimeoutException) { }
        }
    }

    private fun awaitWriter(future: Future<GenerationStats>, task: RenderTask): GenerationStats {
        while (true) {
            task.cancellation.throwIfCancelled()
            try { return future.get(100, TimeUnit.MILLISECONDS) } catch (_: TimeoutException) { }
        }
    }

    private fun unwrap(error: Throwable): Throwable {
        if (error is ExecutionException && error.cause != null) return unwrap(error.cause!!)
        if (error is QueueFailedException && error.cause != null) return unwrap(error.cause!!)
        return error
    }
}
