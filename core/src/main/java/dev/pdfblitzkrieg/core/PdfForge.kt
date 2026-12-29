// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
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
import java.util.concurrent.atomic.AtomicLong

internal fun hasSlidingWindowCapacity(pendingCount: Int, queueSize: Int, maxInFlight: Int): Boolean =
    pendingCount + queueSize < maxInFlight

/** Single source of truth for PdfForge's needsPostProcess gate (links, headings, layout headings or forms). */
internal fun contractNeedsPostProcess(contract: PageContentContract): Boolean {
    val hasLinks = contract.pages.any { page ->
        page.blocks.filterIsInstance<Block.Layout>().any { it.links.isNotEmpty() }
    }
    val hasOutlinesOrForms = contract.pages.any { page ->
        page.blocks.any { block ->
            block is Block.Heading || (block is Block.Layout && (block.headings.isNotEmpty() || block.formFields.isNotEmpty()))
        }
    }
    return hasLinks || hasOutlinesOrForms
}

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
        // Validate synchronously before task registration, writer resources or temp files.
        validateContract(contract)
        return withRenderTaskRegistration(task) {
            generateValidated(contract, outputStream, options, progress, task)
        }
    }

    private fun generateValidated(
        contract: PageContentContract,
        outputStream: OutputStream,
        options: GenerationOptions,
        progress: (Int, Int) -> Unit,
        task: RenderTask,
    ): GenerationStats {
        val geometry = PageGeometry.from(contract.meta.print)
        val selection = PageSelection.parse(contract.meta.print.pageRange)
        val needsPostProcess = contractNeedsPostProcess(contract)
        val queue = BoundedPageQueue<PreparedChunk>(options.queueCapacity)
        val queueResidentBytes = AtomicLong(0L)
        val effectiveByteBudget = options.memoryBudgetBytes.coerceAtLeast(16L * 1024 * 1024)
        val writer = PdfWriter(
            outputStream, task.cancellation, progress, needsPostProcess,
            options.linkContext, options.temporaryDirectory, geometry, selection,
        ) { releasedBytes ->
            queueResidentBytes.updateAndGet { current -> maxOf(0L, current - releasedBytes) }
        }
        var preparer: ExecutorService? = null
        val pending = ArrayDeque<Future<PreparedChunk>>()
        var writerFuture: Future<GenerationStats>? = null
        var inTransit: PreparedChunk? = null
        try {
            writerFuture = writer.start(queue, contract.pages.size)
            preparer = Executors.newFixedThreadPool(options.preparerThreads) { runnable ->
                Thread(runnable, "PDF-Blitzkrieg-Preparer-${System.nanoTime()}").apply { isDaemon = true }
            }
            val engine = PagePreparer(task.cancellation, options.visualTextAssets, geometry, options.memoryBudgetBytes)
            var next = 0

            fun submitOne() {
                val index = next++
                val content = contract.pages[index]
                pending.addLast(preparer!!.submit(Callable { engine.prepare(index, content, contract.resources, contract.version) }))
            }

            fun hasWindowCapacity(): Boolean =
                hasSlidingWindowCapacity(pending.size, queue.size, options.maxInFlight)

            while (next < contract.pages.size && hasWindowCapacity()) submitOne()

            while (pending.isNotEmpty()) {
                task.cancellation.throwIfCancelled()
                val first = pending.first()
                val chunk = await(first, task, writerFuture)
                pending.removeFirst()
                inTransit = chunk
                // Resident byte budget backpressure: never block an empty queue (forward progress).
                while (queue.size > 0 &&
                    queueResidentBytes.get() > effectiveByteBudget &&
                    writerFuture.isDone.not()) {
                    task.cancellation.throwIfCancelled()
                    Thread.sleep(20)
                }
                queueResidentBytes.addAndGet(chunk.estimatedBytes)
                queue.put(chunk) {
                    if (writerFuture.isDone) awaitWriter(writerFuture, task)
                    task.cancellation.isCancelled
                }
                // Ownership transfers to the queue/writer only after put succeeds.
                inTransit = null
                while (next < contract.pages.size && hasWindowCapacity()) submitOne()
            }
            queue.finish()
            return awaitWriter(writerFuture, task)
        } catch (error: Throwable) {
            task.cancellation.cancel()
            queue.fail(error)
            pending.forEach { future ->
                // Atomic cancel test: false + !isCancelled means completed normally; close its result.
                if (!future.cancel(true) && !future.isCancelled) {
                    try { future.get().close() } catch (_: Throwable) { }
                }
            }
            writerFuture?.cancel(true)
            preparer?.shutdownNow()
            writer.shutdown()
            throw unwrap(error)
        } finally {
            // Single queue drain point (SIM-04); PreparedPage.close is also idempotent.
            queue.drain().forEach { it.close() }
            inTransit?.close()
            preparer?.shutdownNow()
            writer.shutdown()
            // Bounded waits ensure writer/preparer threads have actually exited (or timeout
            // elapses without masking the original error) before caller closes outputStream.
            try { preparer?.awaitTermination(2_000, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
            try { writer.awaitExit(2_000) } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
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
