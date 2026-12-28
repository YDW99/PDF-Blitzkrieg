// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class RenderTaskRegistryTest {
    private fun startAndDropStrongReference(): Pair<String, WeakReference<RenderTask>> {
        val task = RenderTask()
        val id = task.id
        val weak = WeakReference(task)
        RenderTaskRegistry.start(task)
        return id to weak
    }

    @Test fun registryStronglyOwnsUnreferencedTaskAcrossForcedGc() {
        val (id, weak) = startAndDropStrongReference()
        try {
            // No strong local variable or holder references the RenderTask here.
            repeat(12) {
                System.gc()
                Thread.sleep(30)
            }
            assertNotNull("Registry must strongly hold an active task across forced GC", weak.get())
            assertTrue(RenderTaskRegistry.snapshot().contains(id))
            assertEquals(1, RenderTaskRegistry.size())

            RenderTaskRegistry.cancelAll()
            assertTrue("cancelAll must reach the still-registered task", weak.get()!!.cancellation.isCancelled)
        } finally {
            weak.get()?.let { RenderTaskRegistry.finish(it) }
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    private fun runProductionLifecycle(
        mode: String,
        observedTask: AtomicReference<RenderTask>?,
        startedLatch: CountDownLatch,
    ): Pair<Int, WeakReference<RenderTask>> {
        val task = RenderTask()
        val weak = WeakReference(task)
        val result: Int = withRenderTaskRegistration<Int>(task) {
            observedTask?.set(task)
            startedLatch.countDown()
            if (mode == "failure") throw java.io.IOException("synthetic writer failure")
            if (mode == "cancel") {
                while (true) {
                    task.cancellation.throwIfCancelled()
                    Thread.sleep(5)
                }
            }
            42
        }
        return result to weak
    }

    @Test fun productionLifecycleClearsRegistryWithoutTestFinishOnAllExitPaths() {
        val pool = Executors.newSingleThreadExecutor()
        try {
            // Normal completion
            val normalLatch = CountDownLatch(1)
            val normalFuture = pool.submit<Pair<Int, WeakReference<RenderTask>>> {
                runProductionLifecycle("normal", null, normalLatch)
            }
            assertEquals(42, normalFuture.get(5, TimeUnit.SECONDS).first)
            assertEquals(0, RenderTaskRegistry.size())

            // Failure path
            val failureLatch = CountDownLatch(1)
            val failureFuture = pool.submit<Pair<Int, WeakReference<RenderTask>>> {
                runProductionLifecycle("failure", null, failureLatch)
            }
            try {
                failureFuture.get(5, TimeUnit.SECONDS)
                throw AssertionError("Failure must propagate")
            } catch (error: java.util.concurrent.ExecutionException) {
                assertTrue(error.cause is java.io.IOException)
            }
            assertEquals(0, RenderTaskRegistry.size())

            // External cancellation path: task started and externally cancelled while registered.
            val cancelLatch = CountDownLatch(1)
            val taskRef = AtomicReference<RenderTask?>()
            val cancelFuture = pool.submit<Pair<Int, WeakReference<RenderTask>>> {
                runProductionLifecycle("cancel", taskRef as AtomicReference<RenderTask>, cancelLatch)
            }
            assertTrue(cancelLatch.await(5, TimeUnit.SECONDS))
            taskRef.get()!!.cancel()
            taskRef.set(null)
            try {
                cancelFuture.get(5, TimeUnit.SECONDS)
                throw AssertionError("Cancellation must propagate")
            } catch (error: java.util.concurrent.ExecutionException) {
                assertTrue(error.cause is java.util.concurrent.CancellationException)
            }
            assertEquals(0, RenderTaskRegistry.size())
            assertTrue(RenderTaskRegistry.snapshot().isEmpty())
        } finally {
            pool.shutdownNow()
        }
    }

    private fun runAndReturnWeakOnly(): Pair<String, WeakReference<RenderTask>> {
        val task = RenderTask()
        val id = task.id
        val weak = WeakReference(task)
        withRenderTaskRegistration(task) { /* production work finishes */ }
        assertEquals(0, RenderTaskRegistry.size())
        return id to weak
    }

    @Test fun taskIsCollectableAfterProductionUnregisters() {
        val (id, weak) = runAndReturnWeakOnly()
        assertTrue(!RenderTaskRegistry.snapshot().contains(id))
        repeat(20) {
            System.gc()
            Thread.sleep(25)
            if (weak.get() == null) return
        }
        assertNull("Task must be collectable after production unregisters it", weak.get())
    }
}
