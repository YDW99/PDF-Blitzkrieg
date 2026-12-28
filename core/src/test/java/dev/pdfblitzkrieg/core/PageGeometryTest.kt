// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageGeometryTest {
    @Test fun defaultGeometryPreservesFrozenA4Baseline() {
        val geometry = PageGeometry.DEFAULT
        assertEquals(595, geometry.pageWidth)
        assertEquals(842, geometry.pageHeight)
        assertEquals(48f, geometry.contentLeft, 0f)
        assertEquals(48f, geometry.contentTop, 0f)
        assertEquals(547f, geometry.contentRight, 0f)
        assertEquals(794f, geometry.contentBottom, 0f)
        assertEquals(499f, geometry.contentWidth, 0f)
        assertEquals(746f, geometry.contentHeight, 0f)
        assertEquals(547f, geometry.footerX, 0f)
        assertEquals(820f, geometry.footerBaselineY, 0f)
    }

    @Test fun standardPaperAndOrientationShareExactContentFormulas() {
        val letter = PageGeometry(PaperSize.LETTER)
        assertEquals(612, letter.pageWidth)
        assertEquals(792, letter.pageHeight)
        assertEquals(516f, letter.contentWidth, 0f)
        assertEquals(696f, letter.contentHeight, 0f)

        val landscape = PageGeometry(PaperSize.A4, PageOrientation.LANDSCAPE)
        assertEquals(842, landscape.pageWidth)
        assertEquals(595, landscape.pageHeight)
        assertEquals(746f, landscape.contentWidth, 0f)
        assertEquals(499f, landscape.contentHeight, 0f)
    }

    @Test fun zeroAndAsymmetricMarginsReserveFooterWithoutColliding() {
        val zero = PageGeometry(margins = PageMargins(0f, 0f, 0f, 0f))
        assertEquals(595f, zero.contentWidth, 0f)
        assertEquals(814f, zero.contentHeight, 0f)
        assertEquals(834f, zero.footerBaselineY, 0f)
        assertTrue(zero.footerBaselineY > zero.contentBottom)

        val custom = PageGeometry(margins = PageMargins(10f, 20f, 30f, 40f))
        assertEquals(40f, custom.contentLeft, 0f)
        assertEquals(10f, custom.contentTop, 0f)
        assertEquals(575f, custom.contentRight, 0f)
        assertEquals(812f, custom.contentBottom, 0f)
        assertEquals(535f, custom.contentWidth, 0f)
        assertEquals(802f, custom.contentHeight, 0f)
        assertEquals(827f, custom.footerBaselineY, 0f)
    }

    @Test(expected = ContractException::class)
    fun rejectsNegativeMargins() {
        PageGeometry(margins = PageMargins(left = -1f))
    }

    @Test fun acceptsMaximumMarginsWithAdequateContentOnStandardPaper() {
        val geometry = PageGeometry(margins = PageMargins(top = 144f, bottom = 144f, left = 144f, right = 144f))
        assertEquals(307f, geometry.contentWidth, 0f)
        assertEquals(554f, geometry.contentHeight, 0f)
    }

    @Test fun pageRangesAreOneBasedMergedAndDeduplicatedWithoutExpansion() {
        val selection = PageSelection.parse(" 1-3, 2,5,4-5,8-10,9 ")
        assertEquals("1-5,8-10", selection.canonical())
        assertFalse(selection.selectsAll)
        assertTrue(selection.contains(1))
        assertTrue(selection.contains(5))
        assertFalse(selection.contains(6))
        assertTrue(selection.contains(10))
        assertFalse(selection.contains(11))
        assertTrue(PageSelection.parse("ALL").selectsAll)
        assertTrue(PageSelection.parse("").selectsAll)
        assertEquals("100000", PageSelection.parse("100000").canonical())
    }

    @Test fun invalidPageRangesAreRejected() {
        val invalid = listOf("0", "-1", "3-1", "1,,2", "1-", "1-100001", "1;2")
        invalid.forEach { value ->
            var rejected = false
            try { PageSelection.parse(value) } catch (_: ContractException) { rejected = true }
            assertTrue("Expected rejection: $value", rejected)
        }
    }

    @Test fun droppedDestinationPagesRemoveOnlyAffectedInternalLinks() {
        val external = PreparedLink(emptyList(), LayoutAction.Uri("https://example.test"), "external")
        val retained = PreparedLink(emptyList(), LayoutAction.GoTo("kept"), "retained")
        val dropped = PreparedLink(emptyList(), LayoutAction.GoTo("dropped"), "dropped")
        val filtered = retainAvailableDestinations(listOf(
            WrittenPage(listOf(external, retained, dropped), listOf(PreparedDestination("kept", 10f))),
            WrittenPage(emptyList(), emptyList()),
        ))
        assertEquals(listOf(external, retained), filtered[0].links)
        assertEquals("kept", filtered[0].destinations.single().id)
    }
}
