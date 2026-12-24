package dev.pdfblitzkrieg.core

import android.content.Context
import android.content.res.AssetManager
import android.graphics.Color
import android.graphics.Typeface
import android.text.TextPaint
import java.io.File

internal object Style {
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
    /** Application context and private work directory required only for Contract v3 link output. */
    val linkContext: Context? = null,
    val temporaryDirectory: File? = null,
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
    val linkAnnotations: Int = 0,
    val internalDestinations: Int = 0,
)
