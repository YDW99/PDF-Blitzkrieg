package dev.pdfblitzkrieg.core

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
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

private data class StructuredTransform(
    val left: Float,
    val top: Float,
    val scale: Float,
    val clip: RectF,
)

private fun structuredTransform(
    sourceWidth: Float,
    sourceHeight: Float,
    geometry: PageGeometry,
): StructuredTransform {
    val scale = minOf(geometry.contentWidth / sourceWidth, geometry.contentHeight / sourceHeight)
    val width = sourceWidth * scale
    val height = sourceHeight * scale
    val left = geometry.contentLeft + (geometry.contentWidth - width) / 2f
    val top = geometry.contentTop
    return StructuredTransform(left, top, scale, RectF(left, top, left + width, top + height))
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

/** Link geometry is metadata only: it never becomes a DrawOp or a visible PDF appearance. */
internal fun prepareStructuredLinkMetadata(
    layout: Block.Layout,
    geometry: PageGeometry = PageGeometry.DEFAULT,
): Pair<List<PreparedLink>, List<PreparedDestination>> {
    val transform = structuredTransform(layout.sourceWidth, layout.sourceHeight, geometry)
    fun clip(source: SourceRect): RectF {
        val sourceLeft = maxOf(0f, source.x)
        val sourceTop = maxOf(0f, source.y)
        val sourceRight = minOf(layout.sourceWidth, source.x + source.width)
        val sourceBottom = minOf(layout.sourceHeight, source.y + source.height)
        return RectF(
            transform.left + sourceLeft * transform.scale,
            transform.top + sourceTop * transform.scale,
            transform.left + sourceRight * transform.scale,
            transform.top + sourceBottom * transform.scale,
        )
    }
    val links = layout.links.map { link ->
        PreparedLink(link.fragments.map(::clip), link.action, link.description)
    }
    val destinations = layout.destinations.map { destination ->
        PreparedDestination(destination.id, transform.top + destination.y * transform.scale)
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
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.color = Style.parseColor(color)
                style = Paint.Style.FILL
            }
            canvas.drawRoundRect(destination, radius, radius, paint)
        }
        if (element.stroke != null && element.strokeWidth > 0f) {
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Style.parseColor(element.stroke)
                style = Paint.Style.STROKE
                strokeWidth = element.strokeWidth * transform.scale
            }
            canvas.drawRoundRect(destination, radius, radius, paint)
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
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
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
        val save = canvas.save()
        canvas.clipRect(transform.clip)
        if (element.radius > 0f) {
            val radius = element.radius * transform.scale
            canvas.clipPath(Path().apply { addRoundRect(destination, radius, radius, Path.Direction.CW) })
        }
        canvas.drawBitmap(bitmap, source, destination, paint)
        canvas.restoreToCount(save)
    }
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
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    override fun draw(canvas: Canvas) {
        val save = canvas.save()
        canvas.clipRect(transform.clip)
        val bundled = if (VisualTextFont.needsDeduplicatedCjk(element.text)) {
            VisualTextFont.regular(assets) ?: throw ContractException("Bundled visual text font is unavailable")
        } else null
        val style = (if (element.bold) Typeface.BOLD else Typeface.NORMAL) or
            (if (element.italic) Typeface.ITALIC else Typeface.NORMAL)
        paint.typeface = Typeface.create(bundled ?: Typeface.DEFAULT, style)
        paint.color = Style.parseColor(element.color)
        paint.textSize = element.fontSize * transform.scale
        paint.textScaleX = 1f
        val measured = paint.measureText(element.text)
        if (measured > 0f && measured.isFinite()) {
            paint.textScaleX = (element.width * transform.scale / measured).coerceIn(0.01f, 100f)
        }
        val metrics = paint.fontMetrics
        val line = transform.rect(element)
        val baseline = line.centerY() - (metrics.ascent + metrics.descent) / 2f
        canvas.drawText(element.text, line.left, baseline, paint)
        canvas.restoreToCount(save)
    }
}

internal object VisualTextFont {
    private const val ASSET = "blitzkrieg_text.otf"
    @Volatile private var cached: Typeface? = null
    @Volatile private var attempted = false

    @Synchronized
    fun regular(assets: AssetManager?): Typeface? {
        if (assets == null) return null
        if (!attempted) {
            attempted = true
            cached = runCatching { Typeface.createFromAsset(assets, ASSET) }.getOrNull()
        }
        return cached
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
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply { color = Color.BLACK }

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
) : DrawOp {
    override fun draw(canvas: Canvas) {
        val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(203, 213, 225)
            style = Paint.Style.STROKE
            strokeWidth = 0.75f
        }
        if (header) {
            canvas.drawRect(x, y, x + width, y + height, Paint().apply { color = Color.rgb(226, 232, 240) })
        }
        val columnWidth = width / cells.size
        cells.forEachIndexed { index, layout ->
            val left = x + index * columnWidth
            canvas.drawRect(left, y, left + columnWidth, y + height, border)
            val save = canvas.save()
            canvas.clipRect(left + 5, y + 4, left + columnWidth - 5, y + height - 4)
            canvas.translate(left + 7, y + 8)
            layout.draw(canvas)
            canvas.restoreToCount(save)
        }
    }
}

internal data class PreparedPage(
    val ops: List<DrawOp>,
    val estimatedBytes: Long,
    val links: List<PreparedLink> = emptyList(),
    val destinations: List<PreparedDestination> = emptyList(),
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
    val estimatedBytes: Long = pages.sumOf { it.estimatedBytes }
    fun close() = pages.forEach { it.close() }
}
