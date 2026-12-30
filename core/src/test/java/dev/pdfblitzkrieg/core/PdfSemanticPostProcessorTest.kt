// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.RectF
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import java.io.File
import org.apache.pdfbox.cos.COSName as DesktopCOSName
import org.apache.pdfbox.pdmodel.PDDocument as DesktopPDDocument
import org.apache.pdfbox.pdmodel.interactive.form.PDCheckBox as DesktopCheckBox
import org.apache.pdfbox.pdmodel.interactive.form.PDComboBox as DesktopComboBox
import org.apache.pdfbox.pdmodel.interactive.form.PDTextField as DesktopTextField
import org.apache.pdfbox.text.PDFTextStripper as DesktopTextStripper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PdfSemanticPostProcessorTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun chainedLinkAndSemanticPostProcessorsVerifiedByIndependentDesktopPdfBox() {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        val workDir = File(folder.root, "private-work").apply { check(mkdirs()) }
        val geometry = PageGeometry.DEFAULT
        val nativePdf = File(workDir, "native.pdf")
        val linkedPdf = File(workDir, "linked.pdf")
        val semanticPdf = File(workDir, "semantic.pdf")

        PDDocument().use { document ->
            repeat(3) { index ->
                val page = PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat()))
                document.addPage(page)
                PDPageContentStream(document, page).use { content ->
                    content.beginText()
                    content.setFont(PDType1Font.HELVETICA, 12f)
                    content.newLineAtOffset(40f, geometry.pageHeight - 50f)
                    content.showText("Native page ${index + 1} text")
                    content.endText()
                }
            }
            document.save(nativePdf)
        }

        val writtenPages = listOf(
            WrittenPage(
                links = listOf(PreparedLink(
                    listOf(RectF(40f, 80f, 140f, 98f)), LayoutAction.Uri("https://example.test/doc"), "Example link",
                )),
                destinations = emptyList(),
                outlines = listOf(
                    PreparedOutline(1, "Chapter A", 70f),
                    PreparedOutline(2, "Section A1", 110f),
                    PreparedOutline(1, "Chapter B", 500f),
                ),
                formFields = listOf(
                    PreparedFormField("full_name", "text", "张三", emptyList(), "Full name", RectF(40f, 120f, 240f, 144f)),
                ),
            ),
            WrittenPage(
                links = emptyList(),
                destinations = listOf(PreparedDestination("sec-b", 60f)),
                outlines = listOf(PreparedOutline(1, "Chapter C", 40f)),
                formFields = listOf(
                    PreparedFormField("agree", "checkbox", "true", emptyList(), "Agree", RectF(40f, 160f, 60f, 180f)),
                    PreparedFormField("agree_no", "checkbox", "false", emptyList(), "Decline", RectF(80f, 160f, 100f, 180f)),
                    PreparedFormField("color", "dropdown", "green", listOf("red", "green", "blue"), "Color", RectF(40f, 200f, 160f, 224f)),
                ),
            ),
            WrittenPage(
                links = emptyList(),
                destinations = emptyList(),
                outlines = emptyList(),
                formFields = listOf(
                    PreparedFormField("size", "radio", "L", listOf("S", "L", "XL"), "Size", RectF(40f, 240f, 60f, 260f)),
                ),
            ),
        )

        val linkResult = PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, writtenPages, context, workDir, CancellationToken(), geometry,
        )
        assertEquals(1, linkResult.annotations)

        val semResult = PdfSemanticPostProcessor.process(
            linkedPdf, semanticPdf, writtenPages, context, workDir, CancellationToken(), geometry,
        )
        assertEquals(4, semResult.outlines)
        assertEquals(5, semResult.formFields)
        assertTrue(semanticPdf.isFile && semanticPdf.length() > 0L)

        // Independent desktop PDFBox 2.0.31 read-back (not pdfbox-android, not the writer itself).
        DesktopPDDocument.load(semanticPdf).use { doc ->
            assertEquals(3, doc.numberOfPages)
            val text = DesktopTextStripper().getText(doc)
            assertTrue(text, text.contains("Native page 1 text"))
            assertTrue(text, text.contains("Native page 2 text"))
            assertTrue(text, text.contains("Native page 3 text"))

            val root = doc.documentCatalog.documentOutline
            assertNotNull(root)
            val topItems = root!!.children().toList()
            assertEquals(listOf("Chapter A", "Chapter B", "Chapter C"), topItems.map { it.title })
            val chapterAChildren = topItems[0].children().toList()
            assertEquals(listOf("Section A1"), chapterAChildren.map { it.title })

            fun pageIndexOf(item: org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem): Int {
                val target = item.findDestinationPage(doc)
                assertNotNull(target)
                return (0 until doc.numberOfPages).first { doc.getPage(it).cosObject == target!!.cosObject }
            }
            assertEquals(0, pageIndexOf(topItems[0]))
            assertEquals(0, pageIndexOf(chapterAChildren[0]))
            assertEquals(0, pageIndexOf(topItems[1]))
            assertEquals(1, pageIndexOf(topItems[2]))

            val acro = doc.documentCatalog.acroForm
            assertNotNull(acro)
            val fields = acro!!.fields.associateBy { it.partialName }
            assertEquals(setOf("full_name", "agree", "agree_no", "color", "size"), fields.keys)
            assertEquals("张三", fields["full_name"]!!.getValueAsString())
            assertEquals("Yes", fields["agree"]!!.getValueAsString())
            assertTrue((fields["agree"] as DesktopCheckBox).isChecked)
            assertEquals("Off", fields["agree_no"]!!.getValueAsString())
            assertFalse((fields["agree_no"] as DesktopCheckBox).isChecked)
            val colorField = fields["color"] as DesktopComboBox
            assertEquals(listOf("green"), colorField.value)
            assertEquals("L", fields["size"]!!.getValueAsString())

            for (field in fields.values) {
                assertNull(field.actions)
                assertNull(field.cosObject.getItem(DesktopCOSName.getPDFName("AA")))
                assertEquals(1, field.widgets.size)
                val widget = field.widgets[0]
                assertNull(widget.cosObject.getItem(DesktopCOSName.getPDFName("AA")))
                assertNotNull(widget.rectangle)
            }
        }
    }

    @Test fun formWidgetPrintFlagAndEditedValueRenderOverNonWhiteChromeBackground() {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        val workDir = File(folder.root, "print-widget-work").apply { check(mkdirs()) }
        val geometry = PageGeometry.DEFAULT
        val nativePdf = File(workDir, "native.pdf")
        val semanticPdf = File(workDir, "semantic.pdf")
        val editedPdf = File(workDir, "edited.pdf")
        val fieldRect = android.graphics.RectF(40f, 120f, 240f, 148f)

        // Page content paints a NON-WHITE beige chrome background (#e6d2b5) where the field sits.
        PDDocument().use { document ->
            val page = PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat()))
            document.addPage(page)
            PDPageContentStream(document, page).use { content ->
                content.setNonStrokingColor(0.902f, 0.824f, 0.710f)
                content.addRect(40f, geometry.pageHeight - 148f, 200f, 28f)
                content.fill()
            }
            document.save(nativePdf)
        }

        val writtenPages = listOf(
            WrittenPage(
                links = emptyList(), destinations = emptyList(), outlines = emptyList(),
                formFields = listOf(PreparedFormField("printable_text", "text", "ORIGINAL99", emptyList(), "Printable text", fieldRect)),
            ),
        )
        val res = PdfSemanticPostProcessor.process(
            nativePdf, semanticPdf, writtenPages, context, workDir, CancellationToken(), geometry,
        )
        assertEquals(1, res.formFields)

        DesktopPDDocument.load(semanticPdf).use { doc ->
            val acro = doc.documentCatalog.acroForm!!
            val field = acro.fields.first { it.partialName == "printable_text" } as DesktopTextField
            assertTrue("widget isPrinted flag must be true on initial write", field.widgets[0].isPrinted)
            assertEquals("ORIGINAL99", field.value)
            // Edit the field value through desktop PDFBox so appearance (/AP) is regenerated for the new value.
            field.value = "EDITED123"
            assertTrue("widget isPrinted flag must survive value edit", field.widgets[0].isPrinted)
            doc.save(editedPdf)
        }

        DesktopPDDocument.load(editedPdf).use { doc ->
            val acro = doc.documentCatalog.acroForm!!
            val field = acro.fields.first { it.partialName == "printable_text" } as DesktopTextField
            assertTrue("persisted edited widget still has isPrinted=true", field.widgets[0].isPrinted)
            assertEquals("EDITED123", field.value)

            val dpi = 144f
            val scale = dpi / 72f
            // Android unit-test Kotlin compilation restricts compile classpath to android.jar (-no-jdk), which
            // lacks java.awt.image.BufferedImage; invoke desktop PDFBox PDFRenderer reflectively so no java.awt
            // type appears in the test's compile-time signatures (runtime is full desktop JDK 17).
            val rendererCls = Class.forName("org.apache.pdfbox.rendering.PDFRenderer")
            val imageTypeCls = Class.forName("org.apache.pdfbox.rendering.ImageType")
            val rgbType = imageTypeCls.enumConstants.first { (it as Enum<*>).name == "RGB" }
            val renderer = rendererCls.getConstructor(DesktopPDDocument::class.java).newInstance(doc)
            val img = rendererCls.getMethod(
                "renderImageWithDPI", Int::class.javaPrimitiveType, Float::class.javaPrimitiveType, imageTypeCls,
            ).invoke(renderer, 0, dpi, rgbType)!!
            val getRgb = img.javaClass.getMethod("getRGB", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType)
            fun pixelAt(x: Int, y: Int): Int = getRgb.invoke(img, x, y) as Int
            // 1) Field background chrome is still the pre-painted non-white beige (no blanket white fill / opaque cover).
            val samplePoints = listOf(44f to 124f, 236f to 124f, 44f to 144f, 236f to 144f)
            for ((xPt, yTopPt) in samplePoints) {
                val rgb = pixelAt((xPt * scale).toInt(), (yTopPt * scale).toInt())
                val r = (rgb shr 16) and 0xFF
                val g = (rgb shr 8) and 0xFF
                val b = rgb and 0xFF
                assertTrue(
                    "background pixel at ($xPt,$yTopPt) must retain non-white beige chrome, got rgb($r,$g,$b)",
                    r in 205..248 && g in 185..232 && b in 150..210 && !(r > 248 && g > 248 && b > 248),
                )
            }
            // 2) Edited value glyphs actually paint ink pixels into the rendered field region.
            var inkPixels = 0
            for (py in (122 * scale).toInt() until (146 * scale).toInt()) {
                for (px in (41 * scale).toInt() until (170 * scale).toInt()) {
                    val rgb = pixelAt(px, py)
                    val r = (rgb shr 16) and 0xFF
                    val g = (rgb shr 8) and 0xFF
                    val b = rgb and 0xFF
                    if (r < 100 && g < 100 && b < 100) inkPixels++
                }
            }
            assertTrue("edited field value must render visible glyph ink pixels, got $inkPixels", inkPixels > 15)
        }
    }

    @Test fun formFieldLabelOver200AndEmojiBoundarySurviveWithoutTruncation() {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        val workDir = File(folder.root, "label-work").apply { check(mkdirs()) }
        val geometry = PageGeometry.DEFAULT
        val nativePdf = File(workDir, "native.pdf")
        val semanticPdf = File(workDir, "semantic.pdf")

        PDDocument().use { document ->
            val page = PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat()))
            document.addPage(page)
            PDPageContentStream(document, page).use { content ->
                content.beginText()
                content.setFont(PDType1Font.HELVETICA, 12f)
                content.newLineAtOffset(40f, geometry.pageHeight - 50f)
                content.showText("Label length test")
                content.endText()
            }
            document.save(nativePdf)
        }

        val labels = mapOf(
            "l350" to "a".repeat(350),
            "l498" to "a".repeat(498),
            "l201emoji" to ("a".repeat(199) + "😀"),
            "l500emoji" to ("a".repeat(199) + "😀" + "b".repeat(299)),
        )
        assertEquals(201, labels["l201emoji"]!!.length)
        assertEquals(500, labels["l500emoji"]!!.length)

        val fields = labels.keys.sorted().mapIndexed { idx, name ->
            PreparedFormField(name, "text", "v$idx", emptyList(), labels[name]!!, RectF(40f, 80f + idx * 40f, 300f, 104f + idx * 40f))
        }
        val writtenPages = listOf(WrittenPage(links = emptyList(), destinations = emptyList(), outlines = emptyList(), formFields = fields))
        val result = PdfSemanticPostProcessor.process(
            nativePdf, semanticPdf, writtenPages, context, workDir, CancellationToken(), geometry,
        )
        assertEquals(labels.size, result.formFields)

        DesktopPDDocument.load(semanticPdf).use { doc ->
            val acro = doc.documentCatalog.acroForm
            assertNotNull(acro)
            val byName = acro!!.fields.associateBy { it.partialName }
            assertEquals(labels.keys, byName.keys)
            for ((name, expected) in labels) {
                val actual = byName[name]!!.alternateFieldName
                assertEquals(expected, actual)
                assertEquals(expected, byName[name]!!.cosObject.getString(DesktopCOSName.getPDFName("TU")))
                var i = 0
                while (i < actual.length) {
                    val c = actual[i]
                    if (Character.isHighSurrogate(c)) {
                        assertTrue("high surrogate at $i must be followed by low surrogate", i + 1 < actual.length && Character.isLowSurrogate(actual[i + 1]))
                        i += 2
                    } else {
                        assertFalse("unpaired low surrogate at $i", Character.isLowSurrogate(c))
                        i++
                    }
                }
            }
        }
    }

    @Test fun outlineLoneSurrogatesAndEmojiBoundaryAreNormalizedAndVerified() {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        val workDir = File(folder.root, "outline-surrogate-work").apply { check(mkdirs()) }
        val geometry = PageGeometry.DEFAULT
        val nativePdf = File(workDir, "native.pdf")
        val semanticPdf = File(workDir, "semantic.pdf")

        PDDocument().use { doc ->
            doc.addPage(PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat())))
            doc.save(nativePdf)
        }

        val r1 = "a".repeat(298) + "😀" // exactly 300 UTF-16 code units, complete pair at end
        val r2 = "a".repeat(299) + "😀" // 301 units -> truncated to 299 before emoji
        val r3 = "😀".repeat(150) // 300 units of valid surrogate pairs
        val expectedTitles = listOf(
            "\uFFFD", "\uFFFD", "前\uFFFD后", "前\uFFFD后", r1, "a".repeat(299), r3, "子\uFFFD项",
        )
        val inputs = listOf("\uD800", "\uDC00", "前\uD83D后", "前\uDE00后", r1, r2, r3)
        val outlines = ArrayList<PreparedOutline>()
        inputs.forEachIndexed { idx, s ->
            outlines += PreparedOutline(1, s, 50f + idx * 20f)
        }
        outlines += PreparedOutline(2, "子\uDC80项", 500f)

        val written = listOf(WrittenPage(links = emptyList(), destinations = emptyList(), outlines = outlines))
        // process() runs internal verify() reloading saved PDF and comparing ExpectedOutline; must not throw.
        val res = PdfSemanticPostProcessor.process(
            nativePdf, semanticPdf, written, context, workDir, CancellationToken(), geometry,
        )
        assertEquals(expectedTitles.size, res.outlines)

        DesktopPDDocument.load(semanticPdf).use { doc ->
            val root = doc.documentCatalog.documentOutline
            assertNotNull(root)
            val topLevel = root!!.children().toList()
            assertEquals(7, topLevel.size)
            val readTitles = ArrayList<String>()
            for (t in topLevel) {
                readTitles += t.title
                t.children().forEach { readTitles += it.title }
            }
            assertEquals(expectedTitles, readTitles)
            for (t in readTitles) {
                var i = 0
                while (i < t.length) {
                    val c = t[i]
                    if (Character.isHighSurrogate(c)) {
                        assertTrue(i + 1 < t.length && Character.isLowSurrogate(t[i + 1]))
                        i += 2
                    } else {
                        assertFalse(Character.isLowSurrogate(c))
                        i++
                    }
                }
            }
            assertEquals(r3.length, 300)
            assertEquals(r1.length, 300)
            assertEquals(r2.length, 301)
            assertEquals(readTitles[4].length, 300)
            assertEquals(readTitles[5].length, 299)
        }
    }

    @Test fun rejectsOutputOutsideWorkDirectory() {
        val context = RuntimeEnvironment.getApplication()
        val workDir = File(folder.root, "work2").apply { mkdirs() }
        val nativePdf = File(workDir, "native.pdf")
        PDDocument().use { doc ->
            doc.addPage(PDPage(PDRectangle(595f, 842f)))
            doc.save(nativePdf)
        }
        val escapeTarget = File(folder.root, "escaped.pdf")
        try {
            PdfSemanticPostProcessor.process(
                nativePdf, escapeTarget, listOf(WrittenPage(emptyList(), emptyList())),
                context, workDir, CancellationToken(),
            )
            fail("Path escape must be rejected")
        } catch (_: Exception) {
            assertFalse(escapeTarget.exists())
        }
    }
}
