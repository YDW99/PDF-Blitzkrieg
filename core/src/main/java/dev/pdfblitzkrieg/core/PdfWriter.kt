// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.content.Context
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import java.io.File
import java.io.FilterOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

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

/** Resolves a best-effort application context for PDFBox post-processing when caller omits linkContext. */
internal fun resolvePostProcessContext(linkContext: Context?): Context? {
    if (linkContext != null) return linkContext.applicationContext ?: linkContext
    for (entry in listOf(
        "android.app.ActivityThread" to "currentApplication",
        "android.app.AppGlobals" to "getInitialApplication",
    )) {
        val resolved = try {
            val method = Class.forName(entry.first).getMethod(entry.second)
            method.invoke(null) as? Context
        } catch (_: Throwable) { null }
        if (resolved != null) return resolved.applicationContext ?: resolved
    }
    return null
}

/** Creates a fresh private per-job work directory inside caller/app base, or a private temp base if none. */
internal fun createPostProcessWorkDirectory(baseDirectory: File?): File {
    if (baseDirectory == null) {
        return PathSafety.normalizePrivateDirectory(
            java.nio.file.Files.createTempDirectory("pdf-blitzkrieg-work-").toFile(),
        )
    }
    val base = PathSafety.normalizePrivateDirectory(baseDirectory)
    val created = java.nio.file.Files.createTempDirectory(base.toPath(), "pdf-blitzkrieg-work-").toFile()
    return PathSafety.normalizePrivateDirectory(created).also {
        if (it.parentFile?.canonicalFile != base) throw IOException("PDF work directory escaped private base")
    }
}

internal fun cleanupPostProcessWorkDirectory(workDirectory: File?) {
    if (workDirectory == null) return
    try {
        val canonical = workDirectory.canonicalFile
        if (!canonical.isDirectory || !canonical.name.startsWith("pdf-blitzkrieg-work-")) return
        canonical.listFiles()?.forEach { child ->
            try {
                if (!java.nio.file.Files.isSymbolicLink(child.toPath())) java.nio.file.Files.delete(child.toPath())
            } catch (_: Throwable) { }
        }
        java.nio.file.Files.delete(canonical.toPath())
    } catch (_: Throwable) { }
}

/** The only class and thread in the library allowed to touch PdfDocument. */
internal class PdfWriter(
    private val outputStream: OutputStream,
    private val cancellation: CancellationToken,
    private val progress: (Int, Int) -> Unit,
    private val needsPostProcess: Boolean,
    private val linkContext: Context?,
    private val temporaryDirectory: File?,
    private val geometry: PageGeometry,
    private val selection: PageSelection,
    private val onChunkReleased: (Long) -> Unit = {},
) {
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "PDF-Blitzkrieg-Writer").apply { isDaemon = true }
    }
    private val exited = CountDownLatch(1)

    fun start(queue: BoundedPageQueue<PreparedChunk>, sourcePages: Int): Future<GenerationStats> =
        executor.submit(Callable {
            try {
                writeSerially(queue, sourcePages)
            } finally {
                // Counted down only after document close, stream close and temp cleanup complete.
                exited.countDown()
            }
        })

    fun awaitExit(timeoutMs: Long): Boolean = exited.await(timeoutMs, TimeUnit.MILLISECONDS)

    private fun writeSerially(queue: BoundedPageQueue<PreparedChunk>, sourcePages: Int): GenerationStats {
        val started = System.nanoTime()
        var document: PdfDocument? = null
        var pageCount = 0
        var encounteredPages = 0
        var sourceCount = 0
        var nativePdf: File? = null
        var workDirectory: File? = null
        var counting: CountingOutputStream? = null
        val writtenPages = mutableListOf<WrittenPage>()
        val postProcessContext = resolvePostProcessContext(linkContext)
        try {
            if (needsPostProcess) {
                val dir = createPostProcessWorkDirectory(temporaryDirectory ?: postProcessContext?.cacheDir)
                workDirectory = dir
                nativePdf = File.createTempFile(".native-", ".pdf", dir).also { PdfWorkRegistry.register(it) }
            }
            val fileOutput = nativePdf?.outputStream()?.buffered()
            counting = CountingOutputStream(fileOutput ?: outputStream)
            // Construction deliberately occurs here, never on the caller/preparer thread.
            document = PdfDocument()
            while (true) {
                cancellation.throwIfCancelled()
                val chunk = queue.take() ?: break
                val chunkBytes = chunk.estimatedBytes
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
                                // Pin the page-number font instead of leaving Paint's default null
                                // typeface (which MIUI/HyperOS replaces with MiSans in the export).
                                typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.NORMAL)
                            }
                            page.canvas.drawText(
                                "$encounteredPages", geometry.footerX, geometry.footerBaselineY, footer,
                            )
                        } finally {
                            document!!.finishPage(page)
                        }
                        writtenPages += WrittenPage(
                            prepared.links, prepared.destinations, prepared.outlines, prepared.formFields,
                        )
                        pageCount++
                    }
                    sourceCount++
                    try { progress(sourceCount, sourcePages) } catch (_: RuntimeException) { }
                } finally {
                    try { chunk.close() } finally { onChunkReleased(chunkBytes) }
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
            if (nativePdf != null) {
                counting.close()
            }
            document.close()
            document = null
            cancellation.throwIfCancelled()

            var finalBytes: Long
            var linkAnnotations = 0
            var internalDestinations = 0
            var outlineCount = 0
            var formFieldCount = 0
            if (needsPostProcess) {
                val workDir = workDirectory ?: throw IOException("PDF post-processing work directory is unavailable")
                val stage = executePostProcessStage(
                    nativePdf!!, outputStream, selectedWrittenPages, linkContext, workDir, cancellation, geometry,
                )
                finalBytes = stage.finalBytes
                linkAnnotations = stage.linkAnnotations
                internalDestinations = stage.internalDestinations
                outlineCount = stage.outlines
                formFieldCount = stage.formFields
            } else {
                counting.flush()
                finalBytes = counting.count
            }
            return GenerationStats(
                pages = pageCount,
                sizeBytes = finalBytes,
                durationMs = (System.nanoTime() - started) / 1_000_000,
                writerThread = Thread.currentThread().name,
                linkAnnotations = linkAnnotations,
                internalDestinations = internalDestinations,
                outlines = outlineCount,
                formFields = formFieldCount,
            )
        } finally {
            // Close intermediate file stream on all paths; never close caller's outputStream.
            if (nativePdf != null) {
                try { counting?.close() } catch (_: Throwable) { }
            }
            try { document?.close() } finally {
                listOfNotNull(nativePdf).forEach { file ->
                    try { file.delete() } finally { PdfWorkRegistry.unregister(file) }
                }
                // Native and post-process files are closed by now; remove the per-job directory too.
                cleanupPostProcessWorkDirectory(workDirectory)
            }
        }
    }

    fun shutdown() { executor.shutdownNow() }
}

internal data class PostProcessStageResult(
    val finalBytes: Long,
    val linkAnnotations: Int,
    val internalDestinations: Int,
    val outlines: Int,
    val formFields: Int,
)

/**
 * Single PdfWriter post-processing dispatch (links then outlines/forms) shared by production and unit tests.
 * Passing linkContext = null exercises resolvePostProcessContext(null), never caller-supplied context.
 */
internal fun executePostProcessStage(
    nativePdf: File,
    outputStream: OutputStream,
    selectedWrittenPages: List<WrittenPage>,
    linkContext: Context?,
    workDir: File,
    cancellation: CancellationToken,
    geometry: PageGeometry,
): PostProcessStageResult {
    val appContext = resolvePostProcessContext(linkContext)
    val hasSelectedLinks = selectedWrittenPages.any { it.links.isNotEmpty() }
    var linkedPdf: File? = null
    var semanticPdf: File? = null
    var linkAnnotations = 0
    var internalDestinations = 0
    var outlineCount = 0
    var formFieldCount = 0
    var currentInput: File = nativePdf
    try {
        if (hasSelectedLinks) {
            val linkedOut = File.createTempFile(".linked-", ".pdf", workDir)
                .also { PdfWorkRegistry.register(it); PathSafety.assertWithinDirectory(workDir, it) }
            linkedPdf = linkedOut
            val result = PdfLinkPostProcessor.process(
                currentInput, linkedOut, selectedWrittenPages, appContext, workDir, cancellation,
                geometry,
            )
            linkAnnotations = result.annotations
            internalDestinations = result.destinations
            currentInput = linkedOut
        }
        if (selectedWrittenPages.any { it.outlines.isNotEmpty() || it.formFields.isNotEmpty() }) {
            val semanticOut = File.createTempFile(".semantic-", ".pdf", workDir)
                .also { PdfWorkRegistry.register(it); PathSafety.assertWithinDirectory(workDir, it) }
            semanticPdf = semanticOut
            val sem = PdfSemanticPostProcessor.process(
                currentInput, semanticOut, selectedWrittenPages, appContext, workDir, cancellation,
                geometry,
            )
            outlineCount = sem.outlines
            formFieldCount = sem.formFields
            currentInput = semanticOut
        }
        val finalOutput = CountingOutputStream(outputStream)
        currentInput.inputStream().buffered().use { input ->
            copyWithCancellation(input, finalOutput, cancellation)
        }
        finalOutput.flush()
        finalOutput.throwIfFailed()
        return PostProcessStageResult(
            finalBytes = finalOutput.count,
            linkAnnotations = linkAnnotations,
            internalDestinations = internalDestinations,
            outlines = outlineCount,
            formFields = formFieldCount,
        )
    } finally {
        listOfNotNull(linkedPdf, semanticPdf).forEach { file ->
            try { file.delete() } finally { PdfWorkRegistry.unregister(file) }
        }
    }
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
