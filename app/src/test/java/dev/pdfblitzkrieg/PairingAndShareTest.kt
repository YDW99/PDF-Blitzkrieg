// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.Limits
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingAndShareTest {
    @Test fun tokenValidatorAcceptsOnlyAsciiBase64UrlAlphabet() {
        val valid = "A".repeat(43)
        assertTrue(isValidBridgeToken(valid))
        assertTrue(isValidBridgeToken("aB0-_".repeat(10).take(50)))
        assertFalse(isValidBridgeToken("A".repeat(31)))
        assertFalse(isValidBridgeToken("A".repeat(129)))
        assertFalse(isValidBridgeToken("中".repeat(40)))
        assertFalse(isValidBridgeToken("١".repeat(32))) // Arabic-Indic digits are Unicode digits, not ASCII
        assertFalse(isValidBridgeToken("１２３４５６７８９０".repeat(4))) // Full-width digits
        assertFalse(isValidBridgeToken("A".repeat(31) + "\n"))
        assertFalse(isValidBridgeToken("A".repeat(31) + "+"))
        assertTrue(TokenStore.isValidToken(valid))
        assertFalse(TokenStore.isValidToken("é".repeat(32)))
    }

    @Test fun differentDeepLinkTokenNeverAutoAdoptsBeforeConfirmation() {
        val current = "C".repeat(43)
        val attacker = "D".repeat(43)

        val different = decideBridgePairing(current, attacker)
        assertEquals(PairingMode.CONFIRM_REQUIRED, different.mode)
        assertEquals(attacker, different.candidateToken)

        val same = decideBridgePairing(current, current)
        assertEquals(PairingMode.START_ONLY, same.mode)
        assertEquals(null, same.candidateToken)

        val none = decideBridgePairing(current, null)
        assertEquals(PairingMode.START_ONLY, none.mode)

        val unicodeInvalid = decideBridgePairing(current, "中".repeat(40))
        assertEquals(PairingMode.START_ONLY, unicodeInvalid.mode)
        assertEquals(true, unicodeInvalid.invalidTokenProvided)
        assertEquals(null, unicodeInvalid.candidateToken)
    }

    @Test fun largeSharedPayloadIsChunkedIntoBoundedPagesAndBlocks() {
        val paragraphs = (0 until 5_000).joinToString("\n\n") { "第 $it 段 " + "内容测试 ".repeat(20) }
        val contract = SharedPayload("长文分享标题", paragraphs).toContract()

        assertTrue(contract.pages.size in 1..Limits.MAX_PAGES)
        val totalBlocks = contract.pages.sumOf { it.blocks.size }
        assertTrue(totalBlocks <= Limits.MAX_TOTAL_BLOCKS)
        contract.pages.forEach { page ->
            assertTrue(page.blocks.isNotEmpty())
            assertTrue(page.blocks.size <= Limits.MAX_BLOCKS_PER_PAGE)
            page.blocks.forEach { block ->
                if (block is Block.Paragraph) {
                    assertTrue(block.runs.isNotEmpty())
                    val text = block.runs.joinToString("") { it.text }
                    assertTrue(text.length <= SharedPayload.MAX_PARAGRAPH_CHARS)
                }
            }
        }
        assertTrue(contract.pages.first().blocks.first() is Block.Heading)
    }

    @Test fun singleHugeParagraphAndSurrogateBoundaryAreSafe() {
        // 600,000 emoji = 1,200,000 UTF-16 units, crossing the 1M boundary inside surrogate pairs.
        val huge = "😀".repeat(600_000)
        val safe = SharedPayload.truncateCodePointSafe(huge, SharedPayload.MAX_INPUT_CHARS)
        assertFalse(Character.isHighSurrogate(safe.last()))
        val contract = SharedPayload("Emoji 长文", safe).toContract()
        val paragraphChars = contract.pages.sumOf { page ->
            page.blocks.filterIsInstance<Block.Paragraph>().sumOf { p -> p.runs.sumOf { it.text.length } }
        }
        assertTrue(paragraphChars > 0 && paragraphChars <= SharedPayload.MAX_INPUT_CHARS)
        contract.pages.forEach { page -> assertTrue(page.blocks.size <= Limits.MAX_BLOCKS_PER_PAGE) }
        val totalBlocks = contract.pages.sumOf { it.blocks.size }
        assertTrue(totalBlocks <= Limits.MAX_TOTAL_BLOCKS)
    }
}
