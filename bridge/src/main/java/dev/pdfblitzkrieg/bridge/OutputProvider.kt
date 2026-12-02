package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.GenerationStats
import java.io.OutputStream

data class OutputResult(val uri: String, val sizeBytes: Long, val durationMs: Long, val pages: Int)

interface OutputTransaction {
    val outputStream: OutputStream
    fun commit(stats: GenerationStats): OutputResult
    fun abort()
}

interface OutputProvider {
    fun create(title: String): OutputTransaction
}
