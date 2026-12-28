// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StructuredPagePreparerTest {
    private fun png(): Pair<Bitmap, ImageResource> {
        val bitmap = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.GREEN) }
        val encoded = ByteArrayOutputStream().use { output ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
            ImageResource("image/png", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP))
        }
        return bitmap to encoded
    }

    @Test fun structuredPageUsesIndependentOrderedDrawOperations() {
        val (source, resource) = png()
        val layout = Block.Layout(390f, 800f, listOf(
            LayoutElement.Rect(0f, 0f, 390f, 800f, fill = "#FFFFFFFF"),
            LayoutElement.Text("Plain selectable text", 12f, 20f, 180f, 24f, 18f, bold = true),
            LayoutElement.Image("img://icon", 220f, 20f, 24f, 24f, role = "icon", fit = "contain"),
            LayoutElement.Image("img://icon", 260f, 20f, 24f, 24f, role = "icon", fit = "contain"),
        ))
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(layout)), mapOf("img://icon" to resource),
        )
        val page = chunk.pages.single()
        try {
            assertEquals(4, page.ops.size)
            assertTrue(page.ops[0] is StructuredRectOp)
            assertTrue(page.ops[1] is StructuredTextOp)
            assertTrue(page.ops[2] is StructuredImageOp)
            assertTrue(page.ops[3] is StructuredImageOp)
            assertFalse("Structured mode must not create a legacy whole-page ImageOp", page.ops.any { it is ImageOp })
            val first = page.ops[2] as StructuredImageOp
            val second = page.ops[3] as StructuredImageOp
            assertSame("Repeated icons share one decode within a page", first.bitmap, second.bitmap)
            val output = Bitmap.createBitmap(
                PageGeometry.DEFAULT.pageWidth, PageGeometry.DEFAULT.pageHeight, Bitmap.Config.ARGB_8888,
            )
            try {
                val canvas = Canvas(output)
                page.ops.forEach { it.draw(canvas) }
                val shadow = shadowOf(canvas)
                assertEquals("Native decoration must emit a vector round-rect", 1,
                    shadow.roundRectPaintHistoryCount)
                assertEquals("Structured text must emit a real drawText operation", 1,
                    shadow.textHistoryCount)
                assertEquals("Plain selectable text", shadow.getDrawnTextEvent(0).text)
            } finally { output.recycle() }
        } finally {
            chunk.close()
            source.recycle()
        }
        assertTrue(firstBitmapRecycled(page))
    }

    @Test fun directStructuredCallerCannotBypassGeometryValidation() {
        val invalid = Block.Layout(390f, 800f, listOf(
            LayoutElement.Text("outside", 0f, 800f, 20f, 20f, 12f),
        ))
        var rejected = false
        try {
            PagePreparer(CancellationToken(), null).prepare(0, PageContent(listOf(invalid)), emptyMap())
        } catch (_: ContractException) { rejected = true }
        assertTrue(rejected)
    }

    @Test fun linksAndDestinationsUseTheSameAsymmetricGeometryAsVisibleElements() {
        val geometry = PageGeometry(margins = PageMargins(10f, 20f, 30f, 40f))
        val layout = Block.Layout(
            100f, 100f, emptyList(),
            links = listOf(LayoutLink(
                listOf(SourceRect(10f, 20f, 30f, 40f)),
                LayoutAction.Uri("https://example.test"), "geometry",
            )),
            destinations = listOf(LayoutDestination("target", 50f)),
        )
        val chunk = PagePreparer(CancellationToken(), null, geometry).prepare(
            0, PageContent(listOf(layout)), emptyMap(),
        )
        try {
            val page = chunk.pages.single()
            val fragment = page.links.single().fragments.single()
            assertEquals(93.5f, fragment.left, 0.001f)
            assertEquals(117f, fragment.top, 0.001f)
            assertEquals(254f, fragment.right, 0.001f)
            assertEquals(331f, fragment.bottom, 0.001f)
            assertEquals(277.5f, page.destinations.single().top, 0.001f)
            assertTrue(page.ops.isEmpty())
        } finally { chunk.close() }
    }

    private fun firstBitmapRecycled(page: PreparedPage): Boolean =
        page.ops.filterIsInstance<StructuredImageOp>().all { it.bitmap.isRecycled }

    @Test fun uniformScaleIsIndependentOfSliceHeight() {
        fun fragment(sourceHeight: Float): android.graphics.RectF {
            val layout = Block.Layout(
                390f, sourceHeight, emptyList(),
                links = listOf(LayoutLink(
                    listOf(SourceRect(10f, 10f, 30f, 20f)),
                    LayoutAction.Uri("https://example.test"),
                )),
            )
            val chunk = PagePreparer(CancellationToken(), null, PageGeometry.DEFAULT)
                .prepare(0, PageContent(listOf(layout)), emptyMap())
            return try { android.graphics.RectF(chunk.pages.single().links.single().fragments.single()) }
                finally { chunk.close() }
        }
        val shortSlice = fragment(200f)
        val tallSlice = fragment(2000f)
        assertEquals(shortSlice.left, tallSlice.left, 0.0001f)
        assertEquals(shortSlice.top, tallSlice.top, 0.0001f)
        assertEquals(shortSlice.bottom, tallSlice.bottom, 0.0001f)
    }

    @Test fun structuredTextDrawDoesNotHorizontallyStretchGlyphs() {
        val op = StructuredTextOp(
            LayoutElement.Text("Hello", 10f, 10f, 500f, 20f, 14f),
            390f, 600f, null, PageGeometry.DEFAULT,
        )
        val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
        try {
            op.draw(Canvas(bitmap))
            val field = op.javaClass.getDeclaredField("paint").apply { isAccessible = true }
            val paint = field.get(op) as android.graphics.Paint
            assertEquals(1f, paint.textScaleX, 0.0001f)
        } finally { bitmap.recycle() }
    }
}
