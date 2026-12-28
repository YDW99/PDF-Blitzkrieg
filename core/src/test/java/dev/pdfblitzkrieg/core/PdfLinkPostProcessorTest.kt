// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.RectF
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSArray
import com.tom_roush.pdfbox.cos.COSBase
import com.tom_roush.pdfbox.cos.COSBoolean
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.cos.COSFloat
import com.tom_roush.pdfbox.cos.COSInteger
import com.tom_roush.pdfbox.cos.COSName
import com.tom_roush.pdfbox.cos.COSNull
import com.tom_roush.pdfbox.cos.COSNumber
import com.tom_roush.pdfbox.cos.COSObject
import com.tom_roush.pdfbox.cos.COSStream
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionURI
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
import java.io.File
import java.io.IOException
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.util.IdentityHashMap
import org.apache.pdfbox.pdmodel.PDDocument as DesktopPDDocument
import org.junit.Assert.assertEquals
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
class PdfLinkPostProcessorTest {
    @get:Rule val folder = TemporaryFolder()

    companion object {
        private val cosClass: Class<*> = PdfLinkPostProcessor::class.java
        private val eqMethod: Method = cosClass.getDeclaredMethod(
            "assertCosEquivalent",
            COSBase::class.java, COSBase::class.java, String::class.java, IdentityHashMap::class.java,
        ).apply { isAccessible = true }
        private val verifyContentMethod: Method = cosClass.getDeclaredMethod(
            "verifyNativeContent", File::class.java, File::class.java, Int::class.javaPrimitiveType,
            MemoryUsageSetting::class.java, CancellationToken::class.java,
        ).apply { isAccessible = true }
        private val verifyMethod: Method = cosClass.getDeclaredMethod(
            "verify", File::class.java, File::class.java, List::class.java, Map::class.java,
            MemoryUsageSetting::class.java, CancellationToken::class.java, PageGeometry::class.java,
        ).apply { isAccessible = true }
    }

    private fun checkEq(a: COSBase?, b: COSBase?) {
        eqMethod.invoke(
            PdfLinkPostProcessor, a, b, "test",
            IdentityHashMap<COSBase, MutableSet<COSBase>>(),
        )
    }

    private fun expectCosFailure(block: () -> Unit) {
        try {
            block()
            fail("Expected IOException, but check passed")
        } catch (e: InvocationTargetException) {
            assertTrue("Expected IOException cause, got ${e.cause}", e.cause is IOException)
        }
    }

    private fun expectContentVerificationFailure(block: () -> Unit) {
        try {
            block()
            fail("Expected verification IOException")
        } catch (e: InvocationTargetException) {
            assertTrue("Expected IOException cause, got ${e.cause}", e.cause is IOException)
        }
    }

    private fun writeNativePdf(file: File, width: Float, height: Float) {
        val context = RuntimeEnvironment.getApplication()
        PDFBoxResourceLoader.init(context)
        PDDocument().use { document ->
            repeat(2) { index ->
                val page = PDPage(PDRectangle(width, height))
                document.addPage(page)
                if (index == 0) {
                    PDPageContentStream(document, page).use { content ->
                        content.beginText()
                        content.setFont(PDType1Font.HELVETICA, 12f)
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
            nativePdf, linkedPdf, pages, context, folder.root, CancellationToken(),
        )

        assertEquals(2, result.annotations)
        assertEquals(1, result.destinations)
        // Reparse with desktop PDFBox independently of the Android writer implementation.
        DesktopPDDocument.load(linkedPdf).use { document ->
            assertEquals(2, document.numberOfPages)
            val annotations = document.getPage(0).annotations.filterIsInstance<
                org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink>()
            assertEquals(2, annotations.size)
            val uri = annotations.single { it.action is org.apache.pdfbox.pdmodel.interactive.action.PDActionURI }
            assertEquals(
                "https://example.test/path?q=PDF%20Blitzkrieg",
                (uri.action as org.apache.pdfbox.pdmodel.interactive.action.PDActionURI).uri,
            )
            assertEquals(40f, uri.rectangle.lowerLeftX, 0.001f)
            assertEquals(752f, uri.rectangle.lowerLeftY, 0.001f)
            assertEquals(140f, uri.rectangle.upperRightX, 0.001f)
            assertEquals(792f, uri.rectangle.upperRightY, 0.001f)
            assertEquals(100f, uri.rectangle.width, 0.001f)
            assertEquals(40f, uri.rectangle.height, 0.001f)
            assertNull(uri.normalAppearanceStream)
            assertEquals(0f, uri.borderStyle.width, 0.001f)
            assertZeroLegacyBorderDesktop(uri)

            val goTo = annotations.single {
                it.destination is org.apache.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
            }
            val destination = goTo.destination as
                org.apache.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
            assertTrue(destination.page.cosObject == document.getPage(1).cosObject)
            assertEquals(742, destination.top)
            assertEquals(10f, goTo.rectangle.lowerLeftX, 0.001f)
            assertEquals(792f, goTo.rectangle.lowerLeftY, 0.001f)
            assertEquals(30f, goTo.rectangle.upperRightX, 0.001f)
            assertEquals(822f, goTo.rectangle.upperRightY, 0.001f)
            assertNull(goTo.normalAppearanceStream)
            assertEquals(0f, goTo.borderStyle.width, 0.001f)
            assertZeroLegacyBorderDesktop(goTo)
        }
    }

    @Test fun internalDestinationCountOnlyCountsReferencedGoToTargets() {
        val nativePdf = folder.newFile("dest-native.pdf")
        val linkedPdf = folder.root.resolve("dest-linked.pdf")
        writeNativePdf(nativePdf, 595f, 842f)
        val extraPages = listOf(
            linkedPages()[0],
            WrittenPage(
                emptyList(),
                listOf(
                    PreparedDestination("target", 100f),
                    PreparedDestination("unused-a", 200f),
                    PreparedDestination("unused-b", 300f),
                ),
            ),
        )
        val result = PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, extraPages, RuntimeEnvironment.getApplication(), folder.root, CancellationToken(),
        )
        assertEquals(1, result.destinations)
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

    private fun writeMultiHopIndirectPdf(file: File) {
        val pageStream = "q 0 0 1 1 re f Q BT /F243 12 Tf 40 700 Td (Bili multi-hop) Tj ET\n".toByteArray(Charsets.US_ASCII)
        val formStream = "0 0 m 10 10 l S\n".toByteArray(Charsets.US_ASCII)
        fun streamObj(dictExtra: String, bytes: ByteArray): ByteArray =
            "<< $dictExtra /Length ${bytes.size} >>\nstream\n".toByteArray(Charsets.US_ASCII) +
                bytes + "endstream".toByteArray(Charsets.US_ASCII)

        val bodies = linkedMapOf<Int, ByteArray>(
            1 to "<< /Type /Catalog /Pages 2 0 R >>".toByteArray(Charsets.US_ASCII),
            2 to "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".toByteArray(Charsets.US_ASCII),
            3 to "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources 4 0 R /Contents 5 0 R >>".toByteArray(Charsets.US_ASCII),
            4 to "<< /Font << /F243 7 0 R >> /ProcSet [8 0 R] >>".toByteArray(Charsets.US_ASCII),
            5 to streamObj("", pageStream),
            6 to "7 0 R".toByteArray(Charsets.US_ASCII),
            7 to "<< /Type /Font /Subtype /Type3 /BaseFont /Helvetica /Resources << /XObject << /Xg76B 10 0 R >> >> >>".toByteArray(Charsets.US_ASCII),
            8 to "9 0 R".toByteArray(Charsets.US_ASCII),
            9 to "/PDF".toByteArray(Charsets.US_ASCII),
            10 to streamObj("/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /Pattern 12 0 R >>", formStream),
            12 to "13 0 R".toByteArray(Charsets.US_ASCII),
            13 to "<< /P1 14 0 R /PArr 15 0 R >>".toByteArray(Charsets.US_ASCII),
            14 to "<< /Type /Pattern /PatternType 2 /Matrix 16 0 R >>".toByteArray(Charsets.US_ASCII),
            15 to "[16 0 R 17 0 R]".toByteArray(Charsets.US_ASCII),
            16 to "0.5".toByteArray(Charsets.US_ASCII),
            17 to "0.75".toByteArray(Charsets.US_ASCII),
        )
        val out = java.io.ByteArrayOutputStream()
        out.write("%PDF-1.4\n".toByteArray(Charsets.US_ASCII))
        val offsets = sortedMapOf<Int, Int>()
        bodies.forEach { (id, body) ->
            offsets[id] = out.size()
            out.write("$id 0 obj\n".toByteArray(Charsets.US_ASCII))
            out.write(body)
            out.write("\nendobj\n".toByteArray(Charsets.US_ASCII))
        }
        val xref = out.size()
        val size = bodies.keys.max() + 1
        out.write("xref\n0 $size\n0000000000 65535 f \n".toByteArray(Charsets.US_ASCII))
        for (id in 1 until size) {
            val off = offsets[id] ?: 0
            val entry = if (off == 0) "0000000000 65535 f \n" else String.format(java.util.Locale.US, "%010d 00000 n \n", off)
            out.write(entry.toByteArray(Charsets.US_ASCII))
        }
        out.write("trailer\n<< /Size $size /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n".toByteArray(Charsets.US_ASCII))
        file.writeBytes(out.toByteArray())
    }

    private fun linkPageOnly(): List<WrittenPage> = listOf(
        WrittenPage(
            links = listOf(PreparedLink(listOf(RectF(20f, 30f, 120f, 50f)), LayoutAction.Uri("https://www.bilibili.com/"), "bili")),
            destinations = emptyList(),
        ),
    )

    @Test fun multiHopIndirectReferencesAndArrayItemsDoNotFailSemanticEquivalence() {
        val nativePdf = folder.newFile("multi-hop-native.pdf")
        val linkedPdf = folder.root.resolve("multi-hop-linked.pdf")
        writeMultiHopIndirectPdf(nativePdf)
        PDDocument.load(nativePdf).use { doc ->
            val procSet = doc.getPage(0).resources.cosObject
                .getDictionaryObject(COSName.getPDFName("ProcSet")) as COSArray
            assertTrue(procSet.get(0) is COSObject)
        }

        val result = PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, linkPageOnly(), RuntimeEnvironment.getApplication(), folder.root,
            CancellationToken(),
        )
        assertEquals(1, result.annotations)
        DesktopPDDocument.load(linkedPdf).use { doc ->
            assertEquals(1, doc.numberOfPages)
            val annotations = doc.getPage(0).annotations.filterIsInstance<
                org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink>()
            assertEquals(1, annotations.size)
            assertEquals(
                "https://www.bilibili.com/",
                (annotations[0].action as org.apache.pdfbox.pdmodel.interactive.action.PDActionURI).uri,
            )
        }
    }

    @Test fun indirectChainsAndMultiHopArraysAreEquivalent() {
        val direct = COSDictionary().apply {
            setItem("BaseFont", COSName.getPDFName("Helvetica"))
        }
        val wrapped = COSObject(COSObject(direct))
        checkEq(wrapped, direct)

        val arrIndirect = COSArray().apply {
            add(COSObject(COSFloat(0.5f)))
        }
        val arrDirect = COSArray().apply { add(COSFloat(0.5f)) }
        checkEq(arrIndirect, arrDirect)
        expectCosFailure {
            checkEq(arrIndirect, COSArray().apply { add(COSFloat(0.6f)) })
        }
    }

    @Test fun numericNullAndCycleEquivalenceBoundariesHold() {
        checkEq(COSInteger.get(1), COSFloat(1.0f))
        expectCosFailure { checkEq(COSInteger.get(1), COSInteger.get(2)) }

        checkEq(COSNull.NULL, COSObject(COSNull.NULL))

        val cycle = COSObject(COSNull.NULL)
        cycle.setObject(cycle)
        expectCosFailure { checkEq(cycle, COSNull.NULL) }
    }

    @Test fun pdfSpecFilterAndNullDictionaryFormsAreEquivalentAndStillStrict() {
        val flate = COSName.getPDFName("FlateDecode")
        val dct = COSName.getPDFName("DCTDecode")
        fun filterStream(filter: COSBase): COSStream = COSStream().apply {
            createOutputStream().use { it.write(byteArrayOf(7)) }
            setItem(COSName.FILTER, filter)
        }
        checkEq(filterStream(flate), filterStream(COSArray().apply { add(flate) }))
        // Multi-filter order must never be reordered or normalized into equality.
        expectCosFailure {
            checkEq(
                filterStream(COSArray().apply { add(flate); add(dct) }),
                filterStream(COSArray().apply { add(dct); add(flate) }),
            )
        }
        checkEq(
            COSDictionary().apply { setItem("OptionalKey", COSObject(COSNull.NULL)) },
            COSDictionary().apply { setItem("OptionalKey", COSNull.NULL) },
        )
        checkEq(
            COSDictionary().apply { setItem("Absent", COSNull.NULL) },
            COSDictionary(),
        )
        // Null versus non-null value must remain a hard mismatch.
        expectCosFailure {
            checkEq(
                COSDictionary().apply { setItem("Present", COSNull.NULL) },
                COSDictionary().apply { setItem("Present", COSBoolean.FALSE) },
            )
        }
    }

    @Test fun streamBytesAndTamperingAreComparedIndependently() {
        fun makeStream(bytes: ByteArray): COSStream = COSStream().apply {
            createOutputStream().use { it.write(bytes) }
        }
        checkEq(makeStream("abc".toByteArray()), makeStream("abc".toByteArray()))
        expectCosFailure { checkEq(makeStream("abc".toByteArray()), makeStream("abd".toByteArray())) }
    }

    @Test fun tamperedOnDiskResourceDictionaryFailsNativeVerification() {
        val nativePdf = folder.newFile("tamper-native.pdf")
        val linkedPdf = folder.root.resolve("tamper-linked.pdf")
        writeNativePdf(nativePdf, 595f, 842f)
        PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, linkedPages(), RuntimeEnvironment.getApplication(), folder.root, CancellationToken(),
        )
        val tamperedPdf = folder.root.resolve("tamper-bad.pdf")
        PDDocument.load(linkedPdf).use { doc ->
            doc.getPage(0).resources.cosObject.setItem("InjectedKey", COSBoolean.TRUE)
            doc.save(tamperedPdf)
        }
        expectContentVerificationFailure {
            verifyContentMethod.invoke(
                PdfLinkPostProcessor, nativePdf, tamperedPdf, 2,
                MemoryUsageSetting.setupMainMemoryOnly(), CancellationToken(),
            )
        }
    }

    @Test fun userUnitAndGroupPageRenderingKeysAreVerified() {
        val nativePdf = folder.newFile("render-native.pdf")
        val linkedPdf = folder.root.resolve("render-linked.pdf")
        writeNativePdf(nativePdf, 595f, 842f)
        PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, linkedPages(), RuntimeEnvironment.getApplication(), folder.root, CancellationToken(),
        )
        val userUnitPdf = folder.root.resolve("userunit.pdf")
        PDDocument.load(linkedPdf).use { doc ->
            doc.getPage(0).cosObject.setItem(COSName.getPDFName("UserUnit"), COSInteger.get(2))
            doc.save(userUnitPdf)
        }
        expectContentVerificationFailure {
            verifyContentMethod.invoke(
                PdfLinkPostProcessor, nativePdf, userUnitPdf, 2,
                MemoryUsageSetting.setupMainMemoryOnly(), CancellationToken(),
            )
        }

        val groupPdf = folder.root.resolve("group.pdf")
        PDDocument.load(linkedPdf).use { doc ->
            doc.getPage(1).cosObject.setItem(COSName.getPDFName("Group"), COSDictionary())
            doc.save(groupPdf)
        }
        expectContentVerificationFailure {
            verifyContentMethod.invoke(
                PdfLinkPostProcessor, nativePdf, groupPdf, 2,
                MemoryUsageSetting.setupMainMemoryOnly(), CancellationToken(),
            )
        }
    }

    @Test fun clearedPrintFlagOrInjectedAppearanceOnLinkIsRejected() {
        val nativePdf = folder.newFile("flag-native.pdf")
        val linkedPdf = folder.root.resolve("flag-linked.pdf")
        writeNativePdf(nativePdf, 595f, 842f)
        val pages = linkedPages()
        PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, pages, RuntimeEnvironment.getApplication(), folder.root, CancellationToken(),
        )
        val clearedFlagPdf = folder.root.resolve("flag-cleared.pdf")
        PDDocument.load(linkedPdf).use { doc ->
            val annotation = doc.getPage(0).annotations.filterIsInstance<PDAnnotationLink>().first()
            annotation.isPrinted = false
            doc.save(clearedFlagPdf)
        }
        val destinations = mapOf("target" to (1 to 100f))
        expectContentVerificationFailure {
            verifyMethod.invoke(
                PdfLinkPostProcessor, nativePdf, clearedFlagPdf, pages, destinations,
                MemoryUsageSetting.setupMainMemoryOnly(), CancellationToken(), PageGeometry.DEFAULT,
            )
        }

        val injectedApPdf = folder.root.resolve("ap-injected.pdf")
        PDDocument.load(linkedPdf).use { doc ->
            val annotation = doc.getPage(0).annotations.filterIsInstance<PDAnnotationLink>().first()
            val appearance = COSStream()
            appearance.createOutputStream().use { it.write(ByteArray(0)) }
            val ap = COSDictionary()
            ap.setItem(COSName.getPDFName("N"), appearance)
            annotation.cosObject.setItem(COSName.getPDFName("AP"), ap)
            doc.save(injectedApPdf)
        }
        expectContentVerificationFailure {
            verifyMethod.invoke(
                PdfLinkPostProcessor, nativePdf, injectedApPdf, pages, destinations,
                MemoryUsageSetting.setupMainMemoryOnly(), CancellationToken(), PageGeometry.DEFAULT,
            )
        }
    }

    @Test fun linkFragmentSanitizerDropsTinySliversAndExactDuplicatesBeforeCounting() {
        val duplicate = RectF(10f, 10f, 50f, 30f)
        val sliver = RectF(10f, 40f, 50f, 40.2f)
        val narrow = RectF(10f, 45f, 11f, 65f)
        val link1 = PreparedLink(listOf(duplicate, duplicate, sliver, narrow), LayoutAction.Uri("https://example.test/a"), "a")
        val link2 = PreparedLink(listOf(RectF(10f, 10f, 50f, 30f)), LayoutAction.Uri("https://example.test/b"), "b")
        val nativePdf = folder.newFile("sanitize-native.pdf")
        val linkedPdf = folder.root.resolve("sanitize-linked.pdf")
        writeNativePdf(nativePdf, 595f, 842f)
        val result = PdfLinkPostProcessor.process(
            nativePdf, linkedPdf, listOf(WrittenPage(listOf(link1, link2), emptyList()), WrittenPage(emptyList(), emptyList())),
            RuntimeEnvironment.getApplication(), folder.root, CancellationToken(),
        )
        assertEquals(2, result.annotations)
        PDDocument.load(linkedPdf).use { doc ->
            val anns = doc.getPage(0).annotations.filterIsInstance<PDAnnotationLink>()
            assertEquals(2, anns.size)
            assertTrue(anns.all { it.rectangle.height >= 3f && it.rectangle.width >= 2f })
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

    private fun assertZeroLegacyBorderDesktop(annotation: org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink) {
        val border = annotation.cosObject.getDictionaryObject(org.apache.pdfbox.cos.COSName.BORDER)
            as? org.apache.pdfbox.cos.COSArray ?: throw AssertionError("Missing legacy /Border array")
        assertEquals(3, border.size())
        repeat(3) { index ->
            val value = border.getObject(index) as? org.apache.pdfbox.cos.COSNumber
                ?: throw AssertionError("Non-numeric /Border component")
            assertEquals(0f, value.floatValue(), 0.001f)
        }
    }
}
