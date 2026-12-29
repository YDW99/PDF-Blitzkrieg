// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.Context
import dev.pdfblitzkrieg.bridge.OutputTransaction
import dev.pdfblitzkrieg.core.GenerationOptions
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.PdfForge
import dev.pdfblitzkrieg.core.RenderTask
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Process-scoped direct PDF runner. Survives Activity configuration changes (rotation), exposes
 * cancellation and a 6-minute watchdog, and clears the active task atomically before notifying UI.
 */
object DirectPdfRunner {
    data class State(
        val running: Boolean,
        val statusText: String,
        val lastUri: String?,
        val openVisible: Boolean,
    )

    private const val WATCHDOG_TIMEOUT_MS = 6L * 60_000L
    private val lock = Any()
    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "blitzkrieg-direct-pdf").apply { isDaemon = true }
    }
    private val watchdog = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "blitzkrieg-direct-watchdog").apply { isDaemon = true }
    }
    private var activeTask: RenderTask? = null
    private var committedTask: RenderTask? = null
    private var timeoutFuture: ScheduledFuture<*>? = null
    private val listeners = CopyOnWriteArrayList<(State) -> Unit>()

    @Volatile private var state = State(false, "尚未生成", null, false)

    fun currentState(): State = state

    fun addListener(listener: (State) -> Unit) {
        listeners.add(listener)
        listener(state)
    }

    fun removeListener(listener: (State) -> Unit) {
        listeners.remove(listener)
    }

    fun cancelCurrent(): Boolean {
        val next: State?
        synchronized(lock) {
            val task = activeTask ?: return false
            // A committed output is final: late cancellation must not claim it was rolled back.
            if (committedTask === task) return false
            task.cancel()
            next = if (state.running) {
                state.copy(statusText = "正在取消，清理未完成文件…").also { state = it }
            } else null
        }
        next?.let { emit(it) }
        return true
    }

    fun start(
        context: Context,
        contractProvider: () -> PageContentContract,
        onCommitted: () -> Unit = {},
    ): Boolean {
        val appContext = context.applicationContext
        val task = RenderTask()
        val started = synchronized(lock) {
            if (activeTask != null) false else {
                activeTask = task
                committedTask = null
                true
            }
        }
        if (!started) return false

        val runningState = synchronized(lock) {
            state.copy(running = true, statusText = "正在准备页面并串行写入…").also { state = it }
        }
        emit(runningState)

        val future = watchdog.schedule({
            val cancelIt = synchronized(lock) {
                if (activeTask === task && committedTask !== task) task else null
            }
            if (cancelIt != null) {
                cancelIt.cancel()
                val cancelling = synchronized(lock) {
                    if (activeTask === task && committedTask !== task && state.running) {
                        state.copy(statusText = "生成超过 6 分钟看门狗时限，正在取消并清理…").also { state = it }
                    } else null
                }
                cancelling?.let { emit(it) }
            }
        }, WATCHDOG_TIMEOUT_MS, TimeUnit.MILLISECONDS)

        synchronized(lock) {
            if (activeTask === task) timeoutFuture = future else future.cancel(false)
        }

        executor.execute {
            var transaction: OutputTransaction? = null
            var committed = false
            var outcome: State? = null
            try {
                task.cancellation.throwIfCancelled()
                val contract = contractProvider()
                task.cancellation.throwIfCancelled()
                val activeTransaction = OutputStore(appContext).create(contract.meta.title)
                transaction = activeTransaction
                val stats = activeTransaction.outputStream.use { output ->
                    PdfForge.generate(
                        contract, output,
                        options = GenerationOptions(
                            visualTextAssets = appContext.assets,
                            linkContext = appContext,
                            temporaryDirectory = appContext.cacheDir,
                        ),
                        task = task,
                    )
                }
                task.cancellation.throwIfCancelled()
                // Cancellation and commit are linearized under the same lock as cancelCurrent():
                // whichever wins is final, mirroring the bridge JobStore contract.
                val result = synchronized(lock) {
                    if (task.isCancellationRequested) throw java.util.concurrent.CancellationException("PDF generation cancelled")
                    activeTransaction.commit(stats).also {
                        committed = true
                        committedTask = task
                    }
                }
                outcome = State(false, "已生成 ${result.pages} 页 · ${(result.sizeBytes / 1024.0).roundToInt()} KiB · ${result.durationMs} ms", result.uri, true)
            } catch (error: Throwable) {
                val message = when {
                    task.isCancellationRequested -> "已取消，未完成文件已清理"
                    error is GenerationBusyException -> "另一份 PDF 正在生成，请稍后再试"
                    else -> "生成失败（${dev.pdfblitzkrieg.bridge.ErrorSanitizer.safeFailureCode(error)}），未完成文件已清理"
                }
                val previous = state
                outcome = State(false, message, previous.lastUri, previous.openVisible)
            } finally {
                if (!committed) try { transaction?.abort() } catch (_: Throwable) { }
                val settled: State
                synchronized(lock) {
                    timeoutFuture?.cancel(false)
                    timeoutFuture = null
                    if (activeTask === task) activeTask = null
                    if (committedTask === task) committedTask = null
                    settled = outcome ?: State(false, "生成中断，未完成文件已清理", state.lastUri, state.openVisible)
                    outcome = settled
                    state = settled
                }
            }
            // Active task is already cleared under lock; UI callbacks run outside the lock.
            outcome?.let { emit(it) }
            if (committed) onCommitted()
        }
        return true
    }

    private fun emit(value: State) {
        listeners.forEach { listener -> try { listener(value) } catch (_: Throwable) { } }
    }
}
