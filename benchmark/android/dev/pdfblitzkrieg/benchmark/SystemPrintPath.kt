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
import java.io.FileOutputStream

/** Real system-print entry, isolated to benchmark sources. Completion requires user interaction. */
object SystemPrintPath {
    fun launch(activity: Activity, pages: Int): String {
        require(pages > 0)
        val jobName = "Blitzkrieg-PrintManager-$pages"
        val manager = activity.getSystemService(PrintManager::class.java)
        manager.print(jobName, Adapter(pages), PrintAttributes.Builder()
            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .build())
        return jobName
    }

    private class Adapter(private val pageCount: Int) : PrintDocumentAdapter() {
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
            callback.onLayoutFinished(PrintDocumentInfo.Builder("blitzkrieg-$pageCount.pdf")
                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(pageCount)
                .build(), true)
        }

        override fun onWrite(
            ranges: Array<PageRange>,
            destination: ParcelFileDescriptor,
            cancellationSignal: CancellationSignal,
            callback: WriteResultCallback,
        ) {
            val document = PdfDocument()
            try {
                val requested = ranges.flatMap { range -> range.start..range.end }.distinct().sorted()
                requested.forEach { index ->
                    if (cancellationSignal.isCanceled) {
                        callback.onWriteCancelled()
                        return
                    }
                    val page = document.startPage(PdfDocument.PageInfo.Builder(595, 842, index + 1).create())
                    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = 24f }
                    page.canvas.drawText("PrintManager benchmark ${index + 1} / $pageCount", 48f, 72f, paint)
                    document.finishPage(page)
                }
                FileOutputStream(destination.fileDescriptor).use { document.writeTo(it) }
                callback.onWriteFinished(ranges)
            } catch (error: Throwable) {
                callback.onWriteFailed(error.message?.take(300))
            } finally {
                document.close()
            }
        }
    }
}
