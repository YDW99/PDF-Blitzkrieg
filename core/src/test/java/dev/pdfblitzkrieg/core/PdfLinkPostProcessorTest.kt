package dev.pdfblitzkrieg.core

import android.graphics.RectF
import org.apache.pdfbox.pdmodel.PDDocument
import org.apache.pdfbox.cos.COSArray
import org.apache.pdfbox.cos.COSName
import org.apache.pdfbox.cos.COSNumber
import org.apache.pdfbox.pdmodel.PDPage
import org.apache.pdfbox.pdmodel.common.PDRectangle
import org.apache.pdfbox.pdmodel.interactive.action.PDActionURI
import org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PdfLinkPostProcessorTest {
    @get:Rule val folder = TemporaryFolder()

    private fun writeNativePdf(file: java.io.File, width: Float, height: Float) {
        val context = RuntimeEnvironment.getApplication()
        com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(context)
        com.tom_roush.pdfbox.pdmodel.PDDocument().use { document ->
            repeat(2) { index ->
                val page = com.tom_roush.pdfbox.pdmodel.PDPage(
                    com.tom_roush.pdfbox.pdmodel.common.PDRectangle(width, height),
                )
                document.addPage(page)
                if (index == 0) {
                    com.tom_roush.pdfbox.pdmodel.PDPageContentStream(document, page).use { content ->
                        content.beginText()
                        content.setFont(com.tom_roush.pdfbox.pdmodel.font.PDType1Font.HELVETICA, 12f)
                        content.newLineAtOffset(40f, height - 60f)
                        content.showText("Native selectable content")
                        content.endText()
                    }
                }
            }
            document.save(file)
        }
    }

    private fun linkedPages(): List<WrittenPage> {
        val external = PreparedLink(
            fragments = listOf(RectF(40f, 50f, 140f, 90f)),
            action = LayoutAction.Uri("https://example.test/path?q=PDF%20Blitzkrieg"),
            description = "External link",
        )
        val internal = PreparedLink(
            fragments = listOf(RectF(10f, 20f, 30f, 50f)),
            action = LayoutAction.GoTo("target"),
            description = "Internal link",
        )
        return listOf(
            WrittenPage(listOf(external, internal), emptyList()),
            WrittenPage(emptyList(), listOf(PreparedDestination("target", 100f))),
        )
    }

    @Test fun writesExactUriGeometryAndInternalDestinationWithoutAppearance() {
        val nativePdf = folder.newFile("native.pdf")
        val linkedPdf = folder.root.resolve("linked.pdf")
        val context = RuntimeEnvironment.getApplication()
        writeNativePdf(nativePdf, 595f, 842f)
        val pages = linkedPages()

        val result = PdfLinkPostProcessor.process(
            nativePdf,
            linkedPdf,
            pages,
            context,
            folder.root,
            CancellationToken(),
        )

        assertEquals(2, result.annotations)
        assertEquals(1, result.destinations)
        // Reparse with desktop PDFBox, independently of the Android writer implementation.
        PDDocument.load(linkedPdf).use { document ->
            assertEquals(2, document.numberOfPages)
            val annotations = document.getPage(0).annotations.filterIsInstance<PDAnnotationLink>()
            assertEquals(2, annotations.size)
            val uri = annotations.single { it.action is PDActionURI }
            assertEquals(
                "https://example.test/path?q=PDF%20Blitzkrieg",
                (uri.action as PDActionURI).uri,
            )
            assertEquals(40f, uri.rectangle.lowerLeftX, 0.001f)
            assertEquals(752f, uri.rectangle.lowerLeftY, 0.001f)
            assertEquals(140f, uri.rectangle.upperRightX, 0.001f)
            assertEquals(792f, uri.rectangle.upperRightY, 0.001f)
            assertEquals(100f, uri.rectangle.width, 0.001f)
            assertEquals(40f, uri.rectangle.height, 0.001f)
            assertNull(uri.normalAppearanceStream)
            assertEquals(0f, uri.borderStyle.width, 0.001f)
            assertZeroLegacyBorder(uri)

            val goTo = annotations.single { it.destination is PDPageFitWidthDestination }
            val destination = goTo.destination as PDPageFitWidthDestination
            assertTrue(destination.page.cosObject == document.getPage(1).cosObject)
            assertEquals(742, destination.top)
            assertEquals(10f, goTo.rectangle.lowerLeftX, 0.001f)
            assertEquals(792f, goTo.rectangle.lowerLeftY, 0.001f)
            assertEquals(30f, goTo.rectangle.upperRightX, 0.001f)
            assertEquals(822f, goTo.rectangle.upperRightY, 0.001f)
            assertNull(goTo.normalAppearanceStream)
            assertEquals(0f, goTo.borderStyle.width, 0.001f)
            assertZeroLegacyBorder(goTo)
        }
    }

    @Test fun landscapeLinksUseLandscapeHeightForRectanglesAndDestinations() {
        val nativePdf = folder.newFile("landscape-native.pdf")
        val linkedPdf = folder.root.resolve("landscape-linked.pdf")
        val geometry = PageGeometry(PaperSize.A4, PageOrientation.LANDSCAPE)
        writeNativePdf(nativePdf, 842f, 595f)

        PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, linkedPages(), RuntimeEnvironment.getApplication(), folder.root,
            CancellationToken(), geometry,
        )

        PDDocument.load(linkedPdf).use { document ->
            val annotations = document.getPage(0).annotations.filterIsInstance<PDAnnotationLink>()
            assertEquals(2, annotations.size)
            val uri = annotations.single { it.action is PDActionURI }
            assertEquals(505f, uri.rectangle.lowerLeftY, 0.001f)
            assertEquals(545f, uri.rectangle.upperRightY, 0.001f)
            val goTo = annotations.single { it.destination is PDPageFitWidthDestination }
            assertEquals(495, (goTo.destination as PDPageFitWidthDestination).top)
            assertEquals(545f, goTo.rectangle.lowerLeftY, 0.001f)
            assertEquals(575f, goTo.rectangle.upperRightY, 0.001f)
        }
    }

    @Test fun multiLineLinkWritesOneInvisibleAnnotationPerFragment() {
        val nativePdf = folder.newFile("multiline-native.pdf")
        val linkedPdf = folder.root.resolve("multiline-linked.pdf")
        writeNativePdf(nativePdf, 595f, 842f)
        val link = PreparedLink(
            fragments = listOf(RectF(20f, 30f, 120f, 50f), RectF(20f, 60f, 90f, 80f)),
            action = LayoutAction.Uri("https://example.test/multiline"),
            description = "Two lines",
        )

        val result = PdfLinkPostProcessor.process(
            nativePdf, linkedPdf,
            listOf(WrittenPage(listOf(link), emptyList()), WrittenPage(emptyList(), emptyList())),
            RuntimeEnvironment.getApplication(), folder.root, CancellationToken(),
        )

        assertEquals(2, result.annotations)
        PDDocument.load(linkedPdf).use { document ->
            val annotations = document.getPage(0).annotations.filterIsInstance<PDAnnotationLink>()
            assertEquals(2, annotations.size)
            assertEquals(listOf(792f, 762f), annotations.map { it.rectangle.lowerLeftY }.sortedDescending())
            annotations.forEach { annotation ->
                assertNull(annotation.normalAppearanceStream)
                assertEquals(0f, annotation.borderStyle.width, 0.001f)
                assertZeroLegacyBorder(annotation)
            }
        }
    }

    private fun assertZeroLegacyBorder(annotation: PDAnnotationLink) {
        val border = annotation.cosObject.getDictionaryObject(COSName.BORDER) as? COSArray
            ?: throw AssertionError("Missing legacy /Border array")
        assertEquals(3, border.size())
        repeat(3) { index ->
            val value = border.getObject(index) as? COSNumber
                ?: throw AssertionError("Non-numeric /Border component")
            assertEquals(0f, value.floatValue(), 0.001f)
        }
    }
}
