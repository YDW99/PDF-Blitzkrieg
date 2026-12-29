// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.util.Base64
import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.roundToInt

@RunWith(AndroidJUnit4::class)
class PdfForgeInstrumentedTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun fiftyPagesAreValidAndEveryPageRenders() {
        val contract = PageContentContract(Meta("50 page acceptance"), (1..50).map { n ->
            PageContent(listOf(
                Block.Heading(1, "Document $n"),
                Block.Paragraph(listOf(TextRun("Serial writer / parallel preparation / bounded memory. " + "Body ".repeat(30)))),
                Block.Table(listOf(listOf("Page", "State"), listOf(n.toString(), "Rendered")), true),
            ))
        }, emptyMap())
        val file = File(context.getExternalFilesDir(null), "acceptance/fifty-pages.pdf").apply { parentFile?.mkdirs() }
        file.outputStream().use { output ->
            val stats = PdfForge.generate(contract, output)
            assertEquals(50, stats.pages)
            assertTrue(stats.sizeBytes > 1_000)
            assertEquals("PDF-Blitzkrieg-Writer", stats.writerThread)
        }
        val renderer = PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
        assertEquals(50, renderer.pageCount)
        for (index in 0 until renderer.pageCount) {
            val page = renderer.openPage(index)
            val bitmap = Bitmap.createBitmap(298, 421, Bitmap.Config.ARGB_8888)
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
            bitmap.recycle(); page.close()
        }
        renderer.close()
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun visualTextLayerPreservesPixelsAndWritesExtractableTextObjects() {
        val image = Bitmap.createBitmap(100, 100, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(32, 87, 168)) }
        val encoded = ByteArrayOutputStream().use { output ->
            image.compress(Bitmap.CompressFormat.PNG, 100, output)
            Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
        }
        image.recycle()
        val resources = mapOf("img://visual-text" to ImageResource("image/png", encoded))
        val imageBlock = Block.Image("img://visual-text", 499)
        val textBlock = Block.Image(
            "img://visual-text", 499, 100f, 100f,
            listOf(
                VisualTextRun("可选中文文本", 5f, 10f, 60f, 15f, 12f),
                VisualTextRun("Selectable English", 5f, 35f, 80f, 15f, 12f, true),
            ),
        )
        val directory = File(context.getExternalFilesDir(null), "acceptance").apply { mkdirs() }
        val textFile = File(directory, "visual-text-layer.pdf")
        val imageOnlyFile = File(directory, "visual-image-only.pdf")
        val options = GenerationOptions(visualTextAssets = context.assets)
        textFile.outputStream().use { output ->
            val stats = PdfForge.generate(
                PageContentContract(Meta("Visual text"), listOf(PageContent(listOf(textBlock))), resources),
                output, options = options,
            )
            assertEquals(1, stats.pages)
        }
        imageOnlyFile.outputStream().use { output ->
            PdfForge.generate(
                PageContentContract(Meta("Image only"), listOf(PageContent(listOf(imageBlock))), resources),
                output, options = options,
            )
        }
        val textBitmap = renderSinglePage(textFile)
        val imageBitmap = renderSinglePage(imageOnlyFile)
        try {
            assertTrue("The opaque visual image must determine every rendered pixel", textBitmap.sameAs(imageBitmap))
        } finally {
            textBitmap.recycle(); imageBitmap.recycle()
        }
        // The host pulls this file and independently checks Chinese/English extraction with pdftotext.
        System.out.println("VISUAL_TEXT_PDF=${textFile.absolutePath}")
        System.out.println("VISUAL_IMAGE_ONLY_PDF=${imageOnlyFile.absolutePath}")
        assertTrue(textFile.length() > imageOnlyFile.length())
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun structuredLayoutWritesSelectableTextAndIndependentImages() {
        fun resource(width: Int, height: Int, color: Int): ImageResource {
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
            try {
                return ByteArrayOutputStream().use { output ->
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
                    ImageResource("image/png", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP))
                }
            } finally { bitmap.recycle() }
        }
        val layout = Block.Layout(390f, 560f, listOf(
            LayoutElement.Rect(0f, 0f, 390f, 560f, fill = "#FFFFFFFF"),
            LayoutElement.Rect(12f, 12f, 180f, 120f, fill = "#FFEEF4FF", stroke = "#FF173D7A", strokeWidth = 2f, radius = 8f),
            LayoutElement.Text("结构化文本可选择", 20f, 24f, 150f, 24f, 16f, bold = true, color = "#FF172033"),
            LayoutElement.Text("Selectable structured English", 20f, 58f, 160f, 22f, 14f, color = "#FF172033"),
            LayoutElement.Image("img://structured-photo", 220f, 20f, 48f, 48f, role = "image", fit = "fill"),
            LayoutElement.Image("img://structured-icon", 220f, 80f, 24f, 24f, role = "icon", fit = "contain"),
        ))
        val contract = PageContentContract(
            Meta("Structured elements", layout = "structured"), listOf(PageContent(listOf(layout))),
            mapOf(
                "img://structured-photo" to resource(8, 8, Color.RED),
                "img://structured-icon" to resource(12, 12, Color.GREEN),
            ), version = 4,
        )
        val file = File(context.getExternalFilesDir(null), "acceptance/structured-elements.pdf").apply { parentFile?.mkdirs() }
        file.outputStream().use { output ->
            val stats = PdfForge.generate(contract, output, options = GenerationOptions(visualTextAssets = context.assets))
            assertEquals(1, stats.pages)
            assertEquals("PDF-Blitzkrieg-Writer", stats.writerThread)
        }
        val bitmap = renderSinglePage(file)
        try {
            // Uniform production scale = contentWidth / sourceWidth (never old per-slice min()).
            val geometry = PageGeometry.from(contract.meta.print)
            val scale = geometry.contentWidth / 390f
            fun pixelOf(sourceCenterX: Float, sourceCenterY: Float): Pair<Int, Int> {
                val pageX = geometry.contentLeft + sourceCenterX * scale
                val pageY = geometry.contentTop + sourceCenterY * scale
                return (pageX * bitmap.width / geometry.pageWidth).roundToInt() to
                    (pageY * bitmap.height / geometry.pageHeight).roundToInt()
            }
            val (photoX, photoY) = pixelOf(220f + 24f, 20f + 24f)
            val (iconX, iconY) = pixelOf(220f + 12f, 80f + 12f)
            assertEquals("The ordinary image must be drawn at its own coordinates", Color.RED, bitmap.getPixel(photoX, photoY))
            assertEquals("The icon must remain a second independent image", Color.GREEN, bitmap.getPixel(iconX, iconY))
            assertEquals(173, iconX)
            assertEquals(83, iconY)
        } finally { bitmap.recycle() }
        com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(context)
        com.tom_roush.pdfbox.pdmodel.PDDocument.load(file).use { document ->
            val extracted = com.tom_roush.pdfbox.text.PDFTextStripper().getText(document)
            assertTrue("Structured English must be extractable on-device: $extracted",
                extracted.contains("Selectable structured English"))
        }
        System.out.println("STRUCTURED_PDF=${file.absolutePath}")
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun printGeometryPhysicalRangeAndLinksShareOutputCoordinates() {
        val print = PrintOptions(
            paper = PaperSize.LETTER,
            orientation = PageOrientation.LANDSCAPE,
            margins = PageMargins(top = 10f, right = 20f, bottom = 30f, left = 40f),
            pageRange = "2-3",
        )
        fun sourcePage(
            index: Int,
            links: List<LayoutLink> = emptyList(),
            destinations: List<LayoutDestination> = emptyList(),
        ) = PageContent(listOf(Block.Layout(
            sourceWidth = 100f,
            sourceHeight = 60f,
            elements = listOf(LayoutElement.Rect(0f, 0f, 100f, 100f, fill = "#FFFFFFFF"),
                LayoutElement.Text("Physical page $index", 5f, 5f, 60f, 12f, 10f)),
            links = links,
            destinations = destinations,
        )))
        val external = LayoutLink(
            listOf(SourceRect(10f, 20f, 20f, 10f)),
            LayoutAction.Uri("https://example.test/geometry"),
            "External geometry",
        )
        val retainedInternal = LayoutLink(
            listOf(SourceRect(5f, 5f, 10f, 10f)), LayoutAction.GoTo("end"), "Retained internal",
        )
        val removedInternal = LayoutLink(
            listOf(SourceRect(5f, 40f, 10f, 10f)), LayoutAction.GoTo("start"), "Removed internal",
        )
        val contract = PageContentContract(
            Meta("Geometry and physical page range", layout = "structured", print = print),
            listOf(
                sourcePage(1, destinations = listOf(LayoutDestination("start", 0f))),
                sourcePage(2, links = listOf(external, retainedInternal)),
                sourcePage(3, links = listOf(removedInternal), destinations = listOf(LayoutDestination("end", 50f))),
            ),
            emptyMap(),
            version = 4,
        )
        val file = File(context.getExternalFilesDir(null), "acceptance/geometry-page-range-links.pdf")
            .apply { parentFile?.mkdirs() }
        val stats = file.outputStream().use { output ->
            PdfForge.generate(
                contract, output,
                options = GenerationOptions(linkContext = context, temporaryDirectory = context.cacheDir),
            )
        }
        assertEquals(2, stats.pages)
        assertEquals(2, stats.linkAnnotations)
        assertEquals(1, stats.internalDestinations)

        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val renderer = PdfRenderer(descriptor)
        try {
            assertEquals(2, renderer.pageCount)
            repeat(2) { index ->
                val page = renderer.openPage(index)
                try {
                    assertEquals(792, page.width)
                    assertEquals(612, page.height)
                    val bitmap = Bitmap.createBitmap(396, 306, Bitmap.Config.ARGB_8888)
                    try { page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT) }
                    finally { bitmap.recycle() }
                } finally { page.close() }
            }
        } finally {
            renderer.close()
            descriptor.close()
        }

        com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(context)
        com.tom_roush.pdfbox.pdmodel.PDDocument.load(file).use { document ->
            val annotations = document.getPage(0).annotations
                .filterIsInstance<com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink>()
            assertEquals(2, annotations.size)
            val uri = annotations.single {
                it.action is com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionURI
            }
            val geometry = PageGeometry.from(print)
            val scale = geometry.contentWidth / 100f
            val leftPt = geometry.contentLeft + 10f * scale
            val bottomVisiblePt = geometry.contentTop + (20f + 10f) * scale
            val expectedLowerLeftY = geometry.pageHeight - bottomVisiblePt
            assertEquals(113.2f, uri.rectangle.lowerLeftX, 0.01f)
            assertEquals(382.4f, uri.rectangle.lowerLeftY, 0.01f)
            assertEquals(146.4f, uri.rectangle.width, 0.01f)
            assertEquals(73.2f, uri.rectangle.height, 0.01f)
            assertEquals(leftPt, uri.rectangle.lowerLeftX, 0.001f)
            assertEquals(expectedLowerLeftY, uri.rectangle.lowerLeftY, 0.001f)
            val goTo = annotations.single {
                it.destination is com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
            }
            val destination = goTo.destination as
                com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination
            assertTrue(destination.page.cosObject == document.getPage(1).cosObject)
            val expectedDestinationTop = (geometry.pageHeight - (geometry.contentTop + 50f * scale)).roundToInt()
            assertEquals(236, expectedDestinationTop)
            assertEquals(expectedDestinationTop, destination.top)
            assertTrue(document.getPage(1).annotations.isEmpty())
            annotations.forEach { annotation ->
                assertTrue(annotation.normalAppearanceStream == null)
                assertEquals(0f, annotation.borderStyle.width, 0.001f)
                val border = annotation.cosObject.getDictionaryObject(com.tom_roush.pdfbox.cos.COSName.BORDER)
                    as com.tom_roush.pdfbox.cos.COSArray
                assertEquals(3, border.size())
                repeat(3) { component ->
                    assertEquals(0f, (border.getObject(component) as com.tom_roush.pdfbox.cos.COSNumber).floatValue(), 0.001f)
                }
            }
        }
        System.out.println("GEOMETRY_RANGE_LINKS_PDF=${file.absolutePath}")
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun directVisualTextCallerCannotBypassGeometryValidation() {
        val image = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
        val encoded = ByteArrayOutputStream().use { output ->
            image.compress(Bitmap.CompressFormat.PNG, 100, output)
            Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
        }
        image.recycle()
        val invalid = Block.Image(
            "img://invalid", 499, 0f, 100f,
            listOf(VisualTextRun("must reject", 0f, 0f, 20f, 10f, 10f)),
        )
        val contract = PageContentContract(Meta("Invalid"), listOf(PageContent(listOf(invalid))),
            mapOf("img://invalid" to ImageResource("image/png", encoded)))
        try {
            ByteArrayOutputStream().use { PdfForge.generate(contract, it) }
            fail("Invalid direct visual text geometry must be rejected")
        } catch (_: ContractException) {
            // Expected: direct construction receives the same validation as parsed JSON.
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun defaultGenerationOptionsRejectCjkStructuredTextAndAllowEnglish() {
        fun layoutContract(text: String) = PageContentContract(
            Meta("Default font gate"),
            listOf(PageContent(listOf(Block.Layout(
                390f, 800f,
                listOf(LayoutElement.Text(text, 10f, 10f, 200f, 24f, 14f)),
            )))),
            emptyMap(),
            version = 4,
        )
        try {
            ByteArrayOutputStream().use { output ->
                PdfForge.generate(layoutContract("默认参数中文"), output, GenerationOptions())
            }
            fail("Default GenerationOptions must reject structured CJK without bundled assets")
        } catch (_: ContractException) {
            // Expected explicit failure, never silent Typeface.DEFAULT fallback for CJK.
        }
        assertEquals(0, RenderTaskRegistry.size())

        ByteArrayOutputStream().use { output ->
            val stats = PdfForge.generate(layoutContract("Plain English layout"), output, GenerationOptions())
            assertEquals(1, stats.pages)
            assertTrue(stats.sizeBytes > 100)
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun defaultOptionsHeadingsOnlyWritesOutlinesAndCleansWorkDirectory() {
        val contract = PageContentContract(
            Meta("Default headings"),
            listOf(PageContent(listOf(
                Block.Heading(1, "Default Chapter"),
                Block.Paragraph(listOf(TextRun("Plain body"))),
                Block.Heading(2, "Default Section"),
            ))),
            emptyMap(),
        )
        val before = context.cacheDir.list()?.filter { it.startsWith("pdf-blitzkrieg-work-") }?.toSet().orEmpty()
        val file = File(context.getExternalFilesDir(null), "acceptance/default-headings.pdf")
        file.parentFile?.mkdirs()
        val stats = file.outputStream().use { output ->
            PdfForge.generate(contract, output, options = GenerationOptions())
        }
        assertEquals(1, stats.pages)
        assertEquals(2, stats.outlines)
        assertTrue(stats.sizeBytes > 100L)

        com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(context)
        com.tom_roush.pdfbox.pdmodel.PDDocument.load(file).use { doc ->
            assertEquals(1, doc.numberOfPages)
            val root = doc.documentCatalog.documentOutline
            assertTrue(root != null && root.hasChildren())
            val topItems = root!!.children().toList()
            assertEquals(1, topItems.size)
            assertEquals("Default Chapter", topItems[0].title)
            assertEquals("Default Section", topItems[0].children().toList().single().title)
        }
        val renderer = PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
        assertEquals(1, renderer.pageCount)
        renderer.close()
        val after = context.cacheDir.list()?.filter { it.startsWith("pdf-blitzkrieg-work-") }?.toSet().orEmpty()
        assertEquals(before, after)
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun defaultOptionsLinksAndFormsAlsoCompletePostProcess() {
        val layout = Block.Layout(
            390f, 560f,
            listOf(LayoutElement.Text("English link and form", 10f, 10f, 160f, 20f, 14f)),
            links = listOf(LayoutLink(
                listOf(SourceRect(10f, 10f, 160f, 20f)), LayoutAction.Uri("https://example.test/default"), "link",
            )),
            headings = listOf(LayoutHeading(1, "Default Layout Outline", 10f)),
            formFields = listOf(LayoutFormField(
                "user.name", "text", "alice", emptyList(), SourceRect(10f, 60f, 140f, 24f),
            )),
        )
        val contract = PageContentContract(Meta("Default links forms"), listOf(PageContent(listOf(layout))), emptyMap())
        val file = File(context.getExternalFilesDir(null), "acceptance/default-links-forms.pdf")
        file.parentFile?.mkdirs()
        val stats = file.outputStream().use { output ->
            PdfForge.generate(contract, output)
        }
        assertEquals(1, stats.pages)
        assertEquals(1, stats.linkAnnotations)
        assertEquals(1, stats.outlines)
        assertEquals(1, stats.formFields)

        com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(context)
        com.tom_roush.pdfbox.pdmodel.PDDocument.load(file).use { doc ->
            assertEquals(1, doc.numberOfPages)
            assertEquals(1, doc.getPage(0).annotations.filterIsInstance<
                com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink>().size)
            assertEquals("Default Layout Outline", doc.documentCatalog.documentOutline!!.children().toList().single().title)
            assertEquals("alice", doc.documentCatalog.acroForm!!.fields.single { it.partialName == "user_name" }.getValueAsString())
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun surrogateBoundaryHeadingAndOverTallLayoutGenerateCompletePdf() {
        val title = "a".repeat(299) + "😀"
        val tallLayout = Block.Layout(
            390f, 2000f,
            listOf(
                LayoutElement.Rect(0f, 1950f, 200f, 40f, fill = "#FF0000"),
                LayoutElement.Text("Bottom text", 10f, 1955f, 100f, 20f, 14f),
            ),
        )
        val contract = PageContentContract(
            Meta("Surrogate and tall slice"),
            listOf(
                PageContent(listOf(Block.Heading(1, title))),
                PageContent(listOf(tallLayout)),
            ),
            emptyMap(),
        )
        val file = File(context.getExternalFilesDir(null), "acceptance/surrogate-tall.pdf")
        file.parentFile?.mkdirs()
        val stats = file.outputStream().use { output -> PdfForge.generate(contract, output) }
        assertEquals(2, stats.pages)
        assertEquals(1, stats.outlines)

        com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(context)
        com.tom_roush.pdfbox.pdmodel.PDDocument.load(file).use { doc ->
            assertEquals(2, doc.numberOfPages)
            assertEquals("a".repeat(299), doc.documentCatalog.documentOutline!!.children().toList().single().title)
        }
        val geometry = PageGeometry.from(contract.meta.print)
        val renderer = PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
        try {
            assertEquals(2, renderer.pageCount)
            val page = renderer.openPage(1)
            try {
                val bitmap = Bitmap.createBitmap(geometry.pageWidth, geometry.pageHeight, Bitmap.Config.ARGB_8888)
                try {
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                    val scale = geometry.contentHeight / 2000f
                    val left = geometry.contentLeft + (geometry.contentWidth - 390f * scale) / 2f
                    val probeX = (left + 150f * scale).roundToInt()
                    val probeY = (geometry.contentTop + 1970f * scale).roundToInt()
                    assertEquals("Over-tall slice bottom rect must render on PDF page 2",
                        Color.RED, bitmap.getPixel(probeX, probeY))
                } finally { bitmap.recycle() }
            } finally { page.close() }
        } finally { renderer.close() }
        assertEquals(0, RenderTaskRegistry.size())
    }

    private fun renderSinglePage(file: File): Bitmap {
        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val renderer = PdfRenderer(descriptor)
        try {
            assertEquals(1, renderer.pageCount)
            val page = renderer.openPage(0)
            try {
                val bitmap = Bitmap.createBitmap(298, 421, Bitmap.Config.ARGB_8888)
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                return bitmap
            } finally { page.close() }
        } finally {
            renderer.close()
            descriptor.close()
        }
    }

    @Test fun repeatedForcedGcAlwaysSettlesAndRegistryDrains() {
        repeat(10) { n ->
            val contract = PageContentContract(Meta("GC $n"), listOf(PageContent(listOf(
                Block.Paragraph(listOf(TextRun("GC regression guard $n"))),
            ))), emptyMap())
            File(context.cacheDir, "gc-$n.pdf").outputStream().use { output ->
                System.gc()
                PdfForge.generate(contract, output)
            }
        }
        assertEquals(0, RenderTaskRegistry.size())
    }

    @Test fun externalCancellationSettlesAndRegistryDrains() {
        val contract = PageContentContract(Meta("Cancellation"), (1..80).map { n ->
            PageContent(listOf(Block.Paragraph(listOf(TextRun("Cancellation page $n " + "content ".repeat(180))))))
        }, emptyMap())
        val task = RenderTask()
        val canceller = Executors.newSingleThreadScheduledExecutor()
        canceller.schedule({ task.cancel() }, 30, TimeUnit.MILLISECONDS)
        try {
            ByteArrayOutputStream().use { output ->
                try {
                    PdfForge.generate(contract, output, task = task)
                    fail("Cancellation must not produce a successful result")
                } catch (_: CancellationException) {
                    // Expected: the public handle settles with cancellation rather than hanging.
                }
            }
            assertTrue(task.cancellation.isCancelled)
            assertEquals(0, RenderTaskRegistry.size())
        } finally {
            canceller.shutdownNow()
        }
    }

    @Test fun failedOutputSettlesAndRegistryDrains() {
        val contract = PageContentContract(Meta("Failure"), listOf(PageContent(listOf(
            Block.Paragraph(listOf(TextRun("writer failure"))),
        ))), emptyMap())
        val task = RenderTask()
        val writes = AtomicInteger()
        val failing = object : ByteArrayOutputStream() {
            override fun write(value: Int) {
                writes.incrementAndGet()
                throw java.io.IOException("intentional output failure")
            }
            override fun write(buffer: ByteArray, offset: Int, length: Int) {
                writes.incrementAndGet()
                throw java.io.IOException("intentional output failure")
            }
        }
        try {
            PdfForge.generate(contract, failing, task = task)
            fail("Output failure must propagate")
        } catch (error: java.io.IOException) {
            assertEquals("intentional output failure", error.message)
            assertTrue("The platform must actually attempt an output write", writes.get() > 0)
        } finally {
            assertEquals(0, RenderTaskRegistry.size())
        }
    }
}
