package dev.pdfblitzkrieg.core

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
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

internal data class PreparedPage(val ops: List<DrawOp>, val estimatedBytes: Long) {
    private val closed = AtomicBoolean(false)
    fun close() {
        if (!closed.compareAndSet(false, true)) return
        val bitmaps = Collections.newSetFromMap(IdentityHashMap<Bitmap, Boolean>())
        ops.filterIsInstance<ImageOp>().forEach { bitmaps += it.bitmap }
        bitmaps.forEach { if (!it.isRecycled) it.recycle() }
    }
}

internal data class PreparedChunk(val sourceIndex: Int, val pages: List<PreparedPage>) {
    val estimatedBytes: Long = pages.sumOf { it.estimatedBytes }
    fun close() = pages.forEach { it.close() }
}
