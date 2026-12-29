// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.content.Context
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSArray
import com.tom_roush.pdfbox.cos.COSBase
import com.tom_roush.pdfbox.cos.COSBoolean
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.cos.COSFloat
import com.tom_roush.pdfbox.cos.COSInteger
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
    val outlines: List<PreparedOutline> = emptyList(),
    val formFields: List<PreparedFormField> = emptyList(),
)

internal data class LinkWriteResult(val annotations: Int, val destinations: Int)

/**
 * Final native safety gate for link fragments (page coordinates in pt). Slices and CSS
 * layouts can leave sub-clickable slivers or identical duplicate rectangles; never emit
 * unclickable noise annotations, and count only what is actually written.
 */
internal fun sanitizeLinkPages(pages: List<WrittenPage>): List<WrittenPage> = pages.map { page ->
    val keptLinks = mutableListOf<PreparedLink>()
    for (link in page.links) {
        val fragments = link.fragments
            .filter { it.width() >= 2f && it.height() >= 3f }
            .distinctBy { "${it.left},${it.top},${it.right},${it.bottom}" }
        if (fragments.isNotEmpty()) keptLinks += link.copy(fragments = fragments)
    }
    val deduped = keptLinks.distinctBy { link ->
        "${link.action}|" + link.fragments.joinToString(";") { "${it.left},${it.top},${it.right},${it.bottom}" }
    }
    page.copy(links = deduped)
}

/**
 * Adds semantic PDF annotations through a real PDF parser/writer. A full temporary-file rewrite
 * avoids PdfBox-Android's lossy incremental annotation path; native streams and resource graphs are
 * independently reloaded and compared before the linked file can become visible output.
 */
internal object PdfLinkPostProcessor {
    fun process(
        nativePdf: File,
        linkedPdf: File,
        inputPages: List<WrittenPage>,
        context: Context?,
        workDirectory: File,
        cancellation: CancellationToken,
        geometry: PageGeometry = PageGeometry.DEFAULT,
    ): LinkWriteResult {
        val pages = sanitizeLinkPages(inputPages)
        cancellation.throwIfCancelled()
        if (context != null) PDFBoxResourceLoader.init(context.applicationContext ?: context)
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
        val referencedDestinations = HashSet<String>()
        pages.forEach { page ->
            page.links.forEach { link ->
                if (link.action is LayoutAction.GoTo) referencedDestinations += link.action.destinationId
            }
        }
        val effectiveDestinations = referencedDestinations.count { destinations.containsKey(it) }
        return LinkWriteResult(expectedAnnotations, effectiveDestinations)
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
                    val appearanceEntry = dereference(
                        annotation.cosObject.getItem(COSName.getPDFName("AP")), "annotation /AP",
                    )
                    if (rectangle == null || !close(rectangle.lowerLeftX, fragment.left) ||
                        !close(rectangle.lowerLeftY, geometry.pageHeight - fragment.bottom) ||
                        !close(rectangle.width, fragment.width()) ||
                        !close(rectangle.height, fragment.height()) ||
                        annotation.normalAppearanceStream != null || appearanceEntry != null || annotation.borderStyle == null ||
                        annotation.borderStyle.width != 0f || !hasZeroLegacyBorder || !annotation.isPrinted ||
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

    private fun close(actual: Float, expected: Float): Boolean =
        actual.isFinite() && expected.isFinite() && abs(actual - expected) <= 0.001f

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
                    val userUnitKey = COSName.getPDFName("UserUnit")
                    assertCosEquivalent(
                        defaultUserUnit(source.cosObject.getItem(userUnitKey)),
                        defaultUserUnit(output.cosObject.getItem(userUnitKey)),
                        "page ${index + 1} /UserUnit",
                        IdentityHashMap(),
                        cancellation,
                    )
                    assertCosEquivalent(
                        source.cosObject.getItem(COSName.getPDFName("Group")),
                        output.cosObject.getItem(COSName.getPDFName("Group")),
                        "page ${index + 1} /Group",
                        IdentityHashMap(),
                        cancellation,
                    )
                    val sourceContents = source.contents
                    val outputContents = output.contents
                    val contentsEqual = try {
                        if (sourceContents == null || outputContents == null) {
                            sourceContents == null && outputContents == null
                        } else streamsContentEquals(sourceContents, outputContents, cancellation)
                    } finally {
                        try { sourceContents?.close() } finally { outputContents?.close() }
                    }
                    if (!contentsEqual) {
                        throw IOException("Page content stream changed during link writing at page ${index + 1}")
                    }
                    assertCosEquivalent(
                        source.resources?.cosObject,
                        output.resources?.cosObject,
                        "page ${index + 1} resources",
                        IdentityHashMap(),
                        cancellation,
                    )
                }
            }
        }
    }

    private fun sameRectangle(expected: PDRectangle, actual: PDRectangle): Boolean =
        expected.lowerLeftX == actual.lowerLeftX && expected.lowerLeftY == actual.lowerLeftY &&
            expected.upperRightX == actual.upperRightX && expected.upperRightY == actual.upperRightY

    /**
     * Unwraps all COSObject reference hops. PDFBox's full-save COSWriter rewrites reference
     * topology: e.g. visitFromArray inlines indirect non-dictionary items (numbers, names,
     * strings, arrays) while keeping indirect dictionary/stream items, and normalizes
     * multi-hop references. Indirection depth and wrapper presence are serialization
     * details, not PDF content semantics.
     */
    private fun dereference(value: COSBase?, path: String): COSBase? {
        var current = value
        val seen = Collections.newSetFromMap(IdentityHashMap<COSObject, Boolean>())
        while (current is COSObject) {
            if (!seen.add(current)) throw IOException("Cyclic COS reference at $path")
            current = current.getObject()
        }
        return current
    }

    private fun defaultUserUnit(value: COSBase?): COSBase? {
        val unwrapped = dereference(value, "/UserUnit")
        return if (unwrapped == null || unwrapped is COSNull) COSInteger.get(1) else value
    }

    /** Fixed-memory (64 KiB x2) streaming equality with periodic cancellation checkpoints. */
    private fun streamsContentEquals(
        expected: InputStream,
        actual: InputStream,
        cancellation: CancellationToken,
    ): Boolean {
        val expectedBuffer = ByteArray(64 * 1024)
        val actualBuffer = ByteArray(64 * 1024)
        var chunks = 0
        while (true) {
            if (chunks++ % 8 == 0) cancellation.throwIfCancelled()
            val expectedCount = readChunk(expected, expectedBuffer)
            val actualCount = readChunk(actual, actualBuffer)
            if (expectedCount != actualCount) return false
            if (expectedCount < 0) return true
            for (index in 0 until expectedCount) {
                if (expectedBuffer[index] != actualBuffer[index]) return false
            }
        }
    }

    private fun readChunk(input: InputStream, buffer: ByteArray): Int {
        var offset = 0
        while (offset < buffer.size) {
            val read = input.read(buffer, offset, buffer.size - offset)
            if (read < 0) return if (offset == 0) -1 else offset
            offset += read
        }
        return offset
    }

    private fun assertCosEquivalent(
        expected: COSBase?,
        actual: COSBase?,
        path: String,
        visited: IdentityHashMap<COSBase, MutableSet<COSBase>>,
    ) {
        assertCosEquivalent(expected, actual, path, visited, CancellationToken())
    }

    private fun assertCosEquivalent(
        expected: COSBase?,
        actual: COSBase?,
        path: String,
        visited: IdentityHashMap<COSBase, MutableSet<COSBase>>,
        cancellation: CancellationToken,
    ) {
        cancellation.throwIfCancelled()
        val expectedValue = dereference(expected, path)
        val actualValue = dereference(actual, path)
        val expectedIsNull = expectedValue == null || expectedValue is COSNull
        val actualIsNull = actualValue == null || actualValue is COSNull
        if (expectedIsNull || actualIsNull) {
            if (expectedIsNull != actualIsNull) throw IOException("Missing COS object at $path")
            return
        }
        if (expectedValue == null || actualValue == null) {
            throw IOException("Missing COS object at $path")
        }
        val counterparts = visited.getOrPut(expectedValue) {
            Collections.newSetFromMap(IdentityHashMap<COSBase, Boolean>())
        }
        if (!counterparts.add(actualValue)) return
        val bothNumbers = expectedValue is COSNumber && actualValue is COSNumber
        if (expectedValue.javaClass != actualValue.javaClass && !bothNumbers) {
            throw IOException("COS object type changed at $path")
        }
        when (expectedValue) {
            is COSStream -> {
                val actualStream = actualValue as COSStream
                assertCosDictionaryEquivalent(expectedValue, actualStream, path, visited, stream = true, cancellation = cancellation)
                // PDFBox COSWriter copies raw compressed bytes verbatim on full non-encrypted save.
                // Equal raw bytes (with /Filter and /DecodeParms already checked) imply equal decoded bytes.
                val rawEqual = expectedValue.createRawInputStream().use { expectedRaw ->
                    actualStream.createRawInputStream().use { actualRaw ->
                        streamsContentEquals(expectedRaw, actualRaw, cancellation)
                    }
                }
                if (!rawEqual) {
                    val decodedEqual = PDStream(expectedValue).createInputStream().use { expectedDecoded ->
                        PDStream(actualStream).createInputStream().use { actualDecoded ->
                            streamsContentEquals(expectedDecoded, actualDecoded, cancellation)
                        }
                    }
                    if (!decodedEqual) throw IOException("Decoded stream changed at $path")
                }
            }
            is COSDictionary -> assertCosDictionaryEquivalent(
                expectedValue, actualValue as COSDictionary, path, visited, stream = false, cancellation = cancellation,
            )
            is COSArray -> {
                actualValue as COSArray
                if (expectedValue.size() != actualValue.size()) throw IOException("COS array size changed at $path")
                repeat(expectedValue.size()) { index ->
                    cancellation.throwIfCancelled()
                    // Pass raw elements; assertCosEquivalent dereferences both sides uniformly.
                    assertCosEquivalent(
                        expectedValue.get(index), actualValue.get(index), "$path[$index]", visited, cancellation,
                    )
                }
            }
            is COSString -> if (!expectedValue.bytes.contentEquals((actualValue as COSString).bytes)) {
                throw IOException("COS string changed at $path")
            }
            is COSName -> if (expectedValue.name != (actualValue as COSName).name) {
                throw IOException("COS name changed at $path")
            }
            is COSNumber -> {
                val da = expectedValue.doubleValue()
                val db = (actualValue as COSNumber).doubleValue()
                if (!da.isFinite() || !db.isFinite() || abs(da - db) > 0.000001) {
                    throw IOException("COS number changed at $path")
                }
            }
            is COSBoolean -> if (expectedValue.value != (actualValue as COSBoolean).value) {
                throw IOException("COS boolean changed at $path")
            }
            is COSNull -> Unit
            else -> if (expectedValue.toString() != actualValue.toString()) {
                throw IOException("COS value changed at $path")
            }
        }
    }

    private fun isMissingDictValue(value: COSBase?, path: String): Boolean {
        val unwrapped = dereference(value, path)
        return unwrapped == null || unwrapped is COSNull
    }

    private fun filterListsEquivalent(
        expected: COSBase?,
        actual: COSBase?,
        path: String,
        visited: IdentityHashMap<COSBase, MutableSet<COSBase>>,
        cancellation: CancellationToken,
    ): Boolean {
        val expectedValue = dereference(expected, path)
        val actualValue = dereference(actual, path)
        val expectedNull = expectedValue == null || expectedValue is COSNull
        val actualNull = actualValue == null || actualValue is COSNull
        if (expectedNull || actualNull) return expectedNull && actualNull
        val expectedList: List<COSBase?> = when (expectedValue) {
            is COSName -> listOf(expectedValue)
            is COSArray -> (0 until expectedValue.size()).map { expectedValue.get(it) }
            else -> return false
        }
        val actualList: List<COSBase?> = when (actualValue) {
            is COSName -> listOf(actualValue)
            is COSArray -> (0 until actualValue.size()).map { actualValue.get(it) }
            else -> return false
        }
        if (expectedList.size != actualList.size) return false
        expectedList.indices.forEach { index ->
            assertCosEquivalent(
                expectedList[index], actualList[index], "$path[$index]", visited, cancellation,
            )
        }
        return true
    }

    private fun assertCosDictionaryEquivalent(
        expected: COSDictionary,
        actual: COSDictionary,
        path: String,
        visited: IdentityHashMap<COSBase, MutableSet<COSBase>>,
        stream: Boolean,
        cancellation: CancellationToken = CancellationToken(),
    ) {
        // PDF spec 7.3.9: dictionary entries with a null value are equivalent to absent entries.
        val expectedKeys = expected.keySet().filterTo(HashSet()) {
            (!stream || it != COSName.LENGTH) && !isMissingDictValue(expected.getItem(it), path)
        }
        val actualKeys = actual.keySet().filterTo(HashSet()) {
            (!stream || it != COSName.LENGTH) && !isMissingDictValue(actual.getItem(it), path)
        }
        if (expectedKeys != actualKeys) throw IOException("COS dictionary keys changed at $path")
        expectedKeys.forEach { key ->
            cancellation.throwIfCancelled()
            // PDF spec 7.4.1: a single filter name and a one-element filter array are equivalent.
            if (stream && key == COSName.FILTER) {
                if (!filterListsEquivalent(
                        expected.getItem(key), actual.getItem(key), "$path/Filter", visited, cancellation,
                    )) {
                    throw IOException("COS /Filter changed at $path")
                }
            } else {
                // Use raw getItem so dereference() owns all unwrapping and null semantics.
                assertCosEquivalent(
                    expected.getItem(key),
                    actual.getItem(key),
                    "$path/${key.name}",
                    visited,
                    cancellation,
                )
            }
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
