package dev.pdfblitzkrieg.benchmark

import android.content.Context
import android.graphics.pdf.PdfDocument
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.Contract
import java.io.File
import java.io.FileOutputStream

/** Benchmark-only system print path. Not referenced by core, bridge, or the companion service. */
class SystemPrintPath(private val context: Context) {
    fun start(contract: Contract, destination: File) {
        val manager = context.getSystemService(PrintManager::class.java)
        val adapter = object : PrintDocumentAdapter() {
            override fun onLayout(oldAttributes: PrintAttributes?, newAttributes: PrintAttributes?, cancellationSignal: CancellationSignal?, callback: LayoutResultCallback?, extras: android.os.Bundle?) {
                if (cancellationSignal?.isCanceled == true) {
                    callback?.onLayoutCancelled()
                    return
                }
                callback?.onLayoutFinished(PrintDocumentInfo.Builder("benchmark.pdf").setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(contract.pages.size).build(), true)
            }

            override fun onWrite(pages: Array<out PageRange>?, destination: ParcelFileDescriptor?, cancellationSignal: CancellationSignal?, callback: WriteResultCallback?) {
                val document = PdfDocument()
                try {
                    contract.pages.forEachIndexed { index, page ->
                        val info = PdfDocument.PageInfo.Builder(595, 842, index + 1).create()
                        val output = document.startPage(info)
                        val paint = android.graphics.Paint().apply { textSize = 10f }
                        var y = 40f
                        page.blocks.filterIsInstance<Block.Text>().forEach { output.canvas.drawText(it.text.take(90), 30f, y, paint); y += 20f }
                        document.finishPage(output)
                    }
                    FileOutputStream(destination?.fileDescriptor).use { document.writeTo(it) }
                    callback?.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                } catch (error: Throwable) {
                    callback?.onWriteFailed(error.message)
                } finally {
                    document.close()
                }
            }
        }
        manager.print("Blitzkrieg benchmark", adapter, PrintAttributes.Builder().build())
    }
}
