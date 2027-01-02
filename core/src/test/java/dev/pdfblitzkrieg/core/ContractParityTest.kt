// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Cross-language round-trip gate (FEA-03): real browser-captured contracts serialized by
 * the userscript must 100% pass the authoritative Kotlin ContractParser on pure JVM.
 */
class ContractParityTest {
    private fun contractParityDir(): File {
        val moduleRelative = File("src/test/resources/contract-parity")
        if (moduleRelative.isDirectory) return moduleRelative
        val resourceUrl = javaClass.getResource("/contract-parity")
        if (resourceUrl != null && resourceUrl.protocol == "file") {
            return File(resourceUrl.toURI())
        }
        return moduleRelative
    }

    @Test fun realBrowserExportedContractsAllParseWithMatchingLinksAndPositivePages() {
        val dir = contractParityDir()
        assertTrue("Missing contract-parity fixture directory: ${dir.absolutePath}", dir.isDirectory)
        val fixtures = dir.listFiles()?.filter { file -> file.isFile && file.extension.equals("json", ignoreCase = true) }
            .orEmpty().sortedBy { it.name }
        assertTrue("Expected at least 5 contract-parity JSON fixtures, got ${fixtures.size}", fixtures.size >= 5)

        for (file in fixtures) {
            val text = file.readText(Charsets.UTF_8)
            val contract = try {
                ContractParser.parse(text)
            } catch (error: Throwable) {
                throw AssertionError("Contract parity fixture failed ContractParser.parse: ${file.name}", error)
            }
            assertTrue("Fixture ${file.name} must have positive page count", contract.pages.isNotEmpty())
            assertEquals(4, contract.version)
            assertEquals(setOf(4), ContractParser.SUPPORTED_VERSIONS)

            // Independently count link/fragment entries in the raw JSON to prove none are dropped.
            val root = JSONObject(text)
            val pagesJson = root.getJSONArray("pages")
            var expectedLinks = 0
            var expectedFragments = 0
            for (pageIndex in 0 until pagesJson.length()) {
                val blocks = pagesJson.getJSONObject(pageIndex).optJSONArray("blocks") ?: continue
                for (blockIndex in 0 until blocks.length()) {
                    val block = blocks.getJSONObject(blockIndex)
                    val links = block.optJSONArray("links") ?: continue
                    expectedLinks += links.length()
                    for (linkIndex in 0 until links.length()) {
                        expectedFragments += links.getJSONObject(linkIndex).getJSONArray("fragments").length()
                    }
                }
            }
            val parsedLayouts = contract.pages.flatMap { page -> page.blocks.filterIsInstance<Block.Layout>() }
            val parsedLinks = parsedLayouts.sumOf { it.links.size }
            val parsedFragments = parsedLayouts.sumOf { layout -> layout.links.sumOf { it.fragments.size } }
            assertEquals("Link count mismatch in ${file.name}", expectedLinks, parsedLinks)
            assertEquals("Link fragment count mismatch in ${file.name}", expectedFragments, parsedFragments)
            contract.pages.forEach { page ->
                page.blocks.filterIsInstance<Block.Layout>().forEach { layout ->
                    layout.links.forEach { link ->
                        assertTrue("Every parsed link must keep non-empty fragments", link.fragments.isNotEmpty())
                    }
                }
            }
        }
    }
}
