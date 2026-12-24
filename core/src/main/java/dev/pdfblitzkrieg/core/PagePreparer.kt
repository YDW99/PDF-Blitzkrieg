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
) {

    fun prepare(index: Int, content: PageContent, resources: Map<String, ImageResource>): PreparedChunk {
        cancellation.throwIfCancelled()
        val builder = LayoutBuilder(content, resources)
        return try {
            PreparedChunk(index, builder.build())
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
        private var y = geometry.contentTop
        private var estimatedBytes = 0L
        private val fullHeight = geometry.contentHeight
        private val decodedBitmaps = mutableMapOf<String, Bitmap>()

        fun build(): List<PreparedPage> {
            if (content.blocks.isEmpty()) {
                addText(Block.Paragraph(listOf(TextRun(" ", size = 12f))))
            } else {
                content.blocks.forEach { block ->
                    cancellation.throwIfCancelled()
                    when (block) {
                        is Block.Heading -> addText(Block.Paragraph(listOf(TextRun(
                            block.text,
                            bold = true,
                            size = when (block.level) { 1 -> 28f; 2 -> 23f; 3 -> 19f; else -> 17f },
                            color = "#0f172a",
                        ))), spaceAfter = if (block.level <= 2) 16 else 11)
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
                if (end == line + 1 && height > fullHeight) {
                    // Defensive guard for pathological font metrics; ordinary text always takes this branch only once.
                    end = line + 1
                }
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
            decodedBitmaps[key]?.let { return it }
            val resource = resources[ref] ?: throw ContractException("Missing image resource: $ref")
            val bytes = Base64.decode(resource.data, Base64.DEFAULT)
            if (bytes.size > Limits.IMAGE_BYTES) throw ImageLimitException(ref)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw ContractException("Cannot decode image: $ref")
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= targetWidth && bounds.outHeight / (sample * 2) >= 1 && sample < 32) sample *= 2
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }) ?: throw ContractException("Cannot decode image: $ref")
            try { cancellation.throwIfCancelled() } catch (error: Throwable) {
                bitmap.recycle()
                throw error
            }
            decodedBitmaps[key] = bitmap
            estimatedBytes += bitmap.allocationByteCount.toLong()
            return bitmap
        }

        private fun addImage(block: Block.Image) {
            // Direct Kotlin callers bypass the JSON parser; enforce the same geometry contract.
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
            validateLayout(layout)
            if (ops.isNotEmpty() || y != geometry.contentTop) newPage()
            layout.elements.forEach { element ->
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
            finishPage()
            ops = mutableListOf()
            pageLinks = emptyList()
            pageDestinations = emptyList()
            y = geometry.contentTop
            estimatedBytes = 0
        }

        private fun addTable(table: Block.Table) {
            val columns = table.rows.first().size
            val cellWidth = geometry.contentWidth / columns
            var headerOp: TableRowOp? = null
            var headerHeight = 0f
            table.rows.forEachIndexed { rowIndex, row ->
                cancellation.throwIfCancelled()
                val isHeader = table.headerRow && rowIndex == 0
                val layouts = row.map { textLayout(listOf(TextRun(it, isHeader, 12f, "#0f172a")), (cellWidth - 14).toInt().coerceAtLeast(12)) }
                val naturalHeight = layouts.maxOf { it.height }.toFloat() + 16
                val rowHeight = naturalHeight.coerceAtMost(fullHeight.toFloat())
                if (y + rowHeight > geometry.contentBottom && y > geometry.contentTop) {
                    newPage()
                    if (headerOp != null && !isHeader) {
                        ops += headerOp!!
                        y += headerHeight
                    }
                }
                val op = TableRowOp(layouts, geometry.contentLeft, y, geometry.contentWidth, rowHeight, isHeader)
                if (isHeader) {
                    headerOp = TableRowOp(layouts, geometry.contentLeft, geometry.contentTop, geometry.contentWidth, rowHeight, true)
                    headerHeight = rowHeight
                }
                ops += op
                y += rowHeight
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

        private fun newPage() {
            finishPage()
            ops = mutableListOf()
            pageLinks = emptyList()
            pageDestinations = emptyList()
            y = geometry.contentTop
            estimatedBytes = 0
        }

        private fun finishPage() {
            if (ops.isEmpty() && pageLinks.isEmpty() && pages.isNotEmpty()) return
            pages += PreparedPage(ops, estimatedBytes + 256_000, pageLinks, pageDestinations)
            ops = mutableListOf()
        }

        fun close() {
            PreparedPage(ops, estimatedBytes, pageLinks, pageDestinations).close()
            pages.forEach { it.close() }
        }
    }
}
