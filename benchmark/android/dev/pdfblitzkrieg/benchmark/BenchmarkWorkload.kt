// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.benchmark

import java.security.MessageDigest

/** Neutral source fixture shared by core, bridge, and synthetic print adapter paths. */
object BenchmarkWorkload {
    const val PROFILE_ID = "neutral-text-table-v1"
    val PARAGRAPH: String = "Parallel preparation and serial writing. " + "Measured content. ".repeat(12)

    fun title(pages: Int) = "Benchmark $pages pages"
    fun heading(n: Int) = "Benchmark page $n"
    fun tableRows(n: Int): List<List<String>> = listOf(
        listOf("Page", "Path"),
        listOf(n.toString(), "Benchmark"),
    )

    fun canonicalPageText(n: Int): String = buildString {
        append(heading(n)).append('\n')
        append(PARAGRAPH).append('\n')
        tableRows(n).forEach { row -> append(row.joinToString("|")).append('\n') }
    }

    fun sha256(text: String): String = MessageDigest.getInstance("SHA-256")
        .digest(text.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
}
