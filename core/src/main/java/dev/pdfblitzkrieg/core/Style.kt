// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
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
    /** App assets containing the OFL visual-text font; required for CJK visual and CJK v3 structured text. */
    val visualTextAssets: AssetManager? = null,
    /** Optional application context and private work directory for PDFBox post-processing; internal defaults are used when omitted. */
    val linkContext: Context? = null,
    val temporaryDirectory: File? = null,
) {
    val queueCapacity: Int
    val maxInFlight: Int

    init {
        require(memoryBudgetBytes > 0 && estimatedChunkBytes > 0)
        require(preparerThreads in 1..4)
        queueCapacity = (memoryBudgetBytes / estimatedChunkBytes).coerceIn(2L, 16L).toInt()
        maxInFlight = preparerThreads + queueCapacity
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
    val outlines: Int = 0,
    val formFields: Int = 0,
)
