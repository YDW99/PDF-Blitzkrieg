// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import kotlin.math.floor

/**
 * v0.3.16 D1 contract: per-glyph placement either gets real fractional advances from Skia and
 * positions every glyph at its own float x (fitted to the browser box), or — when the graphics
 * backend exposes no widths at all — declines so the caller keeps the single-run shaped path.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GlyphAdvanceBehaviourTest {
    private fun paint(size: Float) = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
        textSize = size
        textScaleX = 1f
        hinting = Paint.HINTING_OFF
    }

    @Test fun perGlyphPlacementUsesFractionalAdvancesOrFallsBackCleanly() {
        val text = "¥268"
        val p = paint(14.5f)
        val advances = exactGlyphAdvances(text, p)
        val bitmap = Bitmap.createBitmap(300, 100, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            if (advances == null) {
                // Robolectric's legacy ShadowPaint reports zero widths: the op must fall back.
                assertEquals(null, drawWithExactGlyphPositions(canvas, text, 20f, 40f, p, 42f))
                assertEquals(0, shadowOf(canvas).textHistoryCount)
                return
            }
            assertEquals(4, advances.size)
            val natural = advances.sum()
            assertEquals(p.measureText(text), natural, 0.05f)
            assertTrue("advances must keep sub-point precision", advances.any { it != floor(it) })
            val target = natural * 1.05f
            val drawn = drawWithExactGlyphPositions(canvas, text, 20f, 40f, p, target)
            assertEquals(target, drawn!!, 0.01f)
            val shadow = shadowOf(canvas)
            assertEquals(4, shadow.textHistoryCount)
            var expectedX = 20f
            for (index in 0 until 4) {
                val event = shadow.getDrawnTextEvent(index)
                assertEquals(expectedX, event.x, 0.01f)
                assertEquals(40f, event.y, 0.01f)
                expectedX += advances[index] * 1.05f
            }
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun shapedScriptsAndWideRatiosAreLeftToTheSingleRunPath() {
        val p = paint(14.5f)
        val bitmap = Bitmap.createBitmap(300, 100, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            // Arabic + combining marks + emoji keep HarfBuzz shaping.
            assertEquals(null, drawWithExactGlyphPositions(canvas, "مرحبا", 20f, 40f, p, 30f))
            assertEquals(null, drawWithExactGlyphPositions(canvas, "e\u0301x", 20f, 40f, p, 30f))
            assertEquals(null, drawWithExactGlyphPositions(canvas, "😀😀", 20f, 40f, p, 30f))
            assertEquals(0, shadowOf(canvas).textHistoryCount)
        } finally {
            bitmap.recycle()
        }
    }
}