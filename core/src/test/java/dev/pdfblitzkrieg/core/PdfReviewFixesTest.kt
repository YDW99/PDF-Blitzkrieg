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
import java.io.ByteArrayOutputStream
import java.io.File
import org.apache.pdfbox.pdmodel.PDDocument as DesktopPDDocument
import org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink as DesktopAnnotationLink
import org.apache.pdfbox.pdmodel.interactive.form.PDComboBox as DesktopComboBox
import org.apache.pdfbox.text.PDFTextStripper as DesktopTextStripper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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
class PdfReviewFixesTest {
    @get:Rule val folder = TemporaryFolder()

    private fun writeNativePdf(file: File, pageCount: Int, geometry: PageGeometry = PageGeometry.DEFAULT) {
        PDFBoxResourceLoader.init(RuntimeEnvironment.getApplication())
        PDDocument().use { document ->
            repeat(pageCount) { index ->
                val page = PDPage(PDRectangle(geometry.pageWidth.toFloat(), geometry.pageHeight.toFloat()))
                document.addPage(page)
                PDPageContentStream(document, page).use { content ->
                    content.beginText()
                    content.setFont(PDType1Font.HELVETICA, 12f)
                    content.newLineAtOffset(40f, geometry.pageHeight - 40f)
                    content.showText("Native page ${index + 1}")
                    content.endText()
                }
            }
            document.save(file)
        }
    }

    private fun assertNoUnpairedSurrogates(value: String) {
        var i = 0
        while (i < value.length) {
            val ch = value[i]
            when {
                ch.isHighSurrogate() -> {
                    assertTrue("Unpaired high surrogate at $i in length ${value.length}",
                        i + 1 < value.length && value[i + 1].isLowSurrogate())
                    i += 2
                }
                ch.isLowSurrogate() -> throw AssertionError("Unpaired low surrogate at $i")
                else -> i++
            }
        }
    }

    private fun List<PreparedPage>.toWrittenPages(): List<WrittenPage> =
        map { WrittenPage(it.links, it.destinations, it.outlines, it.formFields) }

    @Test fun defaultContextAndWorkDirectoryHelpersCreateAndCleanPrivateDirectories() {
        val app = RuntimeEnvironment.getApplication()
        assertNotNull(resolvePostProcessContext(app))
        val base = folder.newFolder("base")
        val inside = createPostProcessWorkDirectory(base)
        assertTrue(inside.isDirectory)
        assertEquals(base.canonicalFile, inside.canonicalFile.parentFile)
        assertTrue(inside.name.startsWith("pdf-blitzkrieg-work-"))
        File(inside, ".leftover-scratch").writeText("scratch")
        cleanupPostProcessWorkDirectory(inside)
        assertFalse("Per-job work directory and scratch files must be cleaned", inside.exists())
        assertTrue(base.isDirectory)

        val standalone = createPostProcessWorkDirectory(null)
        assertTrue(standalone.isDirectory)
        assertTrue(standalone.name.startsWith("pdf-blitzkrieg-work-"))
        File(standalone, ".native-tmp.pdf").writeText("x")
        cleanupPostProcessWorkDirectory(standalone)
        assertFalse(standalone.exists())
    }

    @Test fun headingsOnlyWithoutExternalContextReachesPostProcessAndWritesValidOutlines() {
        val geometry = PageGeometry.DEFAULT
        val content = PageContent(listOf(
            Block.Heading(1, "Alpha Chapter"),
            Block.Paragraph(listOf(TextRun("Body paragraph for default options", size = 12f))),
            Block.Heading(2, "Sub heading"),
        ))
        val chunk = PagePreparer(CancellationToken(), null, geometry).prepare(0, content, emptyMap())
        val workDir = createPostProcessWorkDirectory(null)
        try {
            val writtenPages = chunk.pages.toWrittenPages()
            assertTrue(writtenPages.any { it.outlines.isNotEmpty() })
            assertFalse(writtenPages.any { it.links.isNotEmpty() || it.formFields.isNotEmpty() })
            val nativePdf = File.createTempFile(".native-", ".pdf", workDir)
            val semanticPdf = File.createTempFile(".semantic-", ".pdf", workDir)
            writeNativePdf(nativePdf, writtenPages.size, geometry)

            // No external linkContext or temporaryDirectory is supplied to the post-processor.
            val result = PdfSemanticPostProcessor.process(
                nativePdf, semanticPdf, writtenPages, null, workDir, CancellationToken(), geometry,
            )
            assertEquals(writtenPages.sumOf { it.outlines.size }, result.outlines)
            assertEquals(0, result.formFields)
            assertTrue(semanticPdf.isFile && semanticPdf.length() > 0L)

            DesktopPDDocument.load(semanticPdf).use { doc ->
                assertEquals(writtenPages.size, doc.numberOfPages)
                assertTrue(DesktopTextStripper().getText(doc).contains("Native page 1"))
                val root = doc.documentCatalog.documentOutline
                assertNotNull(root)
                val top = root!!.children().toList()
                assertEquals(listOf("Alpha Chapter"), top.map { it.title })
                assertEquals(listOf("Sub heading"), top[0].children().toList().map { it.title })
            }
        } finally {
            chunk.close()
            workDir.listFiles()?.forEach { it.delete() }
            cleanupPostProcessWorkDirectory(workDir)
            assertFalse(workDir.exists())
        }
    }

    @Test fun defaultResolvedContextPipelineCoversLinksFormsAndOutlinesTogether() {
        val context = resolvePostProcessContext(RuntimeEnvironment.getApplication())
            ?: RuntimeEnvironment.getApplication()
        val geometry = PageGeometry.DEFAULT
        val layout = Block.Layout(
            390f, 800f,
            listOf(LayoutElement.Text("Clickable section", 10f, 20f, 160f, 24f, 14f)),
            links = listOf(LayoutLink(
                listOf(SourceRect(10f, 20f, 160f, 24f)),
                LayoutAction.Uri("https://example.test/default"),
                "default link",
            )),
            headings = listOf(LayoutHeading(1, "Layout Outline", 20f)),
            formFields = listOf(
                LayoutFormField("user.name", "text", "alice", emptyList(), SourceRect(10f, 80f, 150f, 24f)),
                LayoutFormField("color", "dropdown", "blue", listOf("red", "blue"), SourceRect(10f, 120f, 150f, 24f)),
            ),
        )
        val chunk = PagePreparer(CancellationToken(), null, geometry).prepare(0, PageContent(listOf(layout)), emptyMap())
        val workDir = createPostProcessWorkDirectory(context.cacheDir)
        try {
            val writtenPages = chunk.pages.toWrittenPages()
            val nativePdf = File.createTempFile(".native-", ".pdf", workDir)
            val linkedPdf = File.createTempFile(".linked-", ".pdf", workDir)
            val semanticPdf = File.createTempFile(".semantic-", ".pdf", workDir)
            writeNativePdf(nativePdf, writtenPages.size, geometry)

            val linkResult = PdfLinkPostProcessor.process(
                nativePdf, linkedPdf, writtenPages, context, workDir, CancellationToken(), geometry,
            )
            assertEquals(1, linkResult.annotations)
            val semResult = PdfSemanticPostProcessor.process(
                linkedPdf, semanticPdf, writtenPages, context, workDir, CancellationToken(), geometry,
            )
            assertEquals(1, semResult.outlines)
            assertEquals(2, semResult.formFields)

            DesktopPDDocument.load(semanticPdf).use { doc ->
                assertEquals(writtenPages.size, doc.numberOfPages)
                val annotations = doc.getPage(0).annotations
                assertEquals(3, annotations.size)
                assertEquals(1, annotations.filterIsInstance<DesktopAnnotationLink>().size)
                val root = doc.documentCatalog.documentOutline
                assertEquals("Layout Outline", root!!.children().toList().single().title)
                val fields = doc.documentCatalog.acroForm!!.fields.associateBy { it.partialName }
                assertEquals("alice", fields["user_name"]!!.getValueAsString())
                assertEquals("blue", (fields["color"] as DesktopComboBox).value.single())
            }
        } finally {
            chunk.close()
            workDir.listFiles()?.forEach { it.delete() }
            cleanupPostProcessWorkDirectory(workDir)
            assertFalse(workDir.exists())
        }
    }

    /**
     * Exercises the exact PdfForge needsPostProcess gate and PdfWriter post-process dispatch with default
     * GenerationOptions() (linkContext = null, temporaryDirectory = null). The PdfDocument page loop itself
     * stays on instrumentation per ADR-001 (Robolectric PdfDocument cannot startPage).
     */
    @Test fun pdfForgeGateAndWriterPipelineDefaultOptionsHeadingsOnlyWritesOutline() {
        val options = GenerationOptions()
        assertEquals(null, options.linkContext)
        assertEquals(null, options.temporaryDirectory)
        val geometry = PageGeometry.DEFAULT
        val contract = PageContentContract(
            Meta("Default headings"),
            listOf(PageContent(listOf(
                Block.Heading(1, "Alpha Chapter"),
                Block.Paragraph(listOf(TextRun("Body paragraph for default options", size = 12f))),
                Block.Heading(2, "Sub heading"),
            ))),
            emptyMap(),
        )
        assertTrue("PdfForge needsPostProcess gate must be true for headings-only contract", contractNeedsPostProcess(contract))
        val plainContract = PageContentContract(Meta("Plain"), listOf(PageContent(listOf(
            Block.Paragraph(listOf(TextRun("Only plain body", size = 12f))),
        ))), emptyMap())
        assertFalse("Plain body without links/headings/forms must not request post-processing", contractNeedsPostProcess(plainContract))

        val chunk = PagePreparer(CancellationToken(), options.visualTextAssets, geometry).prepare(0, contract.pages.single(), contract.resources)
        val workDir = createPostProcessWorkDirectory(options.temporaryDirectory)
        val nativePdf = File(workDir, ".native-unit.pdf")
        val out = ByteArrayOutputStream()
        try {
            writeNativePdf(nativePdf, chunk.pages.size, geometry)
            val writtenPages = retainAvailableDestinations(chunk.pages.map {
                WrittenPage(it.links, it.destinations, it.outlines, it.formFields)
            })
            val result = executePostProcessStage(
                nativePdf, out, writtenPages, options.linkContext, workDir, CancellationToken(), geometry,
            )
            assertEquals(2, result.outlines)
            assertEquals(0, result.linkAnnotations)
            assertEquals(0, result.formFields)
            assertEquals(out.size().toLong(), result.finalBytes)
            assertTrue(result.finalBytes > 100L)

            DesktopPDDocument.load(out.toByteArray()).use { doc ->
                assertEquals(writtenPages.size, doc.numberOfPages)
                val root = doc.documentCatalog.documentOutline
                assertNotNull(root)
                val top = root!!.children().toList()
                assertEquals(listOf("Alpha Chapter"), top.map { it.title })
                assertEquals(listOf("Sub heading"), top[0].children().toList().map { it.title })
            }
            assertFalse("linked/semantic intermediate files cleaned up", workDir.listFiles().orEmpty().any { it != nativePdf })
        } finally {
            chunk.close()
            nativePdf.delete()
            cleanupPostProcessWorkDirectory(workDir)
            assertFalse(workDir.exists())
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun pdfForgeGateAndWriterPipelineDefaultOptionsLinksFormsAndOutlineAllRun() {
        val options = GenerationOptions()
        assertEquals(null, options.linkContext)
        assertEquals(null, options.temporaryDirectory)
        val geometry = PageGeometry.DEFAULT
        val layout = Block.Layout(
            390f, 800f,
            listOf(LayoutElement.Text("Clickable section", 10f, 20f, 160f, 24f, 14f)),
            links = listOf(LayoutLink(
                listOf(SourceRect(10f, 20f, 160f, 24f)),
                LayoutAction.Uri("https://example.test/default"),
                "default link",
            )),
            headings = listOf(LayoutHeading(1, "Layout Outline", 20f)),
            formFields = listOf(
                LayoutFormField("user.name", "text", "alice", emptyList(), SourceRect(10f, 80f, 150f, 24f)),
            ),
        )
        val contract = PageContentContract(Meta("Default links forms"), listOf(PageContent(listOf(layout))), emptyMap())
        assertTrue("PdfForge needsPostProcess gate must be true for layout links/forms/headings", contractNeedsPostProcess(contract))

        val chunk = PagePreparer(CancellationToken(), options.visualTextAssets, geometry).prepare(0, contract.pages.single(), contract.resources)
        val workDir = createPostProcessWorkDirectory(options.temporaryDirectory)
        val nativePdf = File(workDir, ".native-unit.pdf")
        val out = ByteArrayOutputStream()
        try {
            writeNativePdf(nativePdf, chunk.pages.size, geometry)
            val writtenPages = retainAvailableDestinations(chunk.pages.map {
                WrittenPage(it.links, it.destinations, it.outlines, it.formFields)
            })
            val result = executePostProcessStage(
                nativePdf, out, writtenPages, options.linkContext, workDir, CancellationToken(), geometry,
            )
            assertEquals(1, result.linkAnnotations)
            assertEquals(1, result.outlines)
            assertEquals(1, result.formFields)
            assertEquals(out.size().toLong(), result.finalBytes)

            DesktopPDDocument.load(out.toByteArray()).use { doc ->
                assertEquals(1, doc.numberOfPages)
                val annotations = doc.getPage(0).annotations
                assertEquals(1, annotations.filterIsInstance<DesktopAnnotationLink>().size)
                val root = doc.documentCatalog.documentOutline
                assertNotNull(root)
                assertEquals("Layout Outline", root!!.children().toList().single().title)
                val fields = doc.documentCatalog.acroForm!!.fields.associateBy { it.partialName }
                assertEquals("alice", fields["user_name"]!!.getValueAsString())
            }
            assertFalse("linked/semantic intermediate files cleaned up", workDir.listFiles().orEmpty().any { it != nativePdf })
        } finally {
            chunk.close()
            nativePdf.delete()
            cleanupPostProcessWorkDirectory(workDir)
            assertFalse(workDir.exists())
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun fieldNamesAreMappedBeforeDedupAndTruncatedSafelyWithin120() {
        val workDir = folder.newFolder("fields-work")
        val nativePdf = File(workDir, "native.pdf")
        val outputPdf = File(workDir, "fields.pdf")
        val context = RuntimeEnvironment.getApplication()

        fun field(name: String, value: String, top: Float) = PreparedFormField(
            name, "text", value, emptyList(), "", RectF(40f, top, 240f, top + 20f),
        )
        val supplementaryLetter = "\uD835\uDC00" // U+1D400 MATHEMATICAL BOLD CAPITAL A (letter, non-BMP)
        val longSupplementary = "n".repeat(119) + supplementaryLetter + "extra-tail".repeat(10)
        val longEmoji = "😀".repeat(200)
        val longAscii = "x".repeat(150)
        val fields = listOf(
            field("user.name", "alice", 80f),
            field("user_name", "bob", 110f),
            field("user:name#1", "carol", 140f),
            field(longSupplementary, "supplementary", 170f),
            field(longEmoji, "emoji", 200f),
            field(longAscii, "first-long", 230f),
            field(longAscii, "second-long", 260f),
        )
        val pages = listOf(WrittenPage(emptyList(), emptyList(), emptyList(), fields))
        writeNativePdf(nativePdf, 1)

        val result = PdfSemanticPostProcessor.process(
            nativePdf, outputPdf, pages, context, workDir, CancellationToken(),
        )
        assertEquals(fields.size, result.formFields)

        DesktopPDDocument.load(outputPdf).use { doc ->
            assertEquals(1, doc.numberOfPages)
            val acro = doc.documentCatalog.acroForm
            assertNotNull(acro)
            val written = acro!!.fields
            assertEquals(fields.size, written.size)
            val names = written.map { it.partialName }
            assertEquals("Partial names must be unique after mapping", fields.size, names.toSet().size)
            for (name in names) {
                assertNotNull(name)
                assertTrue(name.isNotEmpty())
                assertTrue("Name exceeds 120 UTF-16 units: ${name.length}", name.length <= 120)
                assertFalse(name.contains('.'))
                assertFalse(name.contains(':'))
                assertFalse(name.contains('#'))
                assertNoUnpairedSurrogates(name)
            }
            val byValue = written.associateBy { it.getValueAsString() }
            assertEquals("user_name", byValue["alice"]!!.partialName)
            assertEquals("user_name__2", byValue["bob"]!!.partialName)
            assertEquals("user_name_1", byValue["carol"]!!.partialName)
            assertEquals("n".repeat(119), byValue["supplementary"]!!.partialName)
            assertEquals("_".repeat(120), byValue["emoji"]!!.partialName)
            assertEquals("x".repeat(120), byValue["first-long"]!!.partialName)
            assertEquals("x".repeat(117) + "__2", byValue["second-long"]!!.partialName)
        }
    }

    @Test fun outlineTitleAt299PlusEmojiSurvivesTruncationAndPdfBoxRoundTrip() {
        val title = "a".repeat(299) + "😀"
        assertEquals(301, title.length)
        val truncated = truncateUtf16Safe(title, Limits.MAX_OUTLINE_TITLE_CHARS)
        assertEquals("a".repeat(299), truncated)
        assertEquals(299, truncated.length)
        assertNoUnpairedSurrogates(truncated)
        assertEquals(title, truncateUtf16Safe(title, 301))

        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(Block.Heading(1, title), Block.Paragraph(listOf(TextRun("body"))))), emptyMap(),
        )
        try {
            val preparedTitle = chunk.pages.flatMap { it.outlines }.single().title
            assertEquals("a".repeat(299), preparedTitle)
            val workDir = folder.newFolder("outline-work")
            val nativePdf = File(workDir, "native.pdf")
            val semanticPdf = File(workDir, "semantic.pdf")
            writeNativePdf(nativePdf, 1)
            val pages = listOf(
                WrittenPage(emptyList(), emptyList(), listOf(PreparedOutline(1, title, 60f)), emptyList()),
            )
            val result = PdfSemanticPostProcessor.process(
                nativePdf, semanticPdf, pages, RuntimeEnvironment.getApplication(), workDir, CancellationToken(),
            )
            assertEquals(1, result.outlines)
            DesktopPDDocument.load(semanticPdf).use { doc ->
                val outlineTitle = doc.documentCatalog.documentOutline!!.children().toList().single().title
                assertEquals("a".repeat(299), outlineTitle)
                assertNoUnpairedSurrogates(outlineTitle)
            }
        } finally {
            chunk.close()
        }
    }
}
