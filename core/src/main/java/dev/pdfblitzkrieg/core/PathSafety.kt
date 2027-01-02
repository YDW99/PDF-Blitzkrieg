// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.io.File
import java.io.IOException
import java.nio.file.Files

/** Truncates to at most [maxUtf16Units] UTF-16 code units without cutting a surrogate pair. */
internal fun truncateUtf16Safe(value: String, maxUtf16Units: Int): String {
    if (maxUtf16Units <= 0) return ""
    if (value.length <= maxUtf16Units) return value
    var end = minOf(value.length, maxUtf16Units)
    while (end > 0 && value[end - 1].isHighSurrogate()) end--
    return value.substring(0, end)
}

/** W17 path canonicalization helpers: all private work files stay inside their canonical app base directory. */
object PathSafety {
    private val safeFileNameChars = Regex("[^\\p{L}\\p{N}._-]+")

    fun safeOutputFileName(rawTitle: String, maxLength: Int = 80): String {
        require(maxLength in 1..200)
        return rawTitle.replace(safeFileNameChars, "-").trim('-', '.').take(maxLength).ifEmpty { "PDF-Blitzkrieg" }
    }

    fun normalizePrivateDirectory(dir: File): File {
        if (Files.isSymbolicLink(dir.toPath())) throw IOException("Private work directory must not be a symlink")
        val canonical = dir.canonicalFile
        if (canonical.exists() && !canonical.isDirectory) throw IOException("Work path is not a directory")
        if (!canonical.exists() && !canonical.mkdirs()) throw IOException("Cannot create private work directory")
        return canonical
    }

    /** Resolve a simple file name (no separators or traversal segments) under an existing base directory. */
    fun resolveChild(baseDir: File, childName: String): File {
        if (childName.isBlank() || childName == "." || childName == "..") {
            throw IOException("Invalid file name")
        }
        if (childName.contains('/') || childName.contains('\\') || childName.contains("..") ||
            childName.contains('\u0000') || childName.any { it.code < 0x20 }) {
            throw IOException("Path traversal or invalid separator in file name")
        }
        val base = normalizePrivateDirectory(baseDir)
        val child = File(base, childName).canonicalFile
        if (child.parentFile != base) throw IOException("Resolved file escapes private base directory")
        return child
    }

    fun assertWithinDirectory(baseDir: File, target: File): File {
        val base = normalizePrivateDirectory(baseDir)
        val canonicalTarget = target.canonicalFile
        val basePath = base.path
        if (!canonicalTarget.path.startsWith("$basePath${File.separator}")) {
            throw IOException("Path escapes canonical private base directory")
        }
        if (canonicalTarget.exists() && !canonicalTarget.isFile) {
            throw IOException("Expected regular file inside private directory")
        }
        return canonicalTarget
    }
}
