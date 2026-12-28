// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.Intent
import android.text.Html
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.Limits
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.PageContent
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.TextRun

data class SharedPayload(
    val title: String,
    val text: String,
    val truncatedInput: Boolean = false,
) {
    /**
     * Pure-JVM contract assembly, safe to run on a background worker thread. Bounded to native
     * page/block/character budgets so a large share never produces an over-budget single page.
     */
    fun toContract(): PageContentContract {
        val bounded = truncateCodePointSafe(text.trim(), MAX_INPUT_CHARS)
        val paragraphs = bounded.split(Regex("\\n\\s*\\n"))
            .asSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .flatMap { paragraph -> splitCodePointChunks(paragraph, MAX_PARAGRAPH_CHARS).asSequence() }
            .take(MAX_PARAGRAPH_COUNT)
            .toMutableList()
        val safeTitle = truncateCodePointSafe(title.trim().ifEmpty { "Shared page" }, 300)

        val pages = mutableListOf<PageContent>()
        var blockBudget = Limits.MAX_TOTAL_BLOCKS
        var paragraphIndex = 0
        val firstPageBlocks = ArrayList<Block>()
        firstPageBlocks.add(Block.Heading(1, safeTitle))
        blockBudget--
        if (paragraphs.isEmpty()) firstPageBlocks.add(Block.Paragraph(listOf(TextRun(" "))))
        while (paragraphIndex < paragraphs.size && blockBudget > 0 && pages.size < Limits.MAX_PAGES) {
            val pageBlocks = if (pages.isEmpty()) firstPageBlocks else ArrayList<Block>()
            val capacity = minOf(Limits.MAX_BLOCKS_PER_PAGE - pageBlocks.size, blockBudget)
            var added = 0
            while (added < capacity && paragraphIndex < paragraphs.size) {
                pageBlocks.add(Block.Paragraph(listOf(TextRun(paragraphs[paragraphIndex++]))))
                added++
            }
            blockBudget -= added
            pages.add(PageContent(pageBlocks))
        }
        if (pages.isEmpty()) pages.add(PageContent(firstPageBlocks))
        val outputTitle = if (paragraphIndex < paragraphs.size) "$safeTitle（内容超长已按预算截断）" else safeTitle
        return PageContentContract(Meta(outputTitle), pages, emptyMap())
    }

    companion object {
        const val MAX_INPUT_CHARS = 1_000_000
        const val MAX_PARAGRAPH_CHARS = 1_000_000
        const val MAX_PARAGRAPH_COUNT = 20_000

        fun truncateCodePointSafe(value: String, maxUtf16Units: Int): String {
            if (value.length <= maxUtf16Units) return value
            var end = maxUtf16Units.coerceAtMost(value.length)
            while (end > 0 && Character.isHighSurrogate(value[end - 1])) end--
            return value.substring(0, end)
        }

        private fun splitCodePointChunks(value: String, maxChars: Int): List<String> {
            if (value.length <= maxChars) return listOf(value)
            val chunks = ArrayList<String>((value.length / maxChars) + 1)
            var start = 0
            while (start < value.length) {
                var end = minOf(value.length, start + maxChars)
                while (end < value.length && end > start && Character.isHighSurrogate(value[end - 1])) end--
                if (end <= start) end = minOf(value.length, start + 2)
                chunks.add(value.substring(start, end))
                start = end
            }
            return chunks
        }
    }
}

object ShareInlet {
    private val supportedMimeTypes = setOf("text/plain", "text/html")

    fun extract(intent: Intent): SharedPayload? {
        if (intent.action != Intent.ACTION_SEND) return null
        val mime = intent.type?.substringBefore(';')?.trim()?.lowercase() ?: return null
        if (mime !in supportedMimeTypes) return null
        val rawHtml = intent.getStringExtra(Intent.EXTRA_HTML_TEXT)
        val raw: String = when {
            !intent.getCharSequenceExtra(Intent.EXTRA_TEXT).isNullOrEmpty() ->
                intent.getCharSequenceExtra(Intent.EXTRA_TEXT)!!.toString()
            rawHtml != null -> {
                val boundedHtml = SharedPayload.truncateCodePointSafe(rawHtml, SharedPayload.MAX_INPUT_CHARS * 2)
                Html.fromHtml(boundedHtml, Html.FROM_HTML_MODE_LEGACY).toString()
            }
            else -> return null
        }
        val boundedText = SharedPayload.truncateCodePointSafe(raw.trim(), SharedPayload.MAX_INPUT_CHARS)
        if (boundedText.isEmpty()) return null
        val wasTruncated = boundedText.length < raw.trim().length
        val title = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.let { SharedPayload.truncateCodePointSafe(it, 300) }
            ?: boundedText.lineSequence().firstOrNull()?.take(100)
            ?: "Shared page"
        return SharedPayload(title, boundedText, wasTruncated)
    }
}

object DeepLinkInlet {
    fun isGenerate(intent: Intent): Boolean {
        if (intent.action != Intent.ACTION_VIEW) return false
        val uri = intent.data ?: return false
        return (uri.scheme == "blitzkrieg" && uri.host == "generate") ||
            (uri.scheme == "pdfblitzkrieg" && uri.host == "connect")
    }

    fun rawToken(intent: Intent): String? = intent.data?.getQueryParameter("token")

    fun token(intent: Intent): String? = rawToken(intent)?.takeIf { TokenStore.isValidToken(it) }
}
