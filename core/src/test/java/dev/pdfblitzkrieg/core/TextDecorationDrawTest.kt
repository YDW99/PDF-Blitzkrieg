// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** v0.3.16: native draw ops paint CSS underline / line-through as vector rules under/through the text. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TextDecorationDrawTest {
    private fun render(decoration: String, decorationColor: String? = null) {
        val op = StructuredTextOp(
            LayoutElement.Text(
                "¥268", 10f, 10f, 60f, 18f, 12f, bold = false, italic = false, color = "#FF666666",
                textDecoration = decoration, textDecorationColor = decorationColor,
            ),
            390f, 600f, null, PageGeometry.DEFAULT,
        )
        val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
        try {
            val canvas = android.graphics.Canvas(bitmap)
            op.draw(canvas)
            val shadow = shadowOf(canvas)
            val baseline = if (shadow.textHistoryCount > 0) shadow.getDrawnTextEvent(0).y else Float.NaN
            val rectCount = shadow.rectPaintHistoryCount
            if (decoration.isEmpty()) {
                assertEquals("plain text must not paint decoration rules", 0, rectCount)
                return
            }
            assertTrue("decoration must paint at least one rule (rects=$rectCount)", rectCount >= 1)
            if (decoration.contains("line-through")) {
                val event = shadow.getDrawnRect(0)
                assertTrue("strike line sits above the baseline", event.bottom <= baseline + 0.01f)
                assertEquals(Color.parseColor(decorationColor ?: "#FF666666"), event.paint.color)
            }
            if (decoration.contains("underline")) {
                val underline = shadow.getDrawnRect(rectCount - 1)
                assertTrue("underline sits below the baseline", underline.top >= baseline - 0.01f)
            }
            if (decoration.contains("line-through") && decoration.contains("underline")) {
                assertEquals(2, rectCount)
            }
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun plainStructuredTextDrawsNoDecorationRule() = render("")

    @Test fun lineThroughDrawsOneRuleWithExplicitColor() = render("line-through", "#FFFF0000")

    @Test fun underlineDrawsOneRuleBelowTheBaseline() = render("underline")

    @Test fun combinedDecorationDrawsStrikeAndUnderline() = render("line-through underline")

    @Test fun halfOpacityDecorationAlphaMatchesGlyphAlphaAndKeepsIndependentColor() {
        fun draw(text: LayoutElement.Text): Pair<Int, List<android.graphics.Paint>> {
            val op = StructuredTextOp(text, 390f, 600f, null, PageGeometry.DEFAULT)
            val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
            try {
                val canvas = android.graphics.Canvas(bitmap)
                op.draw(canvas)
                val field = op.javaClass.getDeclaredField("paint").apply { isAccessible = true }
                val glyphAlpha = (field.get(op) as android.graphics.Paint).alpha
                val shadow = shadowOf(canvas)
                val rects = (0 until shadow.rectPaintHistoryCount).map { shadow.getDrawnRect(it).paint }
                return Pair(glyphAlpha, rects)
            } finally {
                bitmap.recycle()
            }
        }

        for (decoration in listOf("underline", "line-through")) {
            val (glyphAlpha, rects) = draw(
                LayoutElement.Text(
                    "Half opacity", 10f, 10f, 120f, 20f, 14f,
                    color = "#336699", textDecoration = decoration,
                    opacity = 0.5f,
                ),
            )
            assertEquals("half opacity glyph alpha", 128, glyphAlpha)
            assertEquals(1, rects.size)
            assertEquals("decoration alpha must match glyph alpha at opacity=0.5", glyphAlpha, rects[0].alpha)
            assertEquals(0x33, Color.red(rects[0].color))
            assertEquals(0x66, Color.green(rects[0].color))
            assertEquals(0x99, Color.blue(rects[0].color))

            val (opaqueGlyphAlpha, opaqueRects) = draw(
                LayoutElement.Text(
                    "Opaque", 10f, 10f, 120f, 20f, 14f,
                    color = "#336699", textDecoration = decoration, opacity = 1f,
                ),
            )
            assertEquals(255, opaqueGlyphAlpha)
            assertEquals(255, opaqueRects.single().alpha)
        }

        val (mixedGlyphAlpha, mixedRects) = draw(
            LayoutElement.Text(
                "Independent color", 10f, 10f, 120f, 20f, 14f,
                color = "#336699", textDecoration = "line-through underline",
                textDecorationColor = "#80FF0000", opacity = 0.5f,
            ),
        )
        assertEquals(128, mixedGlyphAlpha)
        assertEquals(2, mixedRects.size)
        // #80 alpha=128 -> 128 * 0.5 + 0.5 = 64, half of glyph alpha 128.
        for (paint in mixedRects) {
            assertEquals(64, paint.alpha)
            assertEquals(255, Color.red(paint.color))
            assertEquals(0, Color.green(paint.color))
            assertEquals(0, Color.blue(paint.color))
            assertTrue(kotlin.math.abs(paint.alpha - mixedGlyphAlpha / 2f) <= 1f)
        }
    }
}