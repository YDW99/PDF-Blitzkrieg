package dev.pdfblitzkrieg

import android.content.Intent
import android.text.Html
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.PageContent
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.TextRun

data class SharedPayload(val title: String, val text: String) {
    fun toContract(): PageContentContract {
        val blocks = mutableListOf<Block>(Block.Heading(1, title))
        text.split(Regex("\\n\\s*\\n"))
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .forEach { blocks += Block.Paragraph(listOf(TextRun(it))) }
        if (blocks.size == 1) blocks += Block.Paragraph(listOf(TextRun(" ")))
        return PageContentContract(Meta(title), listOf(PageContent(blocks)), emptyMap())
    }
}

object ShareInlet {
    fun extract(intent: Intent): SharedPayload? {
        if (intent.action != Intent.ACTION_SEND) return null
        if (intent.type !in setOf("text/plain", "text/html")) return null
        val html = intent.getStringExtra(Intent.EXTRA_HTML_TEXT)
        val raw = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            ?: html?.let { Html.fromHtml(it, Html.FROM_HTML_MODE_LEGACY).toString() }
            ?: return null
        val text = raw.trim()
        if (text.isEmpty()) return null
        val title = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.take(300)
            ?: text.lineSequence().firstOrNull()?.take(100)
            ?: "Shared page"
        return SharedPayload(title, text)
    }
}

object DeepLinkInlet {
    fun isGenerate(intent: Intent): Boolean {
        if (intent.action != Intent.ACTION_VIEW) return false
        val uri = intent.data ?: return false
        return (uri.scheme == "blitzkrieg" && uri.host == "generate") ||
            (uri.scheme == "pdfblitzkrieg" && uri.host == "connect")
    }

    fun token(intent: Intent): String? = intent.data?.getQueryParameter("token")
        ?.takeIf { it.length in 32..128 && it.all { char -> char.isLetterOrDigit() || char in "-_" } }
}
