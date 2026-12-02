package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.Executors

class RenderTaskRegistryTest {
    @Test fun forcedGcDoesNotReplaceStrongOwnershipAndFinallyClears() {
        val pool = Executors.newFixedThreadPool(4)
        val futures = (0 until 50).map {
            pool.submit {
                val task = RenderTask()
                RenderTaskRegistry.start(task)
                try {
                    System.gc()
                    if (it % 3 == 0) throw IllegalStateException("expected")
                } catch (_: IllegalStateException) {
                    // Explicit failure is a valid settlement.
                } finally { RenderTaskRegistry.finish(task) }
            }
        }
        futures.forEach { it.get() }
        pool.shutdown()
        assertEquals(0, RenderTaskRegistry.size())
    }
}
