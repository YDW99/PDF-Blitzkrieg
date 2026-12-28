// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.apache.pdfbox.pdmodel.PDDocument
import org.junit.Assert.assertEquals
import org.junit.Ignore
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Ignore("ADR-001: Robolectric closes PdfDocument before first startPage; use L3 instrumentation")
class RobolectricPdfSpikeTest {
    @Test fun pdfDocumentBytesRoundTripThroughIndependentPdfBox() {
        val contract = PageContentContract(Meta("Spike"), (1..3).map { n ->
            PageContent(listOf(Block.Heading(1, "Page $n"), Block.Paragraph(listOf(TextRun("Native graphics round trip")))))
        }, emptyMap())
        val output = ByteArrayOutputStream()
        val stats = PdfForge.generate(contract, output)
        PDDocument.load(output.toByteArray()).use { assertEquals(3, it.numberOfPages) }
        assertEquals(3, stats.pages)
        assertEquals("PDF-Blitzkrieg-Writer", stats.writerThread)
        assertEquals(0, RenderTaskRegistry.size())
    }
}
