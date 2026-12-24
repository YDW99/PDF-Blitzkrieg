package dev.pdfblitzkrieg.core

import android.content.Context
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSArray
import com.tom_roush.pdfbox.cos.COSBase
import com.tom_roush.pdfbox.cos.COSBoolean
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.cos.COSFloat
import com.tom_roush.pdfbox.cos.COSName
import com.tom_roush.pdfbox.cos.COSNull
import com.tom_roush.pdfbox.cos.COSNumber
import com.tom_roush.pdfbox.cos.COSObject
import com.tom_roush.pdfbox.cos.COSStream
import com.tom_roush.pdfbox.cos.COSString
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.pdmodel.common.PDStream
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionURI
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDBorderStyleDictionary
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.Collections
import java.util.IdentityHashMap
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.roundToInt

/** Active private work paths are protected from the App's explicit cache-cleaning action. */
object PdfWorkRegistry {
    private val active = ConcurrentHashMap.newKeySet<String>()

    internal fun register(file: File) {
        active += file.canonicalPath
    }

    internal fun unregister(file: File) {
        active -= file.canonicalPath
    }

    /** True for an active file or one of its parent directories. */
    fun protects(path: String): Boolean = active.any { candidate ->
        candidate == path || candidate.startsWith("$path${File.separator}")
    }
}

internal data class WrittenPage(
    val links: List<PreparedLink>,
    val destinations: List<PreparedDestination>,
)

internal data class LinkWriteResult(val annotations: Int, val destinations: Int)

/**
 * Adds semantic PDF annotations through a real PDF parser/writer. A full temporary-file rewrite
 * avoids PdfBox-Android's lossy incremental annotation path; native streams and resource graphs are
 * independently reloaded and compared before the linked file can become visible output.
 */
internal object PdfLinkPostProcessor {
    fun process(
        nativePdf: File,
        linkedPdf: File,
        pages: List<WrittenPage>,
        context: Context,
        workDirectory: File,
        cancellation: CancellationToken,
        geometry: PageGeometry = PageGeometry.DEFAULT,
    ): LinkWriteResult {
        cancellation.throwIfCancelled()
        PDFBoxResourceLoader.init(context.applicationContext)
        val destinations = HashMap<String, Pair<Int, Float>>()
        pages.forEachIndexed { pageIndex, page ->
            page.destinations.forEach { destination ->
                if (destinations.put(destination.id, pageIndex to destination.top) != null) {
                    throw ContractException("Duplicate structured destination id")
                }
            }
        }
        val expectedAnnotations = pages.sumOf { page -> page.links.sumOf { it.fragments.size } }
        val memory = MemoryUsageSetting.setupMixed(8L * 1024 * 1024).setTempDir(workDirectory)
        PDDocument.load(nativePdf, memory).use { document ->
            if (document.numberOfPages != pages.size) throw IOException("PDF page count changed before link writing")
            pages.forEachIndexed { pageIndex, written ->
                cancellation.throwIfCancelled()
                val page = document.getPage(pageIndex)
                val annotations = page.annotations.toMutableList()
                written.links.forEach { link ->
                    link.fragments.forEach { fragment ->
                        val annotation = PDAnnotationLink()
                        annotation.page = page
                        annotation.rectangle = PDRectangle(
                            fragment.left,
                            geometry.pageHeight - fragment.bottom,
                            fragment.width(),
                            fragment.height(),
                        )
                        annotation.borderStyle = PDBorderStyleDictionary().apply { width = 0f }
                        // /BS alone leaves the legacy /Border default at [0 0 1] in older readers.
                        annotation.cosObject.setItem(COSName.BORDER, COSArray().apply {
                            repeat(3) { add(COSFloat(0f)) }
                        })
                        annotation.isPrinted = true
                        if (link.description.isNotBlank()) annotation.contents = link.description
                        when (val action = link.action) {
                            is LayoutAction.Uri -> annotation.action = PDActionURI().apply { uri = action.uri }
                            is LayoutAction.GoTo -> {
                                val (targetPage, targetTop) = destinations[action.destinationId]
                                    ?: throw ContractException("Missing structured link destination")
                                annotation.destination = PDPageFitWidthDestination().apply {
                                    setPage(document.getPage(targetPage))
                                    top = (geometry.pageHeight - targetTop).roundToInt().coerceIn(0, geometry.pageHeight)
                                }
                            }
                        }
                        // Deliberately no constructAppearances(): Link is an invisible semantic hit area.
                        annotations += annotation
                    }
                }
                page.annotations = annotations
            }
            cancellation.throwIfCancelled()
            document.save(linkedPdf)
        }
        cancellation.throwIfCancelled()
        verify(nativePdf, linkedPdf, pages, destinations, memory, cancellation, geometry)
        return LinkWriteResult(expectedAnnotations, destinations.size)
    }

    private fun verify(
        nativePdf: File,
        linkedPdf: File,
        pages: List<WrittenPage>,
        destinations: Map<String, Pair<Int, Float>>,
        memory: MemoryUsageSetting,
        cancellation: CancellationToken,
        geometry: PageGeometry,
    ) {
        val expectedByPage = pages.map { page ->
            page.links.flatMap { link -> link.fragments.map { fragment -> link to fragment } }
        }
        val expectedAnnotations = expectedByPage.sumOf { it.size }
        verifyNativeContent(nativePdf, linkedPdf, pages.size, memory, cancellation)
        PDDocument.load(linkedPdf, memory).use { document ->
            if (document.numberOfPages != pages.size) throw IOException("Linked PDF page count mismatch")
            var count = 0
            document.pages.forEachIndexed { pageIndex, page ->
                cancellation.throwIfCancelled()
                val actual = page.annotations.filterIsInstance<PDAnnotationLink>()
                val expected = expectedByPage[pageIndex]
                if (actual.size != expected.size) {
                    throw IOException("Link annotation count mismatch on page ${pageIndex + 1}")
                }
                expected.forEachIndexed { annotationIndex, expectedLink ->
                    cancellation.throwIfCancelled()
                    val (link, fragment) = expectedLink
                    val annotation = actual[annotationIndex]
                    val legacyBorder = annotation.cosObject.getDictionaryObject(COSName.BORDER) as? COSArray
                    val hasZeroLegacyBorder = legacyBorder != null && legacyBorder.size() == 3 &&
                        (0 until 3).all { index ->
                            (legacyBorder.getObject(index) as? COSNumber)?.floatValue() == 0f
                        }
                    val rectangle = annotation.rectangle
                    if (rectangle == null || !close(rectangle.lowerLeftX, fragment.left) ||
                        !close(rectangle.lowerLeftY, geometry.pageHeight - fragment.bottom) ||
                        !close(rectangle.width, fragment.width()) ||
                        !close(rectangle.height, fragment.height()) ||
                        annotation.normalAppearanceStream != null || annotation.borderStyle == null ||
                        annotation.borderStyle.width != 0f || !hasZeroLegacyBorder ||
                        annotation.contents.orEmpty() != link.description.takeUnless { it.isBlank() }.orEmpty()
                    ) {
                        throw IOException("Invalid Link annotation geometry or appearance on page ${pageIndex + 1}")
                    }
                    when (val action = link.action) {
                        is LayoutAction.Uri -> {
                            if (annotation.destination != null ||
                                (annotation.action as? PDActionURI)?.uri != action.uri
                            ) {
                                throw IOException("URI action changed during link writing on page ${pageIndex + 1}")
                            }
                        }
                        is LayoutAction.GoTo -> {
                            val (targetPage, targetTop) = destinations[action.destinationId]
                                ?: throw ContractException("Missing structured link destination")
                            val destination = annotation.destination as? PDPageFitWidthDestination
                                ?: throw IOException("GoTo destination changed during link writing")
                            val expectedTop = (geometry.pageHeight - targetTop).roundToInt()
                                .coerceIn(0, geometry.pageHeight)
                            if (annotation.action != null || destination.page == null ||
                                destination.page.cosObject != document.getPage(targetPage).cosObject ||
                                destination.top != expectedTop
                            ) {
                                throw IOException("GoTo destination mismatch on page ${pageIndex + 1}")
                            }
                        }
                    }
                    count++
                }
            }
            if (count != expectedAnnotations) {
                throw IOException("Link annotation count mismatch: expected $expectedAnnotations, actual $count")
            }
        }
    }

    private fun close(actual: Float, expected: Float): Boolean = abs(actual - expected) <= 0.001f

    private fun verifyNativeContent(
        nativePdf: File,
        linkedPdf: File,
        expectedPages: Int,
        memory: MemoryUsageSetting,
        cancellation: CancellationToken,
    ) {
        PDDocument.load(nativePdf, memory).use { native ->
            PDDocument.load(linkedPdf, memory).use { linked ->
                if (native.numberOfPages != expectedPages || linked.numberOfPages != expectedPages) {
                    throw IOException("Native PDF page count changed during link writing")
                }
                repeat(expectedPages) { index ->
                    cancellation.throwIfCancelled()
                    val source = native.getPage(index)
                    val output = linked.getPage(index)
                    if (!sameRectangle(source.mediaBox, output.mediaBox) ||
                        !sameRectangle(source.cropBox, output.cropBox) ||
                        !sameRectangle(source.artBox, output.artBox) ||
                        !sameRectangle(source.bleedBox, output.bleedBox) ||
                        !sameRectangle(source.trimBox, output.trimBox) ||
                        source.rotation != output.rotation) {
                        throw IOException("Page geometry changed during link writing at page ${index + 1}")
                    }
                    val sourceBytes = source.contents?.use { it.readBytes() } ?: ByteArray(0)
                    val outputBytes = output.contents?.use { it.readBytes() } ?: ByteArray(0)
                    if (!sourceBytes.contentEquals(outputBytes)) {
                        throw IOException("Page content stream changed during link writing at page ${index + 1}")
                    }
                    assertCosEquivalent(
                        source.resources?.cosObject,
                        output.resources?.cosObject,
                        "page ${index + 1} resources",
                        IdentityHashMap(),
                    )
                }
            }
        }
    }

    private fun sameRectangle(expected: PDRectangle, actual: PDRectangle): Boolean =
        expected.lowerLeftX == actual.lowerLeftX && expected.lowerLeftY == actual.lowerLeftY &&
            expected.upperRightX == actual.upperRightX && expected.upperRightY == actual.upperRightY

    private fun assertCosEquivalent(
        expected: COSBase?,
        actual: COSBase?,
        path: String,
        visited: IdentityHashMap<COSBase, MutableSet<COSBase>>,
    ) {
        if (expected == null || actual == null) {
            if (expected !== actual) throw IOException("Missing COS object at $path")
            return
        }
        if (expected is COSObject || actual is COSObject) {
            if (expected !is COSObject || actual !is COSObject) {
                throw IOException("COS indirection changed at $path")
            }
            assertCosEquivalent(expected.getObject(), actual.getObject(), path, visited)
            return
        }
        val counterparts = visited.getOrPut(expected) {
            Collections.newSetFromMap(IdentityHashMap<COSBase, Boolean>())
        }
        if (!counterparts.add(actual)) return
        if (expected.javaClass != actual.javaClass) {
            throw IOException("COS object type changed at $path")
        }
        when (expected) {
            is COSStream -> {
                actual as COSStream
                assertCosDictionaryEquivalent(expected, actual, path, visited, stream = true)
                val expectedBytes = PDStream(expected).createInputStream().use { it.readBytes() }
                val actualBytes = PDStream(actual).createInputStream().use { it.readBytes() }
                if (!expectedBytes.contentEquals(actualBytes)) {
                    throw IOException("Decoded stream changed at $path")
                }
            }
            is COSDictionary -> assertCosDictionaryEquivalent(
                expected, actual as COSDictionary, path, visited, stream = false,
            )
            is COSArray -> {
                actual as COSArray
                if (expected.size() != actual.size()) throw IOException("COS array size changed at $path")
                repeat(expected.size()) { index ->
                    assertCosEquivalent(expected.get(index), actual.get(index), "$path[$index]", visited)
                }
            }
            is COSString -> if (!expected.bytes.contentEquals((actual as COSString).bytes)) {
                throw IOException("COS string changed at $path")
            }
            is COSName -> if (expected.name != (actual as COSName).name) {
                throw IOException("COS name changed at $path")
            }
            is COSNumber -> if (expected.toString() != actual.toString()) {
                throw IOException("COS number changed at $path")
            }
            is COSBoolean -> if (expected.value != (actual as COSBoolean).value) {
                throw IOException("COS boolean changed at $path")
            }
            is COSNull -> Unit
            else -> if (expected.toString() != actual.toString()) {
                throw IOException("COS value changed at $path")
            }
        }
    }

    private fun assertCosDictionaryEquivalent(
        expected: COSDictionary,
        actual: COSDictionary,
        path: String,
        visited: IdentityHashMap<COSBase, MutableSet<COSBase>>,
        stream: Boolean,
    ) {
        val expectedKeys = expected.keySet().filterTo(HashSet()) { !stream || it != COSName.LENGTH }
        val actualKeys = actual.keySet().filterTo(HashSet()) { !stream || it != COSName.LENGTH }
        if (expectedKeys != actualKeys) throw IOException("COS dictionary keys changed at $path")
        expectedKeys.forEach { key ->
            assertCosEquivalent(
                expected.getDictionaryObject(key),
                actual.getDictionaryObject(key),
                "$path/${key.name}",
                visited,
            )
        }
    }
}

internal fun copyWithCancellation(input: InputStream, output: OutputStream, cancellation: CancellationToken): Long {
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
        cancellation.throwIfCancelled()
        val count = input.read(buffer)
        if (count < 0) return total
        output.write(buffer, 0, count)
        total += count
    }
}
