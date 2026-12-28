// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class BoundedPageQueueTest {
    @Test fun boundedAndOrderedUnderBackpressure() {
        val queue = BoundedPageQueue<Int>(2)
        val output = Collections.synchronizedList(mutableListOf<Int>())
        val peak = AtomicInteger()
        val pool = Executors.newFixedThreadPool(2)
        val producer = pool.submit {
            repeat(100) {
                queue.put(it)
                peak.updateAndGet { old -> maxOf(old, queue.size) }
            }
            queue.finish()
        }
        val consumer = pool.submit {
            while (true) {
                val item = queue.take() ?: break
                output += item
                if (item % 7 == 0) Thread.sleep(2)
            }
        }
        producer.get(); consumer.get(); pool.shutdown()
        assertEquals((0 until 100).toList(), output)
        assertTrue("peak=${peak.get()}", peak.get() <= 2)
    }

    @Test(expected = QueueFailedException::class)
    fun failureCannotLookLikeCleanEnd() {
        val queue = BoundedPageQueue<Int>(1)
        queue.fail(IllegalStateException("expected"))
        queue.take()
    }
}
