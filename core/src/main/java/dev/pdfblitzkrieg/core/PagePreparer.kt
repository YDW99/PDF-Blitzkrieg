// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.text.SpannableString
import android.text.StaticLayout
import android.text.style.AbsoluteSizeSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.Base64

/** Runs exclusively on the fixed preparer pool; never constructs or touches PdfDocument. */
internal class PagePreparer(
    private val cancellation: CancellationToken,
    private val visualTextAssets: AssetManager?,
    private val geometry: PageGeometry = PageGeometry.DEFAULT,
    private val memoryBudgetBytes: Long = 64L * 1024 * 1024,
) {

    fun prepare(
        index: Int,
        content: PageContent,
        resources: Map<String, ImageResource>,
        version: Int = 4,
    ): PreparedChunk {
        cancellation.throwIfCancelled()
        content.blocks.forEach { block ->
            validateBlock(block, resources, version)
        }
        val builder = LayoutBuilder(content, resources)
        return try {
            val builtPages = builder.build()
            try {
                cancellation.throwIfCancelled()
            } catch (error: Throwable) {
                builtPages.forEach { it.close() }
                throw error
            }
            PreparedChunk(index, builtPages)
        } catch (error: Throwable) {
            builder.close()
            throw error
        }
    }

    private inner class LayoutBuilder(
        private val content: PageContent,
        private val resources: Map<String, ImageResource>,
    ) {
        private val pages = mutableListOf<PreparedPage>()
        private var ops = mutableListOf<DrawOp>()
        private var pageLinks = listOf<PreparedLink>()
        private var pageDestinations = listOf<PreparedDestination>()
        private var pageOutlines = listOf<PreparedOutline>()
        private var pageFormFields = listOf<PreparedFormField>()
        private var y = geometry.contentTop
        private val fullHeight = geometry.contentHeight
        private val decodedBitmaps = LinkedHashMap<String, Bitmap>()

        fun build(): List<PreparedPage> {
            if (content.blocks.isEmpty()) {
                addText(Block.Paragraph(listOf(TextRun(" ", size = 12f))))
            } else {
                content.blocks.forEach { block ->
                    cancellation.throwIfCancelled()
                    when (block) {
                        is Block.Heading -> {
                            val headingSize = when (block.level) { 1 -> 28f; 2 -> 23f; 3 -> 19f; else -> 17f }
                            val runs = listOf(TextRun(block.text, bold = true, size = headingSize, color = "#0f172a"))
                            val probe = textLayout(runs, geometry.contentWidth.toInt())
                            val firstLineHeight: Float = if (probe.lineCount > 0) {
                                (probe.getLineBottom(0) - probe.getLineTop(0)).toFloat()
                            } else headingSize
                            if (y + firstLineHeight > geometry.contentBottom && y > geometry.contentTop) newPage()
                            pageOutlines = pageOutlines + PreparedOutline(
                                block.level, truncateUtf16Safe(block.text, Limits.MAX_OUTLINE_TITLE_CHARS), y,
                            )
                            addText(Block.Paragraph(runs), spaceAfter = if (block.level <= 2) 16 else 11)
                        }
                        is Block.Paragraph -> addText(block)
                        is Block.Image -> addImage(block)
                        is Block.Table -> addTable(block)
                        is Block.Layout -> addLayout(block)
                    }
                }
            }
            finishPage()
            return pages
        }

        private fun addText(paragraph: Block.Paragraph, spaceAfter: Int = 10) {
            val layout = textLayout(paragraph.runs, geometry.contentWidth.toInt())
            var line = 0
            while (line < layout.lineCount) {
                cancellation.throwIfCancelled()
                val firstLineHeight = layout.getLineBottom(line) - layout.getLineTop(line)
                if (y + firstLineHeight > geometry.contentBottom && y > geometry.contentTop) newPage()
                var end = line + 1
                while (end < layout.lineCount && y + layout.getLineBottom(end) - layout.getLineTop(line) <= geometry.contentBottom) end++
                val height = layout.getLineBottom(end - 1) - layout.getLineTop(line)
                ops += TextSliceOp(layout, line, end, geometry.contentLeft, y)
                y += height
                line = end
                if (line < layout.lineCount) newPage()
            }
            y += spaceAfter
        }

        private fun decodeBitmap(ref: String, requestedWidth: Int): Bitmap {
            val targetWidth = requestedWidth.coerceIn(16, 2048)
            val key = "$ref@$targetWidth"
            decodedBitmaps[key]?.let { if (!it.isRecycled) return it }
            val resource = resources[ref] ?: throw ContractException("Missing image resource: $ref")
            // Precheck exact decoded byte length before allocating the decoded byte array.
            precheckBase64ImageSize(resource.data, ref)
            val bytes = try {
                Base64.decode(resource.data, Base64.DEFAULT)
            } catch (error: IllegalArgumentException) {
                throw ContractException("Invalid base64 image data: $ref")
            }
            if (bytes.size.toLong() > Limits.IMAGE_BYTES) throw ImageLimitException(ref)
            cancellation.throwIfCancelled()
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw ContractException("Cannot decode image: $ref")

            // Remove sample < 32 ceiling: keep sampling until width target is met (Long math).
            var sampleLong = 1L
            while (sampleLong < (Int.MAX_VALUE / 2) &&
                bounds.outWidth.toLong() / (sampleLong * 2L) >= targetWidth.toLong() &&
                bounds.outHeight.toLong() / (sampleLong * 2L) >= 1L) {
                sampleLong *= 2L
            }
            val sample = sampleLong.toInt()
            val sampledWidth = (bounds.outWidth.toLong() + sample - 1L) / sample
            val sampledHeight = (bounds.outHeight.toLong() + sample - 1L) / sample
            val singleBitmapLimit = memoryBudgetBytes.coerceIn(16L * 1024 * 1024, 256L * 1024 * 1024)
            if (sampledWidth <= 0L || sampledHeight <= 0L ||
                sampledWidth * sampledHeight > singleBitmapLimit / 4L) {
                throw ImageLimitException(ref, "Decoded image pixel budget exceeded: $ref")
            }
            // Raw pixel ceiling blocks multi-gigabyte uncompressed IDAT bombs even if subsampled.
            val rawPixelLimitBytes = (memoryBudgetBytes * 4L).coerceIn(256L * 1024 * 1024, 1024L * 1024 * 1024)
            if (bounds.outWidth.toLong() * bounds.outHeight.toLong() > rawPixelLimitBytes / 4L) {
                throw ImageLimitException(ref, "Source image pixel count exceeds safety budget: $ref")
            }

            cancellation.throwIfCancelled()
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }) ?: throw ContractException("Cannot decode image: $ref")
            try {
                cancellation.throwIfCancelled()
                val decodedBytes = bitmap.allocationByteCount.toLong()
                if (decodedBytes > singleBitmapLimit) {
                    throw ImageLimitException(ref, "Decoded bitmap exceeds memory budget: $ref")
                }
                // Keep cache footprint bounded; evicted cache entries stay alive only where ops reference them.
                var cacheBytes = decodedBitmaps.values.sumOf { if (it.isRecycled) 0L else it.allocationByteCount.toLong() }
                val iterator = decodedBitmaps.entries.iterator()
                while (cacheBytes + decodedBytes > memoryBudgetBytes.coerceAtLeast(16L * 1024 * 1024) && iterator.hasNext()) {
                    val entry = iterator.next()
                    cacheBytes -= entry.value.allocationByteCount.toLong()
                    iterator.remove()
                }
                decodedBitmaps[key] = bitmap
            } catch (error: Throwable) {
                bitmap.recycle()
                throw error
            }
            return bitmap
        }

        private fun addImage(block: Block.Image) {
            validateVisualText(block)
            val targetWidth = minOf(block.widthHint, (geometry.contentWidth * 2).toInt(), 2048)
            val bitmap = decodeBitmap(block.ref, targetWidth)

            var width = minOf(block.widthHint.toFloat(), geometry.contentWidth)
            var height = width * bitmap.height.toFloat() / bitmap.width.toFloat()
            if (height > fullHeight) {
                val ratio = fullHeight / height
                width *= ratio
                height *= ratio
            }
            if (y + height > geometry.contentBottom && y > geometry.contentTop) newPage()
            val left = geometry.contentLeft + (geometry.contentWidth - width) / 2f
            if (block.textRuns.isNotEmpty()) {
                // Keep real, opaque PDF text below the opaque visual bitmap. The bitmap remains
                // responsible for appearance; these runs provide selection, search and copying.
                ops += VisualTextOp(
                    block.textRuns, left, y, width, height,
                    block.sourceWidth, block.sourceHeight, visualTextAssets,
                )
            }
            ops += ImageOp(bitmap, left, y, width, height)
            y += height + 12
        }

        private fun addLayout(layout: Block.Layout) {
            if (ops.isNotEmpty() || y != geometry.contentTop ||
                pageLinks.isNotEmpty() || pageDestinations.isNotEmpty() ||
                pageOutlines.isNotEmpty() || pageFormFields.isNotEmpty()) {
                newPage()
            }
            // underlayText elements are semantic overlay text intentionally drawn beneath opaque
            // raster frames (W6): pixels remain pure raster while PDF text stays extractable.
            val underlay = layout.elements.filter { (it as? LayoutElement.Text)?.underlayText == true }
            val visible = layout.elements.filterNot { (it as? LayoutElement.Text)?.underlayText == true }
            (underlay + visible).forEach { element ->
                cancellation.throwIfCancelled()
                when (element) {
                    is LayoutElement.Text -> ops += StructuredTextOp(
                        element, layout.sourceWidth, layout.sourceHeight, visualTextAssets, geometry,
                    )
                    is LayoutElement.Image -> {
                        val bitmap = decodeBitmap(element.ref, (element.width * 2f).toInt())
                        ops += StructuredImageOp(bitmap, element, layout.sourceWidth, layout.sourceHeight, geometry)
                    }
                    is LayoutElement.Rect -> ops += StructuredRectOp(
                        element, layout.sourceWidth, layout.sourceHeight, geometry,
                    )
                }
            }
            val metadata = prepareStructuredLinkMetadata(layout, geometry)
            pageLinks = metadata.first
            pageDestinations = metadata.second
            pageOutlines = prepareLayoutOutlineMetadata(layout, geometry)
            pageFormFields = prepareLayoutFormMetadata(layout, geometry)
            // One source slice maps to one output page; never collapse destination-only slices.
            finishPage(force = true)
        }

        private fun addTable(table: Block.Table) {
            val columns = table.rows.firstOrNull()?.size ?: 0
            if (columns !in 1..24) throw ContractException("Invalid table column count")
            val cellWidth = geometry.contentWidth / columns
            var headerOp: TableRowOp? = null
            var headerHeight = 0f
            table.rows.forEachIndexed { rowIndex, row ->
                cancellation.throwIfCancelled()
                val isHeader = table.headerRow && rowIndex == 0
                val layouts = row.map { textLayout(listOf(TextRun(it, isHeader, 12f, "#0f172a")), (cellWidth - 14).toInt().coerceAtLeast(12)) }
                val naturalHeight = layouts.maxOf { it.height }.toFloat() + 16
                val maxRowHeight = if (headerOp != null && !isHeader) {
                    (fullHeight - headerHeight).coerceAtLeast(1f)
                } else fullHeight
                val rowHeight = naturalHeight.coerceAtMost(maxRowHeight)
                if (y + rowHeight > geometry.contentBottom && y > geometry.contentTop) {
                    newPage()
                    if (headerOp != null && !isHeader) {
                        ops += headerOp!!
                        y += headerHeight
                    }
                }
                val fittedHeight = rowHeight.coerceAtMost((geometry.contentBottom - y).coerceAtLeast(1f))
                val op = TableRowOp(layouts, geometry.contentLeft, y, geometry.contentWidth, fittedHeight, isHeader, geometry.contentBottom)
                if (isHeader) {
                    headerOp = TableRowOp(layouts, geometry.contentLeft, geometry.contentTop, geometry.contentWidth, fittedHeight, true, geometry.contentBottom)
                    headerHeight = fittedHeight
                }
                ops += op
                y += fittedHeight
            }
            y += 12
        }

        private fun textLayout(runs: List<TextRun>, width: Int): StaticLayout {
            val text = runs.joinToString("") { it.text }
            val spans = SpannableString(text)
            var offset = 0
            runs.forEach { run ->
                val end = offset + run.text.length
                if (end > offset) {
                    if (run.bold) spans.setSpan(StyleSpan(android.graphics.Typeface.BOLD), offset, end, 0)
                    spans.setSpan(ForegroundColorSpan(Style.parseColor(run.color)), offset, end, 0)
                    spans.setSpan(AbsoluteSizeSpan(run.size.toInt()), offset, end, 0)
                }
                offset = end
            }
            val baseSize = runs.maxOfOrNull { it.size } ?: 16f
            return StaticLayout.Builder.obtain(spans, 0, spans.length, Style.paint(baseSize), width)
                .setIncludePad(false)
                .setBreakStrategy(android.text.Layout.BREAK_STRATEGY_SIMPLE)
                .setHyphenationFrequency(android.text.Layout.HYPHENATION_FREQUENCY_NONE)
                .build()
        }

        private fun pageEstimatedBytes(pageOps: List<DrawOp>): Long {
            val bitmaps = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<Bitmap, Boolean>())
            pageOps.forEach { op ->
                when (op) {
                    is ImageOp -> bitmaps += op.bitmap
                    is StructuredImageOp -> bitmaps += op.bitmap
                    else -> Unit
                }
            }
            return bitmaps.sumOf { it.allocationByteCount.toLong() } + 256_000L
        }

        private fun newPage() {
            finishPage()
            resetPageState()
        }

        private fun finishPage(force: Boolean = false) {
            if (!force && ops.isEmpty() && pageLinks.isEmpty() && pageDestinations.isEmpty() &&
                pageOutlines.isEmpty() && pageFormFields.isEmpty() && pages.isNotEmpty()) {
                resetPageState()
                return
            }
            pages += PreparedPage(
                ops, pageEstimatedBytes(ops), pageLinks, pageDestinations, pageOutlines, pageFormFields,
            )
            resetPageState()
        }

        private fun resetPageState() {
            ops = mutableListOf()
            pageLinks = emptyList()
            pageDestinations = emptyList()
            pageOutlines = emptyList()
            pageFormFields = emptyList()
            y = geometry.contentTop
        }

        fun close() {
            PreparedPage(ops, 0L, pageLinks, pageDestinations, pageOutlines, pageFormFields).close()
            pages.forEach { it.close() }
            decodedBitmaps.values.forEach { if (!it.isRecycled) it.recycle() }
            decodedBitmaps.clear()
        }
    }
}
