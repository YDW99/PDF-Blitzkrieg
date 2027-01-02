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
        // Both slices fit within contentHeight at contentWidth / sourceWidth (INV-4 unchanged).
        val shortSlice = fragment(200f)
        val tallSlice = fragment(500f)
        assertEquals(shortSlice.left, tallSlice.left, 0.0001f)
        assertEquals(shortSlice.top, tallSlice.top, 0.0001f)
        assertEquals(shortSlice.bottom, tallSlice.bottom, 0.0001f)
    }

    @Test fun normalSlicesKeepOneConstantWidthScaleAndLeftEdge() {
        val geometry = PageGeometry.DEFAULT
        val normal = structuredTransform(390f, 583f, geometry)
        val expectedScale = geometry.contentWidth / 390f
        assertEquals(expectedScale, normal.scale, 0.00001f)
        assertEquals(geometry.contentLeft, normal.left, 0.0001f)
        // A legacy/external slice beyond the 0.2% tolerance still scales down instead of clipping.
        val legacy = structuredTransform(390f, 620f, geometry)
        assertEquals(geometry.contentHeight / 620f, legacy.scale, 0.00001f)
        assertTrue(legacy.scale < expectedScale)
    }

    @Test fun overTallSliceScalesDownUniformlyWithoutBottomClipping() {
        val geometry = PageGeometry.DEFAULT
        val sourceWidth = 390f
        val sourceHeight = 2000f
        val layout = Block.Layout(
            sourceWidth, sourceHeight,
            listOf(
                LayoutElement.Rect(0f, 10f, 100f, 20f, fill = "#00FF00"),
                LayoutElement.Rect(0f, 1950f, 100f, 40f, fill = "#FF0000"),
                LayoutElement.Text("Bottom", 10f, 1955f, 40f, 20f, 14f),
            ),
            links = listOf(LayoutLink(
                listOf(SourceRect(10f, 1955f, 80f, 20f)),
                LayoutAction.Uri("https://example.test/bottom"),
            )),
            headings = listOf(LayoutHeading(2, "Bottom heading", 1955f)),
            formFields = listOf(LayoutFormField(
                "bottom_field", "text", "v", emptyList(), SourceRect(10f, 1955f, 80f, 20f),
            )),
        )
        val transform = structuredTransform(sourceWidth, sourceHeight, geometry)
        assertEquals(geometry.contentHeight / sourceHeight, transform.scale, 0.00001f)
        assertTrue(sourceHeight * transform.scale <= geometry.contentHeight + 0.01f)
        assertEquals(geometry.contentTop + sourceHeight * transform.scale, transform.clip.bottom, 0.01f)
        assertTrue(transform.clip.bottom <= geometry.contentBottom + 0.01f)

        val chunk = PagePreparer(CancellationToken(), null, geometry).prepare(
            0, PageContent(listOf(layout)), emptyMap(),
        )
        try {
            val page = chunk.pages.single()
            val fragment = page.links.single().fragments.single()
            val expectedBottom = transform.top + 1975f * transform.scale
            assertEquals(expectedBottom, fragment.bottom, 0.01f)
            assertTrue("Bottom link must not be clipped off: ${fragment.bottom}", fragment.bottom <= geometry.contentBottom)
            assertEquals(expectedBottom, page.formFields.single().rect.bottom, 0.01f)
            assertEquals(transform.top + 1955f * transform.scale, page.outlines.single().top, 0.01f)

            val bitmap = Bitmap.createBitmap(geometry.pageWidth, geometry.pageHeight, Bitmap.Config.ARGB_8888)
            try {
                val canvas = Canvas(bitmap)
                page.ops.forEach { it.draw(canvas) }
                val shadow = shadowOf(canvas)
                assertEquals(2, shadow.roundRectPaintHistoryCount)
                val topRect = shadow.getDrawnRoundRect(0)
                val bottomRect = shadow.getDrawnRoundRect(1)
                assertEquals(Color.rgb(0, 255, 0), topRect.paint.color)
                assertEquals(Color.RED, bottomRect.paint.color)
                assertEquals(transform.left, bottomRect.left, 0.01f)
                assertEquals(transform.left + 100f * transform.scale, bottomRect.right, 0.01f)
                assertEquals(transform.top + 1950f * transform.scale, bottomRect.top, 0.01f)
                assertEquals(transform.top + 1990f * transform.scale, bottomRect.bottom, 0.01f)
                assertTrue("Over-tall slice bottom content must be inside clip, not silently clipped",
                    bottomRect.bottom <= transform.clip.bottom + 0.01f)
            } finally { bitmap.recycle() }
        } finally { chunk.close() }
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
