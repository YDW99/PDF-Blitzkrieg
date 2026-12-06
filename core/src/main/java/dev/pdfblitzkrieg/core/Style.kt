package dev.pdfblitzkrieg.core

import android.content.res.AssetManager
import android.graphics.Color
import android.graphics.Typeface
import android.text.TextPaint

internal object Style {
    const val PAGE_WIDTH = 595
    const val PAGE_HEIGHT = 842
    const val MARGIN = 48
    const val CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
    const val CONTENT_BOTTOM = PAGE_HEIGHT - MARGIN

    fun paint(size: Float, color: Int = Color.rgb(17, 24, 39), bold: Boolean = false) = TextPaint().apply {
        isAntiAlias = true
        isSubpixelText = true
        textSize = size
        this.color = color
        typeface = Typeface.create(Typeface.DEFAULT, if (bold) Typeface.BOLD else Typeface.NORMAL)
    }

    fun parseColor(value: String): Int = Color.parseColor(value)
}

data class GenerationOptions(
    val memoryBudgetBytes: Long = 64L * 1024 * 1024,
    val estimatedChunkBytes: Long = 8L * 1024 * 1024,
    val preparerThreads: Int = defaultPreparerThreads(),
    /** App assets containing the OFL visual-text font; required only for CJK visual text. */
    val visualTextAssets: AssetManager? = null,
) {
    val queueCapacity: Int = (memoryBudgetBytes / estimatedChunkBytes)
        .toInt().coerceIn(2, 16)
    val maxInFlight: Int = preparerThreads + queueCapacity

    init {
        require(memoryBudgetBytes > 0 && estimatedChunkBytes > 0)
        require(preparerThreads in 1..4)
    }

    companion object {
        fun defaultPreparerThreads(): Int =
            (Runtime.getRuntime().availableProcessors() - 1).coerceIn(1, 4)
    }
}

data class GenerationStats(
    val pages: Int,
    val sizeBytes: Long,
    val durationMs: Long,
    val writerThread: String,
)
