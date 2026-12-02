package dev.pdfblitzkrieg.core

import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import java.io.FilterOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future

private class CountingOutputStream(out: OutputStream) : FilterOutputStream(out) {
    var count = 0L; private set
    private var failure: Throwable? = null

    override fun write(value: Int) {
        try {
            out.write(value)
            count++
        } catch (error: Throwable) {
            remember(error)
            throw error
        }
    }

    override fun write(buffer: ByteArray, offset: Int, length: Int) {
        try {
            out.write(buffer, offset, length)
            count += length
        } catch (error: Throwable) {
            remember(error)
            throw error
        }
    }

    fun throwIfFailed() {
        when (val error = failure) {
            null -> Unit
            is IOException -> throw error
            is RuntimeException -> throw error
            is Error -> throw error
            else -> throw IOException("PDF output failed", error)
        }
    }

    private fun remember(error: Throwable) {
        if (failure == null) failure = error
    }
}

/** The only class and thread in the library allowed to touch PdfDocument. */
internal class PdfWriter(
    private val outputStream: OutputStream,
    private val cancellation: CancellationToken,
    private val progress: (Int, Int) -> Unit,
) {
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "PDF-Blitzkrieg-Writer").apply { isDaemon = true }
    }

    fun start(queue: BoundedPageQueue<PreparedChunk>, sourcePages: Int): Future<GenerationStats> =
        executor.submit(Callable { writeSerially(queue, sourcePages) })

    private fun writeSerially(queue: BoundedPageQueue<PreparedChunk>, sourcePages: Int): GenerationStats {
        val started = System.nanoTime()
        val counting = CountingOutputStream(outputStream)
        var document: PdfDocument? = null
        var pageCount = 0
        var sourceCount = 0
        try {
            // Construction deliberately occurs here, never on the caller/preparer thread.
            document = PdfDocument()
            while (true) {
                cancellation.throwIfCancelled()
                val chunk = queue.take() ?: break
                try {
                    chunk.pages.forEach { prepared ->
                        cancellation.throwIfCancelled()
                        val info = PdfDocument.PageInfo.Builder(Style.PAGE_WIDTH, Style.PAGE_HEIGHT, pageCount + 1).create()
                        val page = document.startPage(info)
                        try {
                            prepared.ops.forEach { it.draw(page.canvas) }
                            val footer = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                                color = Color.rgb(100, 116, 139)
                                textSize = 9f
                                textAlign = Paint.Align.RIGHT
                            }
                            page.canvas.drawText("${pageCount + 1}", (Style.PAGE_WIDTH - Style.MARGIN).toFloat(), (Style.PAGE_HEIGHT - 22).toFloat(), footer)
                        } finally {
                            document.finishPage(page)
                        }
                        pageCount++
                    }
                    sourceCount++
                    try { progress(sourceCount, sourcePages) } catch (_: RuntimeException) { }
                } finally {
                    chunk.close()
                }
            }
            document.writeTo(counting)
            // Android's native SkJavaOutputStream clears Java write exceptions before
            // returning. Re-throw the captured failure instead of publishing a partial PDF.
            counting.throwIfFailed()
            counting.flush()
            return GenerationStats(
                pages = pageCount,
                sizeBytes = counting.count,
                durationMs = (System.nanoTime() - started) / 1_000_000,
                writerThread = Thread.currentThread().name,
            )
        } finally {
            document?.close()
        }
    }

    fun shutdown() { executor.shutdownNow() }
}
