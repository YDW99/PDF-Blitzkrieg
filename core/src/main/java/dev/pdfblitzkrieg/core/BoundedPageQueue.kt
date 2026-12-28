// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.util.ArrayDeque
import java.util.concurrent.CancellationException
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

class QueueFailedException(cause: Throwable) : RuntimeException(cause)

/** A closeable bounded queue. take() never lets a failed producer look successful. */
class BoundedPageQueue<T : Any>(val capacity: Int) {
    init { require(capacity >= 1) }
    private val lock = ReentrantLock()
    private val notEmpty = lock.newCondition()
    private val notFull = lock.newCondition()
    private val items = ArrayDeque<T>(capacity)
    private var finished = false
    private var failure: Throwable? = null

    val size: Int get() = lock.withLock { items.size }

    fun put(item: T, cancelled: () -> Boolean = { false }) = lock.withLock {
        while (items.size >= capacity && failure == null && !finished) {
            if (cancelled()) throw CancellationException("Page preparation cancelled")
            notFull.await(100, TimeUnit.MILLISECONDS)
        }
        failure?.let { throw QueueFailedException(it) }
        if (finished) throw IllegalStateException("Queue already finished")
        if (cancelled()) throw CancellationException("Page preparation cancelled")
        items.addLast(item)
        notEmpty.signal()
    }

    /** Null is the exclusive, normal end-of-stream marker. */
    fun take(): T? = lock.withLock {
        while (items.isEmpty() && !finished && failure == null) {
            notEmpty.await(100, TimeUnit.MILLISECONDS)
        }
        failure?.let { throw QueueFailedException(it) }
        if (items.isEmpty() && finished) return@withLock null
        val value = items.removeFirst()
        notFull.signal()
        value
    }

    fun finish() = lock.withLock {
        finished = true
        notEmpty.signalAll()
        notFull.signalAll()
    }

    fun fail(error: Throwable) = lock.withLock {
        if (failure == null) failure = error
        finished = true
        notEmpty.signalAll()
        notFull.signalAll()
    }

    fun drain(): List<T> = lock.withLock {
        val result = items.toList()
        items.clear()
        notFull.signalAll()
        result
    }
}
