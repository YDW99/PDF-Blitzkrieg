package dev.pdfblitzkrieg.core

import android.content.Context
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import java.io.File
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
    private val writeLinks: Boolean,
    private val linkContext: Context?,
    private val temporaryDirectory: File?,
    private val geometry: PageGeometry,
    private val selection: PageSelection,
) {
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "PDF-Blitzkrieg-Writer").apply { isDaemon = true }
    }

    fun start(queue: BoundedPageQueue<PreparedChunk>, sourcePages: Int): Future<GenerationStats> =
        executor.submit(Callable { writeSerially(queue, sourcePages) })

    private fun writeSerially(queue: BoundedPageQueue<PreparedChunk>, sourcePages: Int): GenerationStats {
        val started = System.nanoTime()
        var document: PdfDocument? = null
        var pageCount = 0
        var encounteredPages = 0
        var sourceCount = 0
        var nativePdf: File? = null
        var linkedPdf: File? = null
        var workDirectory: File? = null
        val writtenPages = mutableListOf<WrittenPage>()
        try {
            if (writeLinks && (linkContext == null || temporaryDirectory == null)) {
                throw ContractException("Link output requires application context and a private temporary directory")
            }
            workDirectory = temporaryDirectory?.let { File(it, "pdf-blitzkrieg-work") }
            if (writeLinks) {
                if (workDirectory!!.exists() && !workDirectory!!.isDirectory) throw IOException("PDF work path is not a directory")
                if (!workDirectory!!.exists() && !workDirectory!!.mkdirs()) throw IOException("Cannot create PDF work directory")
                nativePdf = File.createTempFile(".native-", ".pdf", workDirectory).also { PdfWorkRegistry.register(it) }
                linkedPdf = File.createTempFile(".linked-", ".pdf", workDirectory).also { PdfWorkRegistry.register(it) }
            }
            val counting = CountingOutputStream(nativePdf?.outputStream()?.buffered() ?: outputStream)
            // Construction deliberately occurs here, never on the caller/preparer thread.
            document = PdfDocument()
            while (true) {
                cancellation.throwIfCancelled()
                val chunk = queue.take() ?: break
                try {
                    chunk.pages.forEach { prepared ->
                        cancellation.throwIfCancelled()
                        encounteredPages++
                        if (!selection.contains(encounteredPages)) return@forEach
                        val info = PdfDocument.PageInfo.Builder(
                            geometry.pageWidth, geometry.pageHeight, pageCount + 1,
                        ).create()
                        val page = document!!.startPage(info)
                        try {
                            prepared.ops.forEach { it.draw(page.canvas) }
                            val footer = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                                color = Color.rgb(100, 116, 139)
                                textSize = 9f
                                textAlign = Paint.Align.RIGHT
                            }
                            page.canvas.drawText(
                                "$encounteredPages", geometry.footerX, geometry.footerBaselineY, footer,
                            )
                        } finally {
                            document!!.finishPage(page)
                        }
                        writtenPages += WrittenPage(prepared.links, prepared.destinations)
                        pageCount++
                    }
                    sourceCount++
                    try { progress(sourceCount, sourcePages) } catch (_: RuntimeException) { }
                } finally {
                    chunk.close()
                }
            }
            if (!selection.selectsAll && pageCount == 0) {
                throw ContractException("Page range selected no output pages")
            }
            val selectedWrittenPages = retainAvailableDestinations(writtenPages)
            document.writeTo(counting)
            // Android's native SkJavaOutputStream clears Java write exceptions before
            // returning. Re-throw the captured failure instead of publishing a partial PDF.
            counting.throwIfFailed()
            counting.flush()
            if (nativePdf != null) counting.close()
            document.close()
            document = null
            cancellation.throwIfCancelled()

            var finalBytes = counting.count
            var linkAnnotations = 0
            var internalDestinations = 0
            if (writeLinks) {
                val result = PdfLinkPostProcessor.process(
                    nativePdf!!, linkedPdf!!, selectedWrittenPages, linkContext!!, workDirectory!!, cancellation,
                    geometry,
                )
                linkAnnotations = result.annotations
                internalDestinations = result.destinations
                val finalOutput = CountingOutputStream(outputStream)
                linkedPdf!!.inputStream().buffered().use { input ->
                    copyWithCancellation(input, finalOutput, cancellation)
                }
                finalOutput.throwIfFailed()
                finalOutput.flush()
                finalBytes = finalOutput.count
            }
            return GenerationStats(
                pages = pageCount,
                sizeBytes = finalBytes,
                durationMs = (System.nanoTime() - started) / 1_000_000,
                writerThread = Thread.currentThread().name,
                linkAnnotations = linkAnnotations,
                internalDestinations = internalDestinations,
            )
        } finally {
            try { document?.close() } finally {
                listOfNotNull(nativePdf, linkedPdf).forEach { file ->
                    try { file.delete() } finally { PdfWorkRegistry.unregister(file) }
                }
                // Native and linked files are closed by now; remove the empty per-job directory too.
                workDirectory?.delete()
            }
        }
    }

    fun shutdown() { executor.shutdownNow() }
}

/** Drop only internal links whose targets are outside the selected physical output pages. */
internal fun retainAvailableDestinations(pages: List<WrittenPage>): List<WrittenPage> {
    val available = pages.flatMapTo(HashSet()) { page -> page.destinations.map { it.id } }
    return pages.map { page ->
        page.copy(links = page.links.filter { link ->
            when (val action = link.action) {
                is LayoutAction.Uri -> true
                is LayoutAction.GoTo -> action.destinationId in available
            }
        })
    }
}
