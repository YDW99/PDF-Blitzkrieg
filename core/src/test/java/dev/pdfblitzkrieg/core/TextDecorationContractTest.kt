// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** v0.3.16: structured text carries the browser's CSS text-decoration painting hints. */
class TextDecorationContractTest {
    private fun contract(extraJson: String) = """
        {"contract":"pdf-blitzkrieg/page-content","version":3,
         "meta":{"title":"Decoration","layout":"structured"},
         "pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
           {"type":"text","text":"¥268","x":10,"y":20,"width":40,"height":18,"fontSize":12,
            "bold":false,"italic":false,"color":"#FF666666"$extraJson}
         ]}]}],"resources":{}}
    """.trimIndent()

    private fun parseText(decoration: String? = null, colorJson: String? = null): LayoutElement.Text {
        val extra = buildString {
            if (decoration != null) append(",\"textDecoration\":\"").append(decoration).append("\"")
            if (colorJson != null) append(",\"textDecorationColor\":").append(colorJson)
        }
        val parsed = ContractParser.parse(contract(extra))
        return parsed.pages.single().blocks.single().let { (it as Block.Layout).elements.single() as LayoutElement.Text }
    }

    @Test fun absentDecorationKeepsLegacyDefaults() {
        val text = parseText()
        assertEquals("", text.textDecoration)
        assertNull(text.textDecorationColor)
    }

    @Test fun parsesLineThroughWithExplicitColor() {
        val text = parseText(decoration = "line-through", colorJson = "\"#FF666666\"")
        assertEquals("line-through", text.textDecoration)
        assertEquals("#FF666666", text.textDecorationColor)
    }

    @Test fun normalizesDecorationTokensToStableOrder() {
        assertEquals("line-through underline", parseText(decoration = " underline  line-through underline ").textDecoration)
        assertEquals("underline", parseText(decoration = "underline").textDecoration)
    }

    @Test fun rejectsUnknownDecorationToken() {
        try {
            parseText(decoration = "blink")
            fail("blink must be rejected")
        } catch (_: ContractException) {
            // expected
        }
    }

    @Test fun rejectsMalformedDecorationColor() {
        for (bad in listOf("\"red\"", "\"#12345\"", "123")) {
            try {
                parseText(decoration = "underline", colorJson = bad)
                fail("textDecorationColor=$bad must be rejected")
            } catch (_: ContractException) {
                assertTrue(true)
            }
        }
    }

    @Test fun defaultsKeepTextEqualityBackwardsCompatible() {
        val plain = LayoutElement.Text("¥219", 10f, 40f, 40f, 18f, 12f, false, false, "#FF0086F6")
        assertEquals(plain, plain.copy())
        assertEquals("", plain.textDecoration)
        assertNull(plain.textDecorationColor)
    }
}