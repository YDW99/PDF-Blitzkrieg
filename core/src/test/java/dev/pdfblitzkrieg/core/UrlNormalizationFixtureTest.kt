// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * P1-1 cross-end fixture: values below are the exact strings emitted by the userscript
 * normalizeHttpUrl (userscript/src/contract-v4.ts) and verified in
 * userscript/test/v040-round10-review-fixes.test.mjs. Kotlin's java.net.URI must accept them
 * as sourceUrl and structured link URIs; the raw WHATWG href forms must stay rejected.
 */
class UrlNormalizationFixtureTest {
    private val fixtures = listOf(
        "https://example.com/wiki/Foo_[bar]" to "https://example.com/wiki/Foo_%5Bbar%5D",
        "https://example.com/a#x#y" to "https://example.com/a#x%23y",
        "https://example.com/a%b" to "https://example.com/a%25b",
        "https://example.com/a?q=a|b" to "https://example.com/a?q=a%7Cb",
        "https://example.com/a?q=a^b`c{d}e\\f" to "https://example.com/a?q=a%5Eb%60c%7Bd%7De%5Cf",
        "https://example.com/a[b]?x=[1]#f[2]#z" to "https://example.com/a%5Bb%5D?x=%5B1%5D#f%5B2%5D%23z",
        "https://[::1]/a" to "https://[::1]/a",
        "https://example.com:8080/a?x=1#f" to "https://example.com:8080/a?x=1#f",
        "https://example.com/é?q=中#片" to "https://example.com/%C3%A9?q=%E4%B8%AD#%E7%89%87",
        "https://example.com/a%20b?x=%zz" to "https://example.com/a%20b?x=%25zz",
        "https://example.com/a#a%23b" to "https://example.com/a#a%23b",
    )

    private fun encode(value: String): String = JSONObject.quote(value).let { it.substring(1, it.length - 1) }

    private fun contract(sourceUrl: String = "https://example.test/a", links: String = "[]"): String = """
        {"contract":"pdf-blitzkrieg/page-content","version":4,
         "meta":{"title":"url-fixture","sourceUrl":"${encode(sourceUrl)}"},"pages":[
           {"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":$links,"destinations":[]}]}
         ],"resources":{}}
    """.trimIndent()

    @Test fun jsNormalizedFixturesAreAcceptedAsSourceUrlAndStructuredLinkUri() {
        for ((_, normalized) in fixtures) {
            val parsedMeta = ContractParser.parse(contract(sourceUrl = normalized))
            assertEquals(normalized, parsedMeta.meta.sourceUrl)
            val link = """{"fragments":[{"x":1,"y":1,"width":20,"height":10}],"action":{"type":"uri","uri":"${encode(normalized)}"},"description":"L"}"""
            val parsedLink = ContractParser.parse(contract(links = "[$link]"))
            val action = (parsedLink.pages.single().blocks.single() as Block.Layout).links.single().action
            assertEquals(LayoutAction.Uri(normalized), action)
        }
    }

    @Test fun rawWhatwgHrefsWithBracketsExtraHashOrMalformedPercentStayRejected() {
        val raw = listOf(
            "https://example.com/wiki/Foo_[bar]",
            "https://example.com/a#x#y",
            "https://example.com/a%b",
            "https://example.com/a?q=a|b",
            "https://example.com/a?q=a^b`c{d}e\\f",
        )
        for (uri in raw) {
            val link = """{"fragments":[{"x":1,"y":1,"width":20,"height":10}],"action":{"type":"uri","uri":"${encode(uri)}"},"description":"L"}"""
            try {
                ContractParser.parse(contract(links = "[$link]"))
                throw AssertionError("Expected ContractException for raw href $uri")
            } catch (_: ContractException) {
                // expected: userscript must normalize before sending
            }
        }
    }
}
