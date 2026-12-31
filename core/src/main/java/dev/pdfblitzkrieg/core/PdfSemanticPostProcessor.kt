// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSArray
import com.tom_roush.pdfbox.cos.COSFloat
import com.tom_roush.pdfbox.cos.COSName
import com.tom_roush.pdfbox.cos.COSString
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.PDResources
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import com.tom_roush.pdfbox.pdmodel.graphics.image.LosslessFactory
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotation
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAppearanceDictionary
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAppearanceEntry
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAppearanceStream
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDBorderStyleDictionary
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineNode
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDAcroForm
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDCheckBox
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDComboBox
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDField
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDRadioButton
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDTextField
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDVariableText
import java.io.File
import java.io.IOException
import java.io.InputStream
import kotlin.math.abs
import kotlin.math.roundToInt

internal data class OutlineFormWriteResult(val outlines: Int, val formFields: Int)

/**
 * Chained PDFBox pass adding PDF outlines/bookmarks (Q5) and AcroForm fields (Q5 evaluated subset).
 * Never adds JavaScript/Launch actions, never touches page content streams, and verifies its output
 * by reloading before the file can be published. Page content stream equality is asserted here too.
 */
internal object PdfSemanticPostProcessor {
    private data class ExpectedOutline(
        val title: String,
        val parentTitle: String?,
        val pageIndex: Int,
        val pdfTop: Int,
    )

    private data class ExpectedField(
        val partialName: String,
        val fieldType: String,
        val expectedValueAsString: String,
        val pageIndex: Int,
        val rect: PDRectangle,
    )

    @Suppress("DEPRECATION")
    fun process(
        inputPdf: File,
        outputPdf: File,
        pages: List<WrittenPage>,
        context: Context?,
        workDirectory: File,
        cancellation: CancellationToken,
        geometry: PageGeometry = PageGeometry.DEFAULT,
    ): OutlineFormWriteResult {
        PathSafety.normalizePrivateDirectory(workDirectory)
        val canonicalInput = PathSafety.assertWithinDirectory(workDirectory, inputPdf)
        val canonicalOutput = PathSafety.assertWithinDirectory(workDirectory, outputPdf)
        if (canonicalInput == canonicalOutput) throw IOException("Input and output PDF paths must differ")
        cancellation.throwIfCancelled()
        if (context != null) PDFBoxResourceLoader.init(context.applicationContext ?: context)
        if (pages.any { it.formFields.isNotEmpty() } && context == null && !PDFBoxResourceLoader.isReady()) {
            throw ContractException("Form post-processing requires an initialized PDFBox resource context")
        }
        val memory = MemoryUsageSetting.setupMixed(8L * 1024 * 1024).setTempDir(workDirectory)
        val typeface: Typeface? = runCatching { VisualTextFont.regular(context?.assets) }.getOrNull() ?: Typeface.DEFAULT

        val expectedOutlines = mutableListOf<ExpectedOutline>()
        val expectedFields = mutableListOf<ExpectedField>()

        PDDocument.load(canonicalInput, memory).use { document ->
            if (document.numberOfPages != pages.size) throw IOException("PDF page count changed before semantic writing")

            if (pages.any { it.outlines.isNotEmpty() }) {
                val rootOutline = PDDocumentOutline()
                val stack = ArrayList<Pair<Int, PDOutlineItem>>()
                pages.forEachIndexed { pageIndex, written ->
                    cancellation.throwIfCancelled()
                    for (entry in written.outlines) {
                        // #100: PDFBox UTF-16BE PDF strings replace lone surrogates; normalize before writing and
                        // record the exact value PDFBox read back so verify() expectation matches persisted bytes.
                        val title = truncateUtf16Safe(sanitizePdfTextSurrogates(entry.title), Limits.MAX_OUTLINE_TITLE_CHARS)
                        val item = PDOutlineItem()
                        item.title = title
                        val pdfTop = (geometry.pageHeight - entry.top).roundToInt().coerceIn(0, geometry.pageHeight)
                        item.destination = PDPageFitWidthDestination().apply {
                            setPage(document.getPage(pageIndex))
                            top = pdfTop
                        }
                        while (stack.isNotEmpty() && stack.last().first >= entry.level) stack.removeAt(stack.size - 1)
                        val parentItem = stack.lastOrNull()?.second
                        if (parentItem == null) rootOutline.addLast(item) else parentItem.addLast(item)
                        stack.add(entry.level to item)
                        expectedOutlines += ExpectedOutline(item.title, parentItem?.title, pageIndex, pdfTop)
                    }
                }
                document.documentCatalog.setDocumentOutline(rootOutline)
                document.documentCatalog.cosObject.setItem(
                    COSName.getPDFName("PageMode"), COSName.getPDFName("UseOutlines"),
                )
            }

            if (pages.any { it.formFields.isNotEmpty() }) {
                val acroForm = PDAcroForm(document)
                document.documentCatalog.setAcroForm(acroForm)
                // We write deterministic vector glyph-outline /AP streams for text/dropdown and vector /AP for buttons.
                // Setting NeedAppearances=false stops viewers from repainting fields with their own borders/blue fills/Helvetica on open.
                acroForm.needAppearances = false
                acroForm.defaultAppearance = "/Helv 10 Tf 0 g"
                val defaultResources = PDResources()
                defaultResources.put(COSName.getPDFName("Helv"), PDType1Font.HELVETICA)
                acroForm.defaultResources = defaultResources

                val allFields = ArrayList<PDField>()
                val usedNames = HashSet<String>()
                pages.forEachIndexed { pageIndex, written ->
                    cancellation.throwIfCancelled()
                    val page = document.getPage(pageIndex)
                    for (f in written.formFields) {
                        val partialName = uniqueFieldName(f.name, usedNames)
                        val field: com.tom_roush.pdfbox.pdmodel.interactive.form.PDTerminalField = when (f.fieldType) {
                            "text" -> PDTextField(acroForm)
                            "checkbox" -> PDCheckBox(acroForm)
                            "radio" -> PDRadioButton(acroForm)
                            "dropdown" -> PDComboBox(acroForm)
                            else -> throw ContractException("Unsupported form field type")
                        }
                        field.partialName = partialName
                        if (f.label.isNotBlank()) field.alternateFieldName = f.label

                        val widget = field.widget
                        // #116: pdfbox-android does not default the /F Print bit on constructed widgets;
                        // printers honouring annotation flags must print the field and its edited value.
                        widget.isPrinted = true
                        val dict = widget.cosObject
                        dict.setItem(COSName.getPDFName("Type"), COSName.getPDFName("Annot"))
                        dict.setItem(COSName.getPDFName("Subtype"), COSName.getPDFName("Widget"))
                        widget.page = page
                        val pdRect = PDRectangle(
                            f.rect.left,
                            geometry.pageHeight - f.rect.bottom,
                            f.rect.width(),
                            f.rect.height(),
                        )
                        widget.rectangle = pdRect
                        widget.borderStyle = PDBorderStyleDictionary().apply { width = 0f }
                        dict.setItem(COSName.BORDER, COSArray().apply { repeat(3) { add(COSFloat(0f)) } })

                        // Write /V directly instead of setValue() so AcroForm NeedAppearances does not trigger
                        // Helvetica-only appearance reconstruction (which rejects CJK values). Viewers render
                        // text/dropdown values from NeedAppearances + /DA; buttons also get explicit vector /AP.
                        // Strip /MK background/border hints so viewers never paint a field highlight fill/border over our DOM borders.
                        dict.removeItem(COSName.getPDFName("MK"))
                        val fontPt = effectiveFontPt(f, pdRect.height)
                        val fg = parseAppearanceColor(f.colorHex)
                        if (field is PDVariableText) {
                            field.defaultAppearance = "/Helv ${fmtPdf(fontPt)} Tf ${fg.daColorTokens()}"
                            field.q = when (f.align) {
                                "center" -> 1
                                "right" -> 2
                                else -> 0
                            }
                        }
                        val expectedValue: String = when (f.fieldType) {
                            "text" -> {
                                widget.appearance = textLikeAppearanceDictionary(document, pdRect, f.value, fontPt, fg, f.align, typeface)
                                dict.setString(COSName.getPDFName("V"), f.value)
                                field.getValueAsString()
                            }
                            "checkbox" -> {
                                val token = if (f.value == "true") "Yes" else "Off"
                                val name = COSName.getPDFName(token)
                                dict.setItem(COSName.getPDFName("V"), name)
                                dict.setItem(COSName.getPDFName("AS"), name)
                                widget.appearance = buttonAppearances(document, pdRect.width, pdRect.height, "Yes", false)
                                token
                            }
                            "radio" -> {
                                val name = COSName.getPDFName(f.value)
                                dict.setItem(COSName.getPDFName("V"), name)
                                dict.setItem(COSName.getPDFName("AS"), name)
                                widget.appearance = buttonAppearances(document, pdRect.width, pdRect.height, f.value, true)
                                f.value
                            }
                            "dropdown" -> {
                                if (f.options.isNotEmpty()) (field as PDComboBox).setOptions(f.options)
                                widget.appearance = textLikeAppearanceDictionary(document, pdRect, f.value, fontPt, fg, f.align, typeface)
                                dict.setString(COSName.getPDFName("V"), f.value)
                                field.getValueAsString()
                            }
                            else -> throw ContractException("Unsupported form field type")
                        }
                        field.setActions(null)
                        allFields += field
                        val annotations = ArrayList<PDAnnotation>(page.annotations)
                        annotations += widget
                        page.annotations = annotations
                        expectedFields += ExpectedField(partialName, f.fieldType, expectedValue, pageIndex, pdRect)
                    }
                }
                acroForm.fields = allFields
            }
            cancellation.throwIfCancelled()
            document.save(canonicalOutput)
        }
        cancellation.throwIfCancelled()
        verify(canonicalInput, canonicalOutput, pages.size, expectedOutlines, expectedFields, memory, cancellation)
        return OutlineFormWriteResult(expectedOutlines.size, expectedFields.size)
    }

    private data class AppearanceColor(val r: Float, val g: Float, val b: Float, val alpha: Float) {
        fun daColorTokens(): String = "${fmtPdf(r)} ${fmtPdf(g)} ${fmtPdf(b)} rg"
    }

    private fun parseAppearanceColor(hex: String): AppearanceColor {
        val clean = hex.trim()
        val fallback = AppearanceColor(0f, 0f, 0f, 1f)
        if (!Regex("^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$").matches(clean)) return fallback
        return runCatching {
            if (clean.length == 9) {
                AppearanceColor(
                    clean.substring(3, 5).toInt(16) / 255f,
                    clean.substring(5, 7).toInt(16) / 255f,
                    clean.substring(7, 9).toInt(16) / 255f,
                    clean.substring(1, 3).toInt(16) / 255f,
                )
            } else {
                AppearanceColor(
                    clean.substring(1, 3).toInt(16) / 255f,
                    clean.substring(3, 5).toInt(16) / 255f,
                    clean.substring(5, 7).toInt(16) / 255f,
                    1f,
                )
            }
        }.getOrDefault(fallback)
    }

    private fun effectiveFontPt(f: PreparedFormField, height: Float): Float {
        val requested = if (f.fontSizePt.isFinite() && f.fontSizePt > 0f) f.fontSizePt else height * 0.52f
        return requested.coerceIn(5f, (height * 0.82f).coerceAtLeast(6f))
    }

    private fun textLikeAppearanceDictionary(
        document: PDDocument,
        pdRect: PDRectangle,
        value: String,
        fontPt: Float,
        color: AppearanceColor,
        align: String,
        typeface: Typeface?,
    ): PDAppearanceDictionary {
        val stream = writeTextAppearance(document, pdRect, value, fontPt, color, align, typeface)
        return PDAppearanceDictionary().apply { normalAppearance = PDAppearanceEntry(stream.cosObject) }
    }

    /**
     * Initial /AP appearance for text/dropdown widgets: draws the value with the bundled OTF Typeface
     * (exact DOM font size, color, alignment, 3x supersampling) onto a transparent ARGB bitmap embedded
     * with LosslessFactory (preserving SMask alpha). No background/border is painted into /AP so the DOM
     * control background/border from layout stays visible and viewers don't repaint with Helvetica boxes.
     */
    private fun writeTextAppearance(
        document: PDDocument,
        pdRect: PDRectangle,
        value: String,
        fontPt: Float,
        color: AppearanceColor,
        align: String,
        typeface: Typeface?,
    ): PDAppearanceStream {
        val width = pdRect.width.coerceAtLeast(1f)
        val height = pdRect.height.coerceAtLeast(1f)
        val stream = PDAppearanceStream(document)
        stream.bBox = PDRectangle(0f, 0f, width, height)

        val scale = minOf(3f, 2048f / width, 2048f / height).coerceAtLeast(0.5f)
        val bmpW = (width * scale).roundToInt().coerceIn(2, 2048)
        val bmpH = (height * scale).roundToInt().coerceIn(2, 2048)
        val bitmap = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            val cleanText = value.filter { it.code >= 0x20 && it.code != 0x7f }.take(2_000)
            if (cleanText.isNotEmpty()) {
                val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
                    textSize = fontPt * scale
                    this.typeface = typeface ?: Typeface.DEFAULT
                    this.color = Color.argb(
                        (color.alpha * 255f).roundToInt().coerceIn(0, 255),
                        (color.r * 255f).roundToInt().coerceIn(0, 255),
                        (color.g * 255f).roundToInt().coerceIn(0, 255),
                        (color.b * 255f).roundToInt().coerceIn(0, 255),
                    )
                }
                val padPt = (width * 0.05f).coerceIn(1f, 5f)
                val padPx = padPt * scale
                val availW = (width - 2f * padPt).coerceAtLeast(2f)
                val fitChars = paint.breakText(cleanText, true, availW * scale, null).coerceAtLeast(0)
                val drawText = cleanText.substring(0, minOf(cleanText.length, fitChars))
                if (drawText.isNotEmpty()) {
                    val measured = paint.measureText(drawText)
                    // Canvas coordinates are in bitmap pixels (scaled by `scale`), not PDF points.
                    val startXPx = when (align) {
                        "center" -> (width * scale - measured) / 2f
                        "right" -> width * scale - measured - padPx
                        else -> padPx
                    }.coerceAtLeast(0.5f)
                    // Canvas coords are top-down: baseline vertically centered in widget height.
                    val fm = paint.fontMetrics
                    val baselineY = height * scale / 2f - (fm.ascent + fm.descent) / 2f
                    canvas.drawText(drawText, startXPx, baselineY, paint)
                }
            }
            val xImage = LosslessFactory.createFromImage(document, bitmap)
            val res = PDResources()
            res.add(xImage)
            stream.resources = res
            PDPageContentStream(document, stream).use { cs ->
                cs.drawImage(xImage, 0f, 0f, width, height)
            }
        } finally {
            bitmap.recycle()
        }
        return stream
    }

    private fun buttonAppearances(
        document: PDDocument,
        width: Float,
        height: Float,
        onToken: String,
        radio: Boolean,
    ): PDAppearanceDictionary {
        val states = COSDictionary()
        states.setItem(COSName.getPDFName("Off"), stateStream(document, width, height, radio, false))
        states.setItem(COSName.getPDFName(onToken), stateStream(document, width, height, radio, true))
        return PDAppearanceDictionary().apply { normalAppearance = PDAppearanceEntry(states) }
    }

    private fun stateStream(
        document: PDDocument,
        width: Float,
        height: Float,
        radio: Boolean,
        active: Boolean,
    ): PDAppearanceStream {
        val stream = PDAppearanceStream(document)
        stream.bBox = PDRectangle(0f, 0f, width, height)
        stream.resources = PDResources()
        PDPageContentStream(document, stream).use { cs ->
            cs.setStrokingColor(0.25f, 0.29f, 0.35f)
            cs.setLineWidth(0.8f)
            cs.addRect(0.5f, 0.5f, (width - 1f).coerceAtLeast(1f), (height - 1f).coerceAtLeast(1f))
            cs.stroke()
            if (active) {
                cs.setStrokingColor(0.08f, 0.35f, 0.2f)
                cs.setLineWidth((minOf(width, height) * 0.12f).coerceAtLeast(0.8f))
                if (radio) {
                    val m = minOf(width, height)
                    val cx = width / 2f
                    val cy = height / 2f
                    val r = m * 0.22f
                    cs.addRect(cx - r, cy - r, r * 2f, r * 2f)
                    cs.stroke()
                } else {
                    cs.moveTo(width * 0.2f, height * 0.52f)
                    cs.lineTo(width * 0.42f, height * 0.26f)
                    cs.lineTo(width * 0.82f, height * 0.76f)
                    cs.stroke()
                }
            }
        }
        return stream
    }

    private fun fmtPdf(v: Float): String {
        val plain = java.math.BigDecimal(v.toDouble()).setScale(4, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
        return if (plain == "-0") "0" else plain
    }

    private fun sanitizeFieldBaseName(raw: String): String {
        val out = StringBuilder(raw.length)
        var index = 0
        while (index < raw.length) {
            val codePoint = raw.codePointAt(index)
            index += Character.charCount(codePoint)
            if (codePoint == '_'.code || Character.isLetterOrDigit(codePoint)) {
                out.appendCodePoint(codePoint)
            } else {
                out.append('_')
            }
        }
        return out.toString().ifEmpty { "field" }
    }

    /** Replace unpaired UTF-16 surrogate code units with U+FFFD while keeping valid surrogate pairs intact. */
    private fun sanitizePdfTextSurrogates(value: String): String {
        if (value.isEmpty()) return value
        var needsCopy = false
        for (i in value.indices) {
            val ch = value[i]
            if (ch.isHighSurrogate()) {
                if (i + 1 < value.length && value[i + 1].isLowSurrogate()) continue
                needsCopy = true
                break
            }
            if (ch.isLowSurrogate()) {
                needsCopy = true
                break
            }
        }
        if (!needsCopy) return value
        val sb = StringBuilder(value.length)
        var i = 0
        while (i < value.length) {
            val ch = value[i]
            when {
                ch.isHighSurrogate() && i + 1 < value.length && value[i + 1].isLowSurrogate() -> {
                    sb.append(ch).append(value[i + 1])
                    i += 2
                }
                ch.isSurrogate() -> {
                    sb.append('\uFFFD')
                    i++
                }
                else -> {
                    sb.append(ch)
                    i++
                }
            }
        }
        return sb.toString()
    }

    private fun uniqueFieldName(base: String, used: MutableSet<String>): String {
        val safeBase = sanitizeFieldBaseName(base)
        var candidate = truncateUtf16Safe(safeBase, 120).ifEmpty { "field" }
        var suffix = 2
        while (!used.add(candidate)) {
            val tail = "__$suffix"
            candidate = truncateUtf16Safe(safeBase, 120 - tail.length).ifEmpty { "field" } + tail
            suffix++
            if (suffix > 100_000) throw ContractException("Too many duplicate form field names")
        }
        return candidate
    }

    private fun verify(
        inputPdf: File,
        outputPdf: File,
        expectedPageCount: Int,
        expectedOutlines: List<ExpectedOutline>,
        expectedFields: List<ExpectedField>,
        memory: MemoryUsageSetting,
        cancellation: CancellationToken,
    ) {
        PDDocument.load(inputPdf, memory).use { native ->
            PDDocument.load(outputPdf, memory).use { written ->
                if (native.numberOfPages != written.numberOfPages || written.numberOfPages != expectedPageCount) {
                    throw IOException("PDF page count changed during semantic writing")
                }
                repeat(written.numberOfPages) { index ->
                    cancellation.throwIfCancelled()
                    val a = native.getPage(index)
                    val b = written.getPage(index)
                    if (a.mediaBox.lowerLeftX != b.mediaBox.lowerLeftX || a.mediaBox.lowerLeftY != b.mediaBox.lowerLeftY ||
                        a.mediaBox.upperRightX != b.mediaBox.upperRightX || a.mediaBox.upperRightY != b.mediaBox.upperRightY) {
                        throw IOException("MediaBox changed during semantic writing")
                    }
                    if (!contentStreamsEqual(a.contents, b.contents, cancellation)) {
                        throw IOException("Page content stream changed during semantic writing at page ${index + 1}")
                    }
                }

                val actualOutlines = mutableListOf<ActualOutline>()
                val root = written.documentCatalog.documentOutline
                if (expectedOutlines.isEmpty()) {
                    if (root != null && root.hasChildren()) throw IOException("Unexpected outline tree written")
                } else {
                    if (root == null || !root.hasChildren()) throw IOException("Expected PDF outline missing")
                    flattenOutlines(root, written, null, actualOutlines)
                    if (actualOutlines.size != expectedOutlines.size) throw IOException("Outline count mismatch")
                    expectedOutlines.forEachIndexed { i, exp ->
                        val actual = actualOutlines[i]
                        if (actual.title != exp.title || actual.parentTitle != exp.parentTitle ||
                            actual.pageIndex != exp.pageIndex || abs(actual.top - exp.pdfTop) > 1) {
                            throw IOException("Outline entry mismatch at index $i")
                        }
                    }
                }

                if (expectedFields.isEmpty()) {
                    val acro = written.documentCatalog.acroForm
                    if (acro != null && acro.fields.isNotEmpty()) throw IOException("Unexpected AcroForm fields written")
                } else {
                    val acro = written.documentCatalog.acroForm ?: throw IOException("AcroForm missing after save")
                    val actualFields = acro.fields
                    if (actualFields.size != expectedFields.size) throw IOException("AcroForm field count mismatch")
                    for (exp in expectedFields) {
                        val field = actualFields.firstOrNull { it.partialName == exp.partialName }
                            ?: throw IOException("AcroForm field missing: ${exp.partialName}")
                        if (field.getValueAsString() != exp.expectedValueAsString || field.actions != null ||
                            field.cosObject.getItem(COSName.getPDFName("AA")) != null) {
                            throw IOException("AcroForm value or action policy mismatch for ${exp.partialName}")
                        }
                        val widgets = field.widgets
                        if (widgets.size != 1) throw IOException("AcroForm widget count mismatch for ${exp.partialName}")
                        val w = widgets[0]
                        if (!w.isPrinted) throw IOException("AcroForm widget missing print flag: ${exp.partialName}")
                        val r = w.rectangle
                        val pageOnWidget = w.page
                        val pageIndexOnWidget = written.pages.indexOfFirst { it.cosObject == pageOnWidget?.cosObject }
                        if (pageIndexOnWidget != exp.pageIndex ||
                            abs(r.lowerLeftX - exp.rect.lowerLeftX) > 0.01f ||
                            abs(r.lowerLeftY - exp.rect.lowerLeftY) > 0.01f ||
                            abs(r.width - exp.rect.width) > 0.01f ||
                            abs(r.height - exp.rect.height) > 0.01f ||
                            w.cosObject.getItem(COSName.getPDFName("AA")) != null) {
                            throw IOException("AcroForm widget geometry or security check failed")
                        }
                    }
                }
            }
        }
    }

    private data class ActualOutline(
        val title: String,
        val parentTitle: String?,
        val pageIndex: Int,
        val top: Int,
    )

    private fun flattenOutlines(node: PDOutlineNode, doc: PDDocument, parentTitle: String?, out: MutableList<ActualOutline>) {
        for (child in node.children()) {
            val dest = child.destination as? PDPageFitWidthDestination
                ?: throw IOException("Outline destination is not FitWidth")
            val page = dest.page ?: throw IOException("Outline destination has no page")
            val pageIndex = doc.pages.indexOfFirst { it.cosObject == page.cosObject }
            val title = child.title ?: ""
            out += ActualOutline(title, parentTitle, pageIndex, dest.top)
            flattenOutlines(child, doc, title, out)
        }
    }

    private fun contentStreamsEqual(first: InputStream?, second: InputStream?, cancellation: CancellationToken): Boolean {
        if (first == null || second == null) return first == null && second == null
        try {
            val bufferA = ByteArray(8192)
            val bufferB = ByteArray(8192)
            while (true) {
                cancellation.throwIfCancelled()
                val readA = first.read(bufferA)
                val readB = second.read(bufferB)
                if (readA != readB) return false
                if (readA < 0) return true
                for (i in 0 until readA) if (bufferA[i] != bufferB[i]) return false
            }
        } finally {
            try { first.close() } finally { second.close() }
        }
    }
}
