// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean

class CancellationToken {
    private val cancelled = AtomicBoolean(false)
    val isCancelled: Boolean get() = cancelled.get()
    fun cancel() { cancelled.set(true) }
    fun throwIfCancelled() { if (isCancelled) throw CancellationException("PDF generation cancelled") }
}

/** A strong, inspectable handle spanning asynchronous/native callback boundaries. */
class RenderTask(val id: String = UUID.randomUUID().toString()) {
    val cancellation = CancellationToken()
    private val externallyCancelled = AtomicBoolean(false)
    val isCancellationRequested: Boolean get() = externallyCancelled.get()
    fun cancel() {
        externallyCancelled.set(true)
        cancellation.cancel()
    }
}

internal inline fun <T> withRenderTaskRegistration(task: RenderTask, block: () -> T): T {
    RenderTaskRegistry.start(task)
    return try {
        block()
    } finally {
        RenderTaskRegistry.finish(task)
    }
}

object RenderTaskRegistry {
    private val roots = ConcurrentHashMap.newKeySet<RenderTask>()

    fun start(task: RenderTask) {
        check(roots.add(task)) { "Task already registered: ${task.id}" }
    }
    fun finish(task: RenderTask) { roots.remove(task) }
    fun size(): Int = roots.size
    fun snapshot(): List<String> = roots.map { it.id }.sorted()
    fun cancelAll() { roots.forEach { it.cancel() } }
}
