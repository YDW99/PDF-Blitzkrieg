// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.benchmark

import android.app.Activity
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import java.io.OutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Manual system-print entry, isolated to benchmark sources. Completion of PrintManager spooler output
 * requires user interaction and is NOT equivalent to Edge "Save as PDF". The adapter itself can also be
 * exercised directly for an explicitly labelled syntheticPrintAdapter measurement.
 */
object SystemPrintPath {
    fun launch(activity: Activity, pages: Int): String {
        val jobName = "Blitzkrieg-PrintManager-$pages"
        launchJob(activity, pages, jobName)
        return jobName
    }

    fun launchJob(activity: Activity, pages: Int, jobName: String = "Blitzkrieg-PrintManager-$pages") =
        activity.getSystemService(PrintManager::class.java).let { manager ->
            require(pages > 0)
            manager.print(jobName, createAdapter(pages), PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                .build())
        }

    internal fun createAdapter(pageCount: Int): PrintDocumentAdapter = Adapter(pageCount)

    internal fun pageGeometry(attributes: PrintAttributes): Pair<Int, Int> {
        val media = attributes.mediaSize ?: PrintAttributes.MediaSize.ISO_A4
        return milsToPoints(media.widthMils) to milsToPoints(media.heightMils)
    }

    internal fun buildPrintDocumentInfo(fileName: String, pageCount: Int): PrintDocumentInfo =
        PrintDocumentInfo.Builder(fileName)
            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
            .setPageCount(pageCount)
            .build()

    internal fun defaultPageSize(): Pair<Int, Int> {
        val media = PrintAttributes.MediaSize.ISO_A4
        return milsToPoints(media.widthMils) to milsToPoints(media.heightMils)
    }

    private fun milsToPoints(mils: Int) = (mils * 72.0 / 1000.0).toInt()

    private class Adapter(private val pageCount: Int) : PrintDocumentAdapter() {
        @Volatile private var lastWidthPt: Int = 0
        @Volatile private var lastHeightPt: Int = 0
        @Volatile private var lastMarginsKey: String = ""
        @Volatile private var pageWidthPt: Int = defaultPageSize().first
        @Volatile private var pageHeightPt: Int = defaultPageSize().second

        private fun pageSize(attributes: PrintAttributes): Pair<Int, Int> = pageGeometry(attributes)

        private fun marginsKey(attributes: PrintAttributes): String {
            val margins = attributes.minMargins ?: PrintAttributes.Margins.NO_MARGINS
            return listOf(margins.leftMils, margins.topMils, margins.rightMils, margins.bottomMils).joinToString(",")
        }

        override fun onLayout(
            oldAttributes: PrintAttributes?,
            newAttributes: PrintAttributes,
            cancellationSignal: CancellationSignal,
            callback: LayoutResultCallback,
            extras: Bundle?,
        ) {
            if (cancellationSignal.isCanceled) {
                callback.onLayoutCancelled()
                return
            }
            val (width, height) = pageSize(newAttributes)
            pageWidthPt = width
            pageHeightPt = height
            val marginsKey = marginsKey(newAttributes)
            // Only report changed when layout-relevant properties differ from our previous layout.
            val changed = lastWidthPt == 0 || (oldAttributes != null &&
                (oldAttributes != newAttributes || width != lastWidthPt || height != lastHeightPt || marginsKey != lastMarginsKey))
            lastWidthPt = width
            lastHeightPt = height
            lastMarginsKey = marginsKey
            callback.onLayoutFinished(buildPrintDocumentInfo("blitzkrieg-$pageCount.pdf", pageCount), changed)
        }

        override fun onWrite(
            ranges: Array<PageRange>,
            destination: ParcelFileDescriptor,
            cancellationSignal: CancellationSignal,
            callback: WriteResultCallback,
        ) {
            val terminalCallback = AtomicBoolean(false)
            var outputStream: ParcelFileDescriptor.AutoCloseOutputStream? = null
            val finishOnce: (() -> Unit) -> Unit = { action ->
                if (terminalCallback.compareAndSet(false, true)) {
                    cancellationSignal.setOnCancelListener(null)
                    action()
                }
            }
            val onCancel = {
                finishOnce {
                    if (outputStream == null) runCatching { destination.close() }
                    runCatching { callback.onWriteCancelled() }
                }
            }
            cancellationSignal.setOnCancelListener { onCancel() }
            if (cancellationSignal.isCanceled) {
                onCancel()
                return
            }

            Thread({
                try {
                    val stream = ParcelFileDescriptor.AutoCloseOutputStream(destination)
                    outputStream = stream
                    stream.use { out ->
                        if (cancellationSignal.isCanceled) return@use
                        writePages(pageCount, pageWidthPt, pageHeightPt, ranges, out, cancellationSignal)
                    }
                    if (cancellationSignal.isCanceled) {
                        onCancel()
                    } else {
                        finishOnce { runCatching { callback.onWriteFinished(ranges) } }
                    }
                } catch (error: Throwable) {
                    if (cancellationSignal.isCanceled) onCancel()
                    else finishOnce { runCatching { callback.onWriteFailed(error.message?.take(300)) } }
                }
            }, "PrintAdapter-Write").apply { isDaemon = true }.start()
        }
    }

    internal fun writePages(
        pageCount: Int,
        widthPt: Int,
        heightPt: Int,
        ranges: Array<PageRange>,
        output: OutputStream,
        cancellationSignal: CancellationSignal? = null,
    ) {
        val document = PdfDocument()
        try {
            val requested = ranges.flatMap { range -> range.start..range.end }.distinct().sorted()
            val indices = requested.ifEmpty { (0 until pageCount).toList() }.filter { it in 0 until pageCount }
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = 11f }
            val headingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = 18f }
            val lineStep = 16f
            val margin = 24f
            indices.forEachIndexed { order, index ->
                if (cancellationSignal?.isCanceled == true) throw InterruptedException("Print write cancelled")
                val page = document.startPage(PdfDocument.PageInfo.Builder(widthPt, heightPt, order + 1).create())
                val lines = mutableListOf(BenchmarkWorkload.heading(index + 1))
                val words = BenchmarkWorkload.PARAGRAPH.split(" ")
                val line = StringBuilder()
                for (word in words) {
                    if (line.length + word.length + 1 > 92) { lines.add(line.toString()); line.setLength(0) }
                    if (line.isNotEmpty()) line.append(' ')
                    line.append(word)
                }
                if (line.isNotEmpty()) lines.add(line.toString())
                BenchmarkWorkload.tableRows(index + 1).forEach { lines.add(it.joinToString("  |  ")) }
                lines.forEachIndexed { lineIndex, text ->
                    val y = margin + (lineIndex * lineStep) + headingPaint.textSize
                    if (y < heightPt - margin) {
                        page.canvas.drawText(text, margin, y, if (lineIndex == 0) headingPaint else paint)
                    }
                }
                document.finishPage(page)
            }
            document.writeTo(output)
        } finally {
            document.close()
        }
    }
}
