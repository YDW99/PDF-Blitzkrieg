// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.LinearGradient
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.graphics.Typeface
import android.text.StaticLayout
import java.util.Collections
import java.util.IdentityHashMap
import java.util.concurrent.atomic.AtomicBoolean

internal sealed interface DrawOp {
    fun draw(canvas: Canvas)
}

internal class TextSliceOp(
    private val layout: StaticLayout,
    private val startLine: Int,
    private val endLine: Int,
    private val x: Float,
    private val y: Float,
) : DrawOp {
    override fun draw(canvas: Canvas) {
        val top = layout.getLineTop(startLine)
        val bottom = layout.getLineBottom(endLine - 1)
        val save = canvas.save()
        canvas.clipRect(x, y, x + layout.width, y + bottom - top)
        canvas.translate(x, y - top)
        layout.draw(canvas)
        canvas.restoreToCount(save)
    }
}

internal class ImageOp(
    val bitmap: Bitmap,
    private val left: Float,
    private val top: Float,
    private val width: Float,
    private val height: Float,
) : DrawOp {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
    override fun draw(canvas: Canvas) {
        if (!bitmap.isRecycled) canvas.drawBitmap(bitmap, null, RectF(left, top, left + width, top + height), paint)
    }
}

internal data class StructuredTransform(
    val left: Float,
    val top: Float,
    val scale: Float,
    val clip: RectF,
)

internal fun structuredTransform(
    sourceWidth: Float,
    sourceHeight: Float,
    geometry: PageGeometry,
): StructuredTransform {
    // INV-4: ordinary slices keep contentWidth / sourceWidth regardless of slice height. Earlier
    // builds used min(widthScale, heightScale) per slice, which shrank a page whose slice exceeded
    // the page height in isolation and made the same source bitmap change width from page to page.
    // The JS slice planner now hard-caps every normal slice within contentHeight, so a slice that
    // fits at the constant width scale (0.2% tolerance for float/pt rounding) keeps left aligned to
    // contentLeft. A legacy or external over-tall slice (sourceHeight * widthScale > contentHeight
    // beyond tolerance) still scales down uniformly so its bottom is never silently clipped.
    val widthScale = geometry.contentWidth / sourceWidth
    val fitsAtWidthScale = sourceHeight * widthScale <= geometry.contentHeight * 1.002f
    val scale = if (fitsAtWidthScale) widthScale else minOf(widthScale, geometry.contentHeight / sourceHeight)
    val width = sourceWidth * scale
    val height = sourceHeight * scale
    val left = if (fitsAtWidthScale) geometry.contentLeft else geometry.contentLeft + (geometry.contentWidth - width) / 2f
    val top = geometry.contentTop
    val clipRight = minOf(left + width, geometry.contentRight)
    val clipBottom = minOf(top + height, geometry.contentBottom)
    return StructuredTransform(left, top, scale, RectF(left, top, clipRight, clipBottom))
}

private fun StructuredTransform.rect(element: LayoutElement): RectF = RectF(
    left + element.x * scale,
    top + element.y * scale,
    left + (element.x + element.width) * scale,
    top + (element.y + element.height) * scale,
)

internal data class PreparedLink(
    val fragments: List<RectF>,
    val action: LayoutAction,
    val description: String,
)

internal data class PreparedDestination(val id: String, val top: Float)

internal data class PreparedOutline(val level: Int, val title: String, val top: Float)

internal data class PreparedFormField(
    val name: String,
    val fieldType: String,
    val value: String,
    val options: List<String>,
    val label: String,
    val rect: RectF,
    val fontSizePt: Float = 0f,
    val colorHex: String = "",
    val align: String = "left",
)

/** Outline coordinates share the exact affine slice transform used for visible elements. */
internal fun prepareLayoutOutlineMetadata(
    layout: Block.Layout,
    geometry: PageGeometry = PageGeometry.DEFAULT,
): List<PreparedOutline> {
    val transform = structuredTransform(layout.sourceWidth, layout.sourceHeight, geometry)
    return layout.headings.map { heading ->
        val top = (transform.top + heading.y * transform.scale).coerceIn(transform.clip.top, transform.clip.bottom)
        PreparedOutline(heading.level, truncateUtf16Safe(heading.text, Limits.MAX_OUTLINE_TITLE_CHARS), top)
    }
}

/** Form field rectangles use the same transform and visible clip box as links; never enter the footer. */
internal fun prepareLayoutFormMetadata(
    layout: Block.Layout,
    geometry: PageGeometry = PageGeometry.DEFAULT,
): List<PreparedFormField> {
    val transform = structuredTransform(layout.sourceWidth, layout.sourceHeight, geometry)
    return layout.formFields.mapNotNull { field ->
        val r = field.rect
        val left = maxOf(0f, r.x)
        val top = maxOf(0f, r.y)
        val right = minOf(layout.sourceWidth, r.x + r.width)
        val bottom = minOf(layout.sourceHeight, r.y + r.height)
        val mapped = RectF(
            transform.left + left * transform.scale,
            transform.top + top * transform.scale,
            transform.left + right * transform.scale,
            transform.top + bottom * transform.scale,
        )
        if (!mapped.intersect(transform.clip)) null
        else if (mapped.width() <= 0.5f || mapped.height() <= 0.5f) null
        else PreparedFormField(
            field.name, field.fieldType, field.value, field.options, field.label, mapped,
            fontSizePt = field.fontSize?.let { (it * transform.scale).toFloat() } ?: 0f,
            colorHex = field.color ?: "",
            align = field.align ?: "left",
        )
    }
}

/** Link geometry is metadata only: it never becomes a DrawOp or a visible PDF appearance. */
internal fun prepareStructuredLinkMetadata(
    layout: Block.Layout,
    geometry: PageGeometry = PageGeometry.DEFAULT,
): Pair<List<PreparedLink>, List<PreparedDestination>> {
    val transform = structuredTransform(layout.sourceWidth, layout.sourceHeight, geometry)
    fun clip(source: SourceRect): RectF? {
        val sourceLeft = maxOf(0f, source.x)
        val sourceTop = maxOf(0f, source.y)
        val sourceRight = minOf(layout.sourceWidth, source.x + source.width)
        val sourceBottom = minOf(layout.sourceHeight, source.y + source.height)
        val mapped = RectF(
            transform.left + sourceLeft * transform.scale,
            transform.top + sourceTop * transform.scale,
            transform.left + sourceRight * transform.scale,
            transform.top + sourceBottom * transform.scale,
        )
        // Link hit areas must match visible drawn regions, never the footer or MediaBox exterior.
        if (!mapped.intersect(transform.clip)) return null
        if (mapped.width() <= 0.5f || mapped.height() <= 0.5f) return null
        return mapped
    }
    val links = layout.links.mapNotNull { link ->
        val fragments = link.fragments.mapNotNull(::clip)
        if (fragments.isEmpty()) null else PreparedLink(fragments, link.action, link.description)
    }
    val destinations = layout.destinations.map { destination ->
        val top = (transform.top + destination.y * transform.scale)
            .coerceIn(transform.clip.top, transform.clip.bottom)
        PreparedDestination(destination.id, top)
    }
    return links to destinations
}

/** Native vector decoration: no bitmap is created for card backgrounds, rules or borders. */
internal class StructuredRectOp(
    private val element: LayoutElement.Rect,
    sourceWidth: Float,
    sourceHeight: Float,
    geometry: PageGeometry = PageGeometry.DEFAULT,
) : DrawOp {
    private val transform = structuredTransform(sourceWidth, sourceHeight, geometry)
    override fun draw(canvas: Canvas) {
        val destination = transform.rect(element)
        val save = canvas.save()
        canvas.clipRect(transform.clip)
        val radius = element.radius * transform.scale
        element.fill?.let { color ->
            val parsedColor = Style.parseColor(color)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.color = parsedColor
                alpha = (Color.alpha(parsedColor) * element.opacity + 0.5f).toInt().coerceIn(0, 255)
                style = Paint.Style.FILL
            }
            canvas.drawRoundRect(destination, radius, radius, paint)
        }
        if (element.stroke != null && element.strokeWidth > 0f) {
            val parsedStroke = Style.parseColor(element.stroke)
            val strokeWidth = element.strokeWidth * transform.scale
            val alpha = (Color.alpha(parsedStroke) * element.opacity + 0.5f).toInt().coerceIn(0, 255)
            val style = element.strokeStyle.ifEmpty { "solid" }
            if (style == "double" && strokeWidth > 0.6f) {
                val lineWidth = strokeWidth / 3f
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    this.color = parsedStroke
                    this.alpha = alpha
                    this.style = Paint.Style.STROKE
                    this.strokeWidth = lineWidth
                }
                val outerInset = lineWidth / 2f
                canvas.drawRoundRect(
                    RectF(destination.left + outerInset, destination.top + outerInset, destination.right - outerInset, destination.bottom - outerInset),
                    maxOf(0f, radius - outerInset), maxOf(0f, radius - outerInset), paint,
                )
                val innerInset = lineWidth * 2.5f
                if (destination.width() > innerInset * 2f && destination.height() > innerInset * 2f) {
                    canvas.drawRoundRect(
                        RectF(destination.left + innerInset, destination.top + innerInset, destination.right - innerInset, destination.bottom - innerInset),
                        maxOf(0f, radius - innerInset), maxOf(0f, radius - innerInset), paint,
                    )
                }
            } else {
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    this.color = parsedStroke
                    this.alpha = alpha
                    this.style = Paint.Style.STROKE
                    this.strokeWidth = strokeWidth
                    when (style) {
                        "dotted" -> {
                            strokeCap = Paint.Cap.ROUND
                            pathEffect = DashPathEffect(floatArrayOf(strokeWidth * 0.08f, strokeWidth * 1.85f), 0f)
                        }
                        "dashed" -> {
                            strokeCap = Paint.Cap.BUTT
                            pathEffect = DashPathEffect(floatArrayOf(strokeWidth * 3f, strokeWidth * 2f), 0f)
                        }
                    }
                }
                canvas.drawRoundRect(destination, radius, radius, paint)
            }
        }
        canvas.restoreToCount(save)
    }
}

/** One independently placed source image, icon or explicitly rasterized local fallback. */
internal class StructuredImageOp(
    val bitmap: Bitmap,
    private val element: LayoutElement.Image,
    sourceWidth: Float,
    sourceHeight: Float,
    geometry: PageGeometry = PageGeometry.DEFAULT,
) : DrawOp {
    private val transform = structuredTransform(sourceWidth, sourceHeight, geometry)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG).apply {
        alpha = (255f * element.opacity + 0.5f).toInt().coerceIn(0, 255)
    }
    override fun draw(canvas: Canvas) {
        if (bitmap.isRecycled) return
        var destination = transform.rect(element)
        var source: Rect? = null
        if (element.fit == "contain") {
            val scale = minOf(destination.width() / bitmap.width, destination.height() / bitmap.height)
            val width = bitmap.width * scale
            val height = bitmap.height * scale
            destination = RectF(
                destination.centerX() - width / 2f, destination.centerY() - height / 2f,
                destination.centerX() + width / 2f, destination.centerY() + height / 2f,
            )
        } else if (element.fit == "cover") {
            val scale = maxOf(destination.width() / bitmap.width, destination.height() / bitmap.height)
            val sourceWidth = destination.width() / scale
            val sourceHeight = destination.height() / scale
            val left = (bitmap.width - sourceWidth) / 2f
            val top = (bitmap.height - sourceHeight) / 2f
            source = Rect(
                left.toInt().coerceIn(0, bitmap.width - 1),
                top.toInt().coerceIn(0, bitmap.height - 1),
                (left + sourceWidth).toInt().coerceIn(1, bitmap.width),
                (top + sourceHeight).toInt().coerceIn(1, bitmap.height),
            )
        }
        var boundLeft = transform.clip.left
        var boundTop = transform.clip.top
        var boundRight = transform.clip.right
        var boundBottom = transform.clip.bottom
        val elemClipLeft = element.clipLeft
        val elemClipTop = element.clipTop
        val elemClipRight = element.clipRight
        val elemClipBottom = element.clipBottom
        if (elemClipLeft != null && elemClipTop != null && elemClipRight != null && elemClipBottom != null) {
            // Ancestor overflow / viewport clipping: crop the drawn bitmap without squeezing it.
            boundLeft = maxOf(boundLeft, transform.left + elemClipLeft * transform.scale)
            boundRight = minOf(boundRight, transform.left + elemClipRight * transform.scale)
            boundTop = maxOf(boundTop, transform.top + elemClipTop * transform.scale)
            boundBottom = minOf(boundBottom, transform.top + elemClipBottom * transform.scale)
            if (boundRight <= boundLeft || boundBottom <= boundTop) return
        }
        val maskTop = element.maskTop
        val maskBottom = element.maskBottom
        val fadeStart = element.fadeStart
        val fadeEnd = element.fadeEnd
        if (maskTop != null && maskBottom != null && fadeStart != null && fadeEnd != null) {
            // CSS vertical mask on an ancestor: clip to the masked box and fade alpha out.
            val topY = transform.top + maskTop * transform.scale
            val bottomY = transform.top + maskBottom * transform.scale
            val fadeFromY = transform.top + fadeStart * transform.scale
            val fadeToY = transform.top + fadeEnd * transform.scale
            val clipLeft = maxOf(destination.left, boundLeft)
            val clipRight = minOf(destination.right, boundRight)
            val clipTop = maxOf(topY, boundTop)
            val clipBottom = minOf(bottomY, boundBottom)
            if (clipRight <= clipLeft || clipBottom <= clipTop) return
            val save = canvas.save()
            canvas.clipRect(boundLeft, boundTop, boundRight, boundBottom)
            canvas.clipRect(clipLeft, clipTop, clipRight, clipBottom)
            if (element.radius > 0f) {
                val radius = element.radius * transform.scale
                canvas.clipPath(Path().apply { addRoundRect(destination, radius, radius, Path.Direction.CW) })
            }
            val layer = canvas.saveLayer(RectF(clipLeft, clipTop, clipRight, clipBottom), null)
            canvas.drawBitmap(bitmap, source, destination, paint)
            if (fadeToY > fadeFromY) {
                val gradientPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = LinearGradient(
                        0f, fadeFromY, 0f, fadeToY,
                        intArrayOf(Color.WHITE, Color.TRANSPARENT),
                        floatArrayOf(0f, 1f),
                        Shader.TileMode.CLAMP,
                    )
                    xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
                }
                canvas.drawRect(destination.left, fadeFromY, destination.right, destination.bottom, gradientPaint)
            }
            canvas.restoreToCount(layer)
            canvas.restoreToCount(save)
            return
        }
        val save = canvas.save()
        canvas.clipRect(boundLeft, boundTop, boundRight, boundBottom)
        if (element.radius > 0f) {
            val radius = element.radius * transform.scale
            canvas.clipPath(Path().apply { addRoundRect(destination, radius, radius, Path.Direction.CW) })
        }
        canvas.drawBitmap(bitmap, source, destination, paint)
        canvas.restoreToCount(save)
    }
}

/**
 * Skia's PDF text path enables common/discretionary ligatures by default. Per-glyph placement
 * and PDF text extraction need the original character sequence: with `fi` ligature substitution
 * active, `getTextWidths("file")` folds `fi` into one glyph (advance for `i` becomes 0) while
 * single-character drawText calls still paint `f` and `i`, so `i` shares x with the next letter
 * and ToUnicode extraction breaks words (CSS Zen Garden 189/216).
 */
internal const val PDF_TEXT_NO_LIGATURES = "'liga' 0, 'clig' 0, 'dlig' 0, 'hlig' 0"

internal fun newPdfTextPaint(): Paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
    fontFeatureSettings = PDF_TEXT_NO_LIGATURES
}

/** Real selectable PDF text at the browser's own line-box coordinates. */
internal class StructuredTextOp(
    private val element: LayoutElement.Text,
    sourceWidth: Float,
    sourceHeight: Float,
    private val assets: AssetManager?,
    geometry: PageGeometry = PageGeometry.DEFAULT,
) : DrawOp {
    private val transform = structuredTransform(sourceWidth, sourceHeight, geometry)
    private val paint = newPdfTextPaint()
    override fun draw(canvas: Canvas) {
        val save = canvas.save()
        try {
            canvas.clipRect(transform.clip)
            // Always prefer the bundled non-variable CJK font: Roboto is a variable font that
            // Skia embeds as fragmented Type3 subsets (which also mis-shaped U+FFFD glyphs).
            // Missing bundled font for CJK must fail explicitly, never silently fall back.
            val bundled = VisualTextFont.regular(assets)
            val family = element.fontFamily
            if (bundled == null && (family.isEmpty() || family == "sans-serif") && VisualTextFont.needsDeduplicatedCjk(element.text)) {
                throw ContractException("Bundled visual text font is unavailable")
            }
            val style = (if (element.bold) Typeface.BOLD else Typeface.NORMAL) or
                (if (element.italic) Typeface.ITALIC else Typeface.NORMAL)
            paint.typeface = when (family) {
                "serif" -> Typeface.create(Typeface.SERIF, style)
                "monospace" -> Typeface.create(Typeface.MONOSPACE, style)
                else -> if (bundled != null) Typeface.create(bundled, style) else Typeface.create(Typeface.DEFAULT, style)
            }
            val parsedTextColor = Style.parseColor(element.color)
            paint.color = parsedTextColor
            paint.alpha = (Color.alpha(parsedTextColor) * element.opacity + 0.5f).toInt().coerceIn(0, 255)
            paint.letterSpacing = if (element.letterSpacing != 0f) element.letterSpacing / element.fontSize else 0f
            paint.textSize = element.fontSize * transform.scale
            paint.textScaleX = 1f
            // Unhinted outlines: hinted advances are integers at small text sizes (the v0.3.14
            // getTextWidths() fix failed for exactly this reason).
            paint.hinting = Paint.HINTING_OFF
            val metrics = paint.fontMetrics
            val line = transform.rect(element)
            // Keep long CSS-clipped labels (e.g. GitHub file/commit cells with text-overflow)
            // inside their own horizontal box so they cannot overprint the next column. Lines the
            // browser did NOT clip are left unclipped horizontally: the bundled fallback font is
            // wider than negative-tracked web fonts (MiniMax wordmark -0.04em), and clipping at the
            // browser box sliced the last glyph into a chevron.
            val horizontalLimit = if (element.clipX) {
                minOf(line.right + 2f * transform.scale, transform.clip.right)
            } else {
                transform.clip.right
            }
            canvas.clipRect(line.left, transform.clip.top, horizontalLimit, transform.clip.bottom)
            val baseline = line.centerY() - (metrics.ascent + metrics.descent) / 2f
            // Browser-measured line box width (source px -> pt): the run is fitted to it so a
            // narrower browser glyph (e.g. '1' at 0.445em vs 0.555em) cannot spill into the next run.
            val targetWidth = element.width * transform.scale
            val runWidth = drawWithExactGlyphPositions(canvas, element.text, line.left, baseline, paint, targetWidth)
            val drawnWidth = if (runWidth != null) {
                runWidth
            } else {
                canvas.drawText(element.text, line.left, baseline, paint)
                paint.measureText(element.text)
            }
            drawTextDecoration(canvas, element, line.left, baseline, drawnWidth, paint.textSize)
        } finally {
            canvas.restoreToCount(save)
        }
    }
}

/** Draws CSS underline / line-through for the run from the browser's decoration (`Text.textDecoration`). */
private fun drawTextDecoration(
    canvas: Canvas,
    element: LayoutElement.Text,
    left: Float,
    baseline: Float,
    width: Float,
    em: Float,
) {
    val decoration = element.textDecoration
    if (decoration.isEmpty() || width <= 0f || em <= 0f) return
    val color = Style.parseColor(element.textDecorationColor ?: element.color)
    val thickness = maxOf(em * 0.055f, 0.45f)
    val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        alpha = (Color.alpha(color) * element.opacity + 0.5f).toInt().coerceIn(0, 255)
        style = Paint.Style.FILL
    }
    val style = element.textDecorationStyle.ifEmpty { "solid" }
    if (decoration.split(" ").contains("line-through")) {
        val y = baseline - em * 0.30f
        drawTextDecorationSegment(canvas, left, width, y, thickness, style, linePaint)
    }
    if (decoration.split(" ").contains("underline")) {
        val y = baseline + em * 0.10f
        drawTextDecorationSegment(canvas, left, width, y, thickness, style, linePaint)
    }
}

private fun drawTextDecorationSegment(
    canvas: Canvas,
    left: Float,
    width: Float,
    y: Float,
    thickness: Float,
    style: String,
    paint: Paint,
) {
    val right = left + width
    when (style) {
        "dotted" -> {
            val dot = maxOf(thickness, 0.5f)
            val gap = maxOf(dot * 1.5f, 0.8f)
            val cy = y + thickness / 2f
            var x = left + dot / 2f
            while (x <= right) {
                canvas.drawCircle(x, cy, dot / 2f, paint)
                x += dot + gap
            }
        }
        "dashed" -> {
            val dash = maxOf(thickness * 2.6f, 1f)
            val gap = maxOf(thickness * 1.7f, 0.8f)
            var x = left
            while (x < right) {
                canvas.drawRect(x, y, minOf(x + dash, right), y + thickness, paint)
                x += dash + gap
            }
        }
        "double" -> {
            // Double decorations need their own total height: reusing the single-line thickness
            // made the two rules overlap into one solid line at normal body sizes (em <= 12pt).
            // Do not raise the shared `thickness` floor (it would thicken solid/dashed rules).
            val total = maxOf(thickness, 0.9f)
            val line = total / 3f
            canvas.drawRect(left, y, right, y + line, paint)
            canvas.drawRect(left, y + total - line, right, y + total, paint)
        }
        else -> canvas.drawRect(left, y, right, y + thickness, paint)
    }
}

/**
 * Skia's PDF backend embeds the bundled CFF font as one-glyph Type3 subsets and rounds each
 * glyph's advance to a whole PDF point when a string is drawn in one call. At 9-14px text that
 * rounding is 5-15% per glyph: CJK gets squeezed, digits grow, and a run spills past the browser
 * box into the next inline run (Ctrip "01-11回" and "2161人出游" collided).
 *
 * v0.3.14 already positioned every glyph at an absolute float x from Paint.getTextWidths(), but
 * that API returns hinted *integer* advances at the drawn size, so the bug survived. v0.3.16
 * measures the advances at [ADVANCE_MEASURE_SCALE]x and divides back (1/64 pt steps), then fits
 * the total advance to the browser's line-box width when it is within a sane ratio.
 * Complex scripts (RTL, combining marks, Indic/Arabic shaping, emoji) keep the single-run path
 * so HarfBuzz shaping stays intact.
 */
internal fun usesSimpleGlyphAdvances(text: String, paint: Paint? = null): Boolean {
    if (text.length < 2 || text.length > 512) return false
    for (ch in text) {
        val code = ch.code
        if (code < 0x20) return false
        if (ch.isSurrogate()) return false
        if (code in 0x0300..0x036F || code in 0x0590..0x08FF || code in 0x0900..0x0DFF ||
            code in 0x0E00..0x0E7F || code in 0x200B..0x200F || code in 0x202A..0x202E ||
            code in 0x2060..0x206F || code in 0xFE00..0xFE0F || code == 0xFEFF
        ) return false
        // The bundled CFF face has no glyph for some symbols (① ✓ ★ ⌘ …). Drawing those one by
        // one falls back per glyph while width measurement may use a different fallback advance,
        // so a missing glyph anywhere in the run keeps the single shaped drawText path.
        if (paint != null && ch != ' ' && !paint.hasGlyph(ch.code.toString())) return false
    }
    return true
}

private const val ADVANCE_MEASURE_SCALE = 64f
private const val MIN_FIT_RATIO = 0.6f
private const val MAX_FIT_RATIO = 1.7f

/** Per-character advances (pt) measured at [ADVANCE_MEASURE_SCALE]x so integer rounding is 1/64 pt. */
internal fun exactGlyphAdvances(text: String, paint: Paint): FloatArray? {
    val widths = FloatArray(text.length)
    val tracking = paint.letterSpacing * paint.textSize
    // Copy the whole paint so every property that affects glyph advances (fake bold, skew,
    // flags, typeface variation, feature settings…) is preserved; only tracking is zeroed while
    // measuring and added back per character below.
    val measurePaint = Paint(paint)
    try {
        measurePaint.letterSpacing = 0f
        measurePaint.textSize = paint.textSize * ADVANCE_MEASURE_SCALE
        val measured = measurePaint.getTextWidths(text, widths)
        if (measured <= 0) return null
    } finally {
        measurePaint.reset()
    }
    var total = 0f
    val minAdvance = paint.textSize * 0.08f
    for (index in widths.indices) {
        val advance = widths[index] / ADVANCE_MEASURE_SCALE + tracking
        if (!advance.isFinite() || advance < 0f) return null
        // A collapsed ligature/zero advance for a visible glyph means per-glyph drawText would
        // overprint neighbours (or hasGlyph fallback width disagrees); decline and shape the run.
        val ch = text[index]
        if (ch != ' ' && ch != '\u00A0' && (advance <= 0f || advance < minAdvance)) return null
        widths[index] = advance
        total += advance
    }
    if (total <= 0f) return null
    return widths
}

/**
 * Draws [text] one glyph at a time at absolute float positions. Returns the drawn advance width
 * in pt, or null when the text must go through the single-run shaped path.
 */
internal fun drawWithExactGlyphPositions(
    canvas: Canvas,
    text: String,
    left: Float,
    baseline: Float,
    paint: Paint,
    targetWidth: Float = 0f,
): Float? {
    if (!usesSimpleGlyphAdvances(text, paint)) return null
    val advances = exactGlyphAdvances(text, paint) ?: return null
    // Trailing spaces (including inline-gap spaces appended by the collector) are not part of
    // the browser's visible run box: fit only the visible glyphs and advance the spaces un-fitted.
    var visible = text.length
    while (visible > 0 && text[visible - 1] == ' ') visible--
    var total = 0f
    for (advance in advances) total += advance
    if (total <= 0f) return null
    var visibleTotal = 0f
    for (index in 0 until visible) visibleTotal += advances[index]
    if (visible == 0) return total
    val ratio = if (targetWidth > 0f) targetWidth / visibleTotal else 0f
    val fit = ratio in MIN_FIT_RATIO..MAX_FIT_RATIO
    var x = left
    for (index in text.indices) {
        // Trailing spaces are painted as real space glyphs (invisible) so the PDF text layer
        // keeps inline word boundaries; only the visible glyphs are width-fitted.
        canvas.drawText(text[index].toString(), x, baseline, paint)
        x += if (fit && index < visible) advances[index] * ratio else advances[index]
    }
    val fittedWidth = if (fit) targetWidth else visibleTotal
    var trailing = 0f
    for (index in visible until text.length) trailing += advances[index]
    return fittedWidth + trailing
}

internal object VisualTextFont {
    private const val ASSET = "blitzkrieg_text.otf"
    private val cachedByAssets = java.util.WeakHashMap<AssetManager, Typeface>()

    @Synchronized
    fun regular(assets: AssetManager?): Typeface? {
        if (assets == null) return null
        cachedByAssets[assets]?.let { return it }
        // Cache successful loads only: a bad AssetManager must never poison future callers.
        val loaded = runCatching { Typeface.createFromAsset(assets, ASSET) }.getOrNull() ?: return null
        cachedByAssets[assets] = loaded
        return loaded
    }

    fun needsDeduplicatedCjk(text: String): Boolean = text.any { char ->
        char.code in 0x3400..0x4DBF || char.code in 0x4E00..0x9FFF ||
            char.code in 0x3000..0x30FF || char.code in 0xFF00..0xFFEF
    }
}

internal class VisualTextOp(
    private val runs: List<VisualTextRun>,
    private val left: Float,
    private val top: Float,
    private val width: Float,
    private val height: Float,
    sourceWidth: Float,
    sourceHeight: Float,
    private val assets: AssetManager?,
) : DrawOp {
    private val scaleX = width / sourceWidth
    private val scaleY = height / sourceHeight
    private val paint = newPdfTextPaint().apply { color = Color.BLACK }

    override fun draw(canvas: Canvas) {
        val save = canvas.save()
        canvas.clipRect(left, top, left + width, top + height)
        runs.forEach { run ->
            val deduplicated = if (VisualTextFont.needsDeduplicatedCjk(run.text)) {
                VisualTextFont.regular(assets)
                    ?: throw ContractException("Bundled visual text font is unavailable")
            } else null
            paint.typeface = when {
                deduplicated != null -> Typeface.create(
                    deduplicated, if (run.bold) Typeface.BOLD else Typeface.NORMAL,
                )
                else -> if (run.bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            }
            paint.textSize = run.fontSize * scaleY
            paint.textScaleX = 1f
            val measured = paint.measureText(run.text)
            if (measured > 0f && measured.isFinite()) {
                // Match the browser line's advance width without changing the visible snapshot.
                paint.textScaleX = (run.width * scaleX / measured).coerceIn(0.01f, 100f)
            }
            val metrics = paint.fontMetrics
            val lineTop = top + run.y * scaleY
            val baseline = lineTop + run.height * scaleY / 2f - (metrics.ascent + metrics.descent) / 2f
            canvas.drawText(run.text, left + run.x * scaleX, baseline, paint)
        }
        canvas.restoreToCount(save)
    }
}

internal class TableRowOp(
    private val cells: List<StaticLayout>,
    private val x: Float,
    private val y: Float,
    private val width: Float,
    private val height: Float,
    private val header: Boolean,
    private val bottomLimit: Float = Float.MAX_VALUE,
) : DrawOp {
    override fun draw(canvas: Canvas) {
        if (cells.isEmpty()) return
        val bottom = minOf(y + height, bottomLimit)
        if (bottom <= y) return
        val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(203, 213, 225)
            style = Paint.Style.STROKE
            strokeWidth = 0.75f
        }
        val saveRow = canvas.save()
        canvas.clipRect(x, y, x + width, bottom)
        if (header) {
            canvas.drawRect(x, y, x + width, bottom, Paint().apply { color = Color.rgb(226, 232, 240) })
        }
        val columnWidth = width / cells.size
        cells.forEachIndexed { index, layout ->
            val left = x + index * columnWidth
            canvas.drawRect(left, y, left + columnWidth, bottom, border)
            val save = canvas.save()
            canvas.clipRect(left + 5, y + 4, left + columnWidth - 5, bottom - 4)
            canvas.translate(left + 7, y + 8)
            layout.draw(canvas)
            canvas.restoreToCount(save)
        }
        canvas.restoreToCount(saveRow)
    }
}

internal data class PreparedPage(
    val ops: List<DrawOp>,
    val estimatedBytes: Long,
    val links: List<PreparedLink> = emptyList(),
    val destinations: List<PreparedDestination> = emptyList(),
    val outlines: List<PreparedOutline> = emptyList(),
    val formFields: List<PreparedFormField> = emptyList(),
) {
    private val closed = AtomicBoolean(false)
    fun close() {
        if (!closed.compareAndSet(false, true)) return
        val bitmaps = Collections.newSetFromMap(IdentityHashMap<Bitmap, Boolean>())
        ops.filterIsInstance<ImageOp>().forEach { bitmaps += it.bitmap }
        ops.filterIsInstance<StructuredImageOp>().forEach { bitmaps += it.bitmap }
        bitmaps.forEach { if (!it.isRecycled) it.recycle() }
    }
}

internal data class PreparedChunk(val sourceIndex: Int, val pages: List<PreparedPage>) {
    val estimatedBytes: Long by lazy {
        val bitmaps = Collections.newSetFromMap(IdentityHashMap<Bitmap, Boolean>())
        pages.forEach { page ->
            page.ops.forEach { op ->
                when (op) {
                    is ImageOp -> bitmaps += op.bitmap
                    is StructuredImageOp -> bitmaps += op.bitmap
                    else -> Unit
                }
            }
        }
        bitmaps.sumOf { if (it.isRecycled) 0L else it.allocationByteCount.toLong() } +
            pages.sumOf { page ->
                val textChars = page.ops.filterIsInstance<TextSliceOp>().size.toLong() * 512L
                64_000L + textChars
            }
    }
    fun close() = pages.forEach { it.close() }
}
