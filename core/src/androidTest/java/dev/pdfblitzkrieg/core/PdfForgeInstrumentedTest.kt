package dev.pdfblitzkrieg.core

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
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
