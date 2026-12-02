package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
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
