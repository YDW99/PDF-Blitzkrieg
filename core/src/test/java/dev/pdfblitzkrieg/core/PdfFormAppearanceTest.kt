// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.RectF
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import java.io.File
import org.apache.pdfbox.cos.COSName as DesktopCOSName
import org.apache.pdfbox.pdmodel.PDDocument as DesktopPDDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Renders initial AcroForm /AP appearance with real Skia graphics (NATIVE mode) to verify glyph ink and transparency. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfFormAppearanceTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun initialTextAndDropdownAppearanceRenderVectorGlyphsPreservingDomBordersAndNoNeedAppearances() {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        val workDir = File(folder.root, "initial-ap-work").apply { check(mkdirs()) }
        val geometry = PageGeometry.DEFAULT
        val nativePdf = File(workDir, "native.pdf")
        val semanticPdf = File(workDir, "semantic.pdf")

        PDDocument().use { document ->
            val page = PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat()))
            document.addPage(page)
            PDPageContentStream(document, page).use { content ->
                content.setNonStrokingColor(0.902f, 0.824f, 0.710f)
                content.addRect(40f, geometry.pageHeight - 148f, 200f, 28f)
                content.addRect(40f, geometry.pageHeight - 206f, 120f, 26f)
                content.fill()
            }
            document.save(nativePdf)
        }

        val writtenPages = listOf(
            WrittenPage(
                links = emptyList(), destinations = emptyList(), outlines = emptyList(),
                formFields = listOf(
                    PreparedFormField("txt_cjk", "text", "中文张三99", emptyList(), "Name", RectF(40f, 120f, 240f, 148f), fontSizePt = 13f, colorHex = "#1a56db", align = "left"),
                    PreparedFormField("ddl_1", "dropdown", "大杯", listOf("中杯", "大杯"), "Size", RectF(40f, 180f, 160f, 206f), fontSizePt = 12f, colorHex = "#111111", align = "center"),
                ),
            ),
        )
        val res = PdfSemanticPostProcessor.process(
            nativePdf, semanticPdf, writtenPages, context, workDir, CancellationToken(), geometry,
        )
        assertEquals(2, res.formFields)

        DesktopPDDocument.load(semanticPdf).use { doc ->
            val acro = doc.documentCatalog.acroForm!!
            assertFalse("NeedAppearances must be false so viewers do not repaint fields with default boxes", acro.needAppearances)
            val fields = acro.fields.associateBy { it.partialName }
            for (name in listOf("txt_cjk", "ddl_1")) {
                val w = fields[name]!!.widgets[0]
                assertNotNull("widget must have explicit /AP normal appearance stream", w.normalAppearanceStream)
                assertNull("widget must not carry /MK highlight background", w.cosObject.getItem(DesktopCOSName.getPDFName("MK")))
                assertEquals(0f, w.borderStyle?.width ?: 0f, 0.001f)
            }

            val dpi = 144f
            val scale = dpi / 72f
            val rendererCls = Class.forName("org.apache.pdfbox.rendering.PDFRenderer")
            val imageTypeCls = Class.forName("org.apache.pdfbox.rendering.ImageType")
            val rgbType = imageTypeCls.enumConstants.first { (it as Enum<*>).name == "RGB" }
            val renderer = rendererCls.getConstructor(DesktopPDDocument::class.java).newInstance(doc)
            val img = rendererCls.getMethod(
                "renderImageWithDPI", Int::class.javaPrimitiveType, Float::class.javaPrimitiveType, imageTypeCls,
            ).invoke(renderer, 0, dpi, rgbType)!!
            val getRgb = img.javaClass.getMethod("getRGB", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType)
            fun isBeige(rgb: Int): Boolean {
                val r = (rgb shr 16) and 0xFF; val g = (rgb shr 8) and 0xFF; val b = rgb and 0xFF
                return r in 205..248 && g in 185..232 && b in 150..210
            }
            // Sample clean margin strips (1.5pt inside top/bottom borders, clear of CJK glyph strokes)
            // and far-right box interior away from the value string.
            val corners = listOf(42f to 121.5f, 238f to 121.5f, 42f to 146.5f, 238f to 146.5f, 220f to 134f, 237f to 134f, 42f to 181.5f, 157f to 181.5f, 155f to 193f)
            for ((xPt, yTopPt) in corners) {
                val rgb = getRgb.invoke(img, (xPt * scale).toInt(), (yTopPt * scale).toInt()) as Int
                assertTrue("corner ($xPt,$yTopPt) keeps underlying chrome background", isBeige(rgb))
            }
            for (box in listOf(intArrayOf(44, 121, 236, 147), intArrayOf(44, 181, 156, 205))) {
                var glyphPixels = 0
                for (py in (box[1] * scale).toInt() until (box[3] * scale).toInt()) {
                    for (px in (box[0] * scale).toInt() until (box[2] * scale).toInt()) {
                        val rgb = getRgb.invoke(img, px, py) as Int
                        if (!isBeige(rgb)) glyphPixels++
                    }
                }
                assertTrue("field region (${box.joinToString(",")}) rendered initial vector glyphs ($glyphPixels px)", glyphPixels > 15)
            }
        }
    }

    @Test fun compactReadonlySelectAppearanceUsesPixelUnitsAndKeepsTopAndLeftPadClear() {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        val workDir = File(folder.root, "compact-ap-work").apply { check(mkdirs()) }
        val geometry = PageGeometry.DEFAULT
        val nativePdf = File(workDir, "native.pdf")
        val semanticPdf = File(workDir, "semantic.pdf")
        PDDocument().use { document ->
            val page = PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat()))
            document.addPage(page)
            PDPageContentStream(document, page).use { content ->
                content.setNonStrokingColor(0.902f, 0.824f, 0.710f)
                content.addRect(40f, geometry.pageHeight - 93.6f, 66.6f, 13.6f)
                content.fill()
            }
            document.save(nativePdf)
        }
        val writtenPages = listOf(
            WrittenPage(
                links = emptyList(), destinations = emptyList(), outlines = emptyList(),
                formFields = listOf(
                    PreparedFormField("sort_sel", "text", "Priority", emptyList(), "Sort", RectF(40f, 80f, 106.6f, 93.6f), fontSizePt = 5.46f, colorHex = "#1D212F", align = "left"),
                ),
            ),
        )
        val res = PdfSemanticPostProcessor.process(nativePdf, semanticPdf, writtenPages, context, workDir, CancellationToken(), geometry)
        assertEquals(1, res.formFields)
        DesktopPDDocument.load(semanticPdf).use { doc ->
            val field = doc.documentCatalog.acroForm!!.fields.single()
            val widget = field.widgets[0]
            assertEquals(66.6f, widget.rectangle.width, 0.05f)
            assertEquals(13.6f, widget.rectangle.height, 0.05f)
            val dpi = 216f
            val scale = dpi / 72f
            val rendererCls = Class.forName("org.apache.pdfbox.rendering.PDFRenderer")
            val imageTypeCls = Class.forName("org.apache.pdfbox.rendering.ImageType")
            val rgbType = imageTypeCls.enumConstants.first { (it as Enum<*>).name == "RGB" }
            val renderer = rendererCls.getConstructor(DesktopPDDocument::class.java).newInstance(doc)
            val img = rendererCls.getMethod(
                "renderImageWithDPI", Int::class.javaPrimitiveType, Float::class.javaPrimitiveType, imageTypeCls,
            ).invoke(renderer, 0, dpi, rgbType)!!
            val getRgb = img.javaClass.getMethod("getRGB", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType)
            fun isBeige(rgb: Int): Boolean {
                val r = (rgb shr 16) and 0xFF; val g = (rgb shr 8) and 0xFF; val b = rgb and 0xFF
                return r in 205..248 && g in 185..232 && b in 150..210
            }
            // The old pt/px mix drew the glyph clipped at the top and only ~1.1pt from the left edge;
            // correct centering + padPx=3.33pt leaves clean beige strips inside the top/left edges.
            for (yPt in listOf(80.5f, 81.2f, 82.0f)) {
                for (xPt in listOf(45f, 55f, 65f, 80f, 95f)) {
                    val rgb = getRgb.invoke(img, (xPt * scale).toInt(), (yPt * scale).toInt()) as Int
                    assertTrue("top strip ($xPt,$yPt) must stay clear of clipped glyph ink", isBeige(rgb))
                }
            }
            for (xPt in listOf(40.5f, 41.2f, 42.0f)) {
                for (yPt in listOf(83f, 86f, 90f)) {
                    val rgb = getRgb.invoke(img, (xPt * scale).toInt(), (yPt * scale).toInt()) as Int
                    assertTrue("left strip ($xPt,$yPt) must keep the 3.33pt pad clear", isBeige(rgb))
                }
            }
            var inkPixels = 0
            for (py in (84f * scale).toInt() until (91f * scale).toInt()) {
                for (px in (43f * scale).toInt() until (105f * scale).toInt()) {
                    if (!isBeige(getRgb.invoke(img, px, py) as Int)) inkPixels++
                }
            }
            assertTrue("Priority glyph ink must be fully visible inside the widget ($inkPixels px)", inkPixels > 40)
        }
    }
}
