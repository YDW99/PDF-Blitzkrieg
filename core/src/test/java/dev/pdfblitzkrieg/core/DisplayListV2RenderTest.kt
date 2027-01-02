// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.Base64
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DisplayListV2RenderTest {

    @Test fun rectOpacityMultipliesFillAndStrokeAlpha() {
        val (opaqueAlpha, opaqueRed) = drawRectAlpha(1f)
        val (halfAlpha, halfRed) = drawRectAlpha(0.5f)
        assertEquals(255, opaqueAlpha)
        assertEquals(255, opaqueRed)
        assertTrue("Expected half alpha, got $halfAlpha", halfAlpha in 120..135)
        assertEquals(255, halfRed)
    }

    private fun drawRectAlpha(opacity: Float): Pair<Int, Int> {
        val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            val op = StructuredRectOp(
                LayoutElement.Rect(x = 0f, y = 0f, width = 200f, height = 200f, fill = "#FF0000", opacity = opacity),
                390f, 800f, PageGeometry.DEFAULT,
            )
            op.draw(canvas)
            val shadow = org.robolectric.Shadows.shadowOf(canvas)
            assertEquals(1, shadow.roundRectPaintHistoryCount)
            val event = shadow.getDrawnRoundRect(0)
            return Pair(event.paint.alpha, Color.red(event.paint.color))
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun textOpacityAndLetterSpacingAppliedToPaintAndAdvances() {
        val text = LayoutElement.Text(
            text = "Hello", x = 10f, y = 10f, width = 150f, height = 24f, fontSize = 14f,
            opacity = 0.5f, letterSpacing = 2f,
        )
        val op = StructuredTextOp(text, 390f, 800f, null, PageGeometry.DEFAULT)
        val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
        try {
            op.draw(Canvas(bitmap))
            val field = op.javaClass.getDeclaredField("paint").apply { isAccessible = true }
            val paint = field.get(op) as Paint
            assertTrue("Expected text alpha ~128, got ${paint.alpha}", paint.alpha in 120..135)
            assertEquals(2f / 14f, paint.letterSpacing, 0.0001f)
            val advances = exactGlyphAdvances("abcd", paint)
            val noTrackingPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
                typeface = paint.typeface
                hinting = paint.hinting
                textScaleX = paint.textScaleX
                textSize = paint.textSize
                letterSpacing = 0f
            }
            val baseAdvances = exactGlyphAdvances("abcd", noTrackingPaint)
            if (advances != null && baseAdvances != null) {
                assertEquals((2f / 14f) * paint.textSize, advances[0] - baseAdvances[0], 0.05f)
            } else {
                assertTrue(advances == null || advances.all { it.isFinite() && it > 0f })
            }
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun underlayTextIsDrawnBeforeRasterImageEvenWhenListedAfterIt() {
        val bmp = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.GREEN) }
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        val pngBase64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)

        val layout = Block.Layout(
            sourceWidth = 390f, sourceHeight = 800f,
            elements = listOf(
                LayoutElement.Image("img://bg", x = 0f, y = 0f, width = 390f, height = 800f, role = "raster", fit = "fill"),
                LayoutElement.Text("Searchable underlay", 20f, 40f, 200f, 22f, 14f, underlayText = true),
                LayoutElement.Text("Visible top text", 20f, 80f, 200f, 22f, 14f),
            ),
        )
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(layout)), mapOf("img://bg" to ImageResource("image/png", pngBase64)),
        )
        try {
            val ops = chunk.pages.single().ops
            assertEquals(3, ops.size)
            assertTrue("Underlay text must be drawn first: ${ops.map { it.javaClass.simpleName }}", ops[0] is StructuredTextOp)
            assertTrue("Raster image must cover underlay text", ops[1] is StructuredImageOp)
            assertTrue("Normal overlay text stays on top", ops[2] is StructuredTextOp)
            val elementField = ops[0].javaClass.getDeclaredField("element").apply { isAccessible = true }
            assertEquals("Searchable underlay", (elementField.get(ops[0]) as LayoutElement.Text).text)
        } finally {
            chunk.close()
        }
    }
}
