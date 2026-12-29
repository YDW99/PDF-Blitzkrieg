// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.util.Base64
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PagePreparerEdgeTest {
    private fun pngResource(width: Int, height: Int): Pair<Bitmap, ImageResource> {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLUE) }
        val bytes = ByteArrayOutputStream().use { out ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
        return bitmap to ImageResource("image/png", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    @Test fun linkFragmentsAndDestinationsAreClippedToVisibleContentTransform() {
        // Non-over-tall slice: INV-4 scale = contentWidth / sourceWidth keeps transform.clip within contentBottom.
        val layout = Block.Layout(
            sourceWidth = 390f, sourceHeight = 500f, elements = emptyList(),
            links = listOf(
                // Sub-0.5pt sliver after clipping to sourceHeight/transform.clip: must be dropped.
                LayoutLink(listOf(SourceRect(10f, 499.8f, 40f, 20f)), LayoutAction.Uri("https://example.test/off"), "off"),
                // Fully visible: kept inside transform.clip.
                LayoutLink(listOf(SourceRect(10f, 200f, 40f, 40f)), LayoutAction.Uri("https://example.test/part"), "part"),
            ),
            destinations = listOf(LayoutDestination("low", 500f)),
        )
        val geometry = PageGeometry.DEFAULT
        val chunk = PagePreparer(CancellationToken(), null, geometry).prepare(
            0, PageContent(listOf(layout)), emptyMap(),
        )
        try {
            val page = chunk.pages.single()
            assertEquals(1, page.links.size)
            assertEquals("https://example.test/part", (page.links[0].action as LayoutAction.Uri).uri)
            val transformTop = geometry.contentTop
            val scale = geometry.contentWidth / layout.sourceWidth
            val clipBottom = minOf(geometry.contentBottom, transformTop + layout.sourceHeight * scale)
            val fragment = page.links[0].fragments.single()
            assertTrue(fragment.top < fragment.bottom && fragment.bottom <= clipBottom + 0.01f)
            assertEquals(clipBottom, page.destinations.single().top, 0.01f)
        } finally { chunk.close() }
    }

    @Test fun tallTableRowWithRepeatedHeaderNeverOverflowsContentBottom() {
        val header = listOf("Col A", "Col B")
        val tallCell = List(55) { "row line $it with enough text to lay out" }.joinToString("\n")
        val rows = listOf(header, listOf(tallCell, tallCell), listOf("tail-a", "tail-b"))
        val chunk = PagePreparer(CancellationToken(), null, PageGeometry.DEFAULT).prepare(
            0, PageContent(listOf(Block.Table(rows, true))), emptyMap(),
        )
        try {
            assertTrue(chunk.pages.size >= 2)
            val bottom = PageGeometry.DEFAULT.contentBottom
            chunk.pages.forEach { page ->
                page.ops.filterIsInstance<TableRowOp>().forEach { op ->
                    val yField = op.javaClass.getDeclaredField("y").apply { isAccessible = true }
                    val heightField = op.javaClass.getDeclaredField("height").apply { isAccessible = true }
                    val top = yField.getFloat(op)
                    val height = heightField.getFloat(op)
                    assertTrue("Row bottom ${top + height} must not exceed $bottom", top + height <= bottom + 0.01f)
                }
            }
        } finally { chunk.close() }
    }

    @Test fun destinationOnlySlicesAreNotCollapsedOrDropped() {
        val first = Block.Layout(
            390f, 800f, listOf(LayoutElement.Text("First", 10f, 10f, 80f, 20f, 14f)),
        )
        val second = Block.Layout(
            390f, 800f, emptyList(),
            destinations = listOf(LayoutDestination("end", 50f)),
        )
        val third = Block.Layout(
            390f, 800f, emptyList(),
            destinations = listOf(LayoutDestination("end2", 60f)),
        )
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(first, second, third)), emptyMap(),
        )
        try {
            assertEquals(3, chunk.pages.size)
            assertEquals(listOf("end"), chunk.pages[1].destinations.map { it.id })
            assertEquals(listOf("end2"), chunk.pages[2].destinations.map { it.id })
        } finally { chunk.close() }
    }

    @Test fun crlfWrappedBase64DecodesAndOversizedDirectBase64RejectedBeforeDecode() {
        val (bitmap, resource) = pngResource(32, 32)
        bitmap.recycle()
        val wrapped = StringBuilder()
        resource.data.chunked(76).forEach { wrapped.append(it).append("\r\n") }
        val crlfResource = resource.copy(data = wrapped.toString())
        val block = Block.Image("img://crlf", 100)
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(block)), mapOf("img://crlf" to crlfResource),
        )
        try {
            assertTrue(chunk.estimatedBytes > 0L)
        } finally { chunk.close() }

        val hugeData = java.util.Base64.getEncoder().encodeToString(ByteArray((5 * 1024 * 1024) + 10))
        val hugeBlock = Block.Image("img://huge", 100)
        try {
            PagePreparer(CancellationToken(), null).prepare(
                0, PageContent(listOf(hugeBlock)),
                mapOf("img://huge" to ImageResource("image/png", hugeData)),
            )
            fail("Oversized direct Base64 must be rejected before decode")
        } catch (_: ImageLimitException) { }
    }

    @Test fun estimatedChunkBytesReflectsDecodedBitmapFootprint() {
        val (bitmap, resource) = pngResource(800, 800)
        bitmap.recycle()
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(Block.Image("img://big", 800))), mapOf("img://big" to resource),
        )
        try {
            assertTrue("Estimated bytes ${chunk.estimatedBytes} should reflect bitmap allocation",
                chunk.estimatedBytes >= 2_000_000L)
        } finally { chunk.close() }
    }

    @Test fun structuredCjkWithoutBundledFontFailsWhileEnglishStillDraws() {
        val cjkOp = StructuredTextOp(
            LayoutElement.Text("中文文本", 10f, 10f, 100f, 20f, 14f),
            390f, 800f, null, PageGeometry.DEFAULT,
        )
        val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
        try {
            try {
                cjkOp.draw(Canvas(bitmap))
                fail("CJK draw without bundled font must fail")
            } catch (_: ContractException) { }

            val englishOp = StructuredTextOp(
                LayoutElement.Text("English only", 10f, 40f, 100f, 20f, 14f),
                390f, 800f, null, PageGeometry.DEFAULT,
            )
            englishOp.draw(Canvas(bitmap))
        } finally { bitmap.recycle() }
    }
}
