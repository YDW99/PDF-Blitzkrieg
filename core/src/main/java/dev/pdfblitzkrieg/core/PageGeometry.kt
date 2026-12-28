// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

/** Standard paper sizes in PDF points (1/72 inch). */
enum class PaperSize(val shortName: String, val portraitWidth: Int, val portraitHeight: Int) {
    A4("a4", 595, 842),
    LETTER("letter", 612, 792);

    companion object {
        fun parse(value: String): PaperSize = entries.firstOrNull { it.shortName == value.lowercase() }
            ?: throw ContractException("Unsupported paper size")
    }
}

enum class PageOrientation(val shortName: String) {
    PORTRAIT("portrait"),
    LANDSCAPE("landscape");

    companion object {
        fun parse(value: String): PageOrientation = entries.firstOrNull { it.shortName == value.lowercase() }
            ?: throw ContractException("Unsupported page orientation")
    }
}

data class PageMargins(
    val top: Float = 48f,
    val right: Float = 48f,
    val bottom: Float = 48f,
    val left: Float = 48f,
)

/** User-visible print options. The browser and App use the same formulas and defaults. */
data class PrintOptions(
    val paper: PaperSize = PaperSize.A4,
    val orientation: PageOrientation = PageOrientation.PORTRAIT,
    val margins: PageMargins = PageMargins(),
    /** "all" or comma-separated one-based pages/ranges, for example "1-3,5". */
    val pageRange: String = "all",
)

/**
 * The only page-coordinate source used by preparation, drawing, footers, links and destinations.
 * The default bottom margin already contains the footer; no additional height is subtracted.
 */
data class PageGeometry(
    val paper: PaperSize = PaperSize.A4,
    val orientation: PageOrientation = PageOrientation.PORTRAIT,
    val margins: PageMargins = PageMargins(),
) {
    val pageWidth: Int = if (orientation == PageOrientation.PORTRAIT) paper.portraitWidth else paper.portraitHeight
    val pageHeight: Int = if (orientation == PageOrientation.PORTRAIT) paper.portraitHeight else paper.portraitWidth
    val contentLeft: Float = margins.left
    val contentTop: Float = margins.top
    val contentRight: Float = pageWidth - margins.right
    val contentBottom: Float = pageHeight - maxOf(margins.bottom, FOOTER_RESERVE)
    val contentWidth: Float = contentRight - contentLeft
    val contentHeight: Float = contentBottom - contentTop
    val footerX: Float = contentRight
    val footerBaselineY: Float = pageHeight - (margins.bottom / 2f).coerceIn(8f, 22f)

    init {
        val values = listOf(margins.top, margins.right, margins.bottom, margins.left)
        if (values.any { !it.isFinite() || it < 0f || it > MAX_MARGIN }) {
            throw ContractException("Page margins must be finite values between 0 and 144 pt")
        }
        if (contentWidth < MIN_CONTENT || contentHeight < MIN_CONTENT) {
            throw ContractException("Page margins leave less than 72 pt of content space")
        }
    }

    companion object {
        private const val FOOTER_RESERVE = 28f
        private const val MAX_MARGIN = 144f
        private const val MIN_CONTENT = 72f
        val DEFAULT = PageGeometry()

        fun from(options: PrintOptions): PageGeometry = PageGeometry(
            options.paper, options.orientation, options.margins,
        )
    }
}

/** Sorted, merged one-based intervals; an empty list means all pages and is never expanded. */
data class PageSelection(val intervals: List<IntRange> = emptyList()) {
    val selectsAll: Boolean get() = intervals.isEmpty()

    fun contains(oneBasedPage: Int): Boolean = selectsAll || intervals.any { oneBasedPage in it }

    fun canonical(): String = if (selectsAll) "all" else intervals.joinToString(",") { range ->
        if (range.first == range.last) range.first.toString() else "${range.first}-${range.last}"
    }

    companion object {
        private val single = Regex("^[0-9]+$")
        private val interval = Regex("^([0-9]+)-([0-9]+)$")

        fun parse(raw: String?): PageSelection {
            val value = raw?.trim().orEmpty()
            if (value.isEmpty() || value.equals("all", ignoreCase = true)) return PageSelection()
            val parts = value.split(',')
            if (parts.size > 100) throw ContractException("Too many page-range intervals")
            val parsed = parts.map { part ->
                val token = part.trim()
                val start: Int
                val end: Int
                when {
                    single.matches(token) -> {
                        start = token.toIntOrNull() ?: throw ContractException("Invalid page range")
                        end = start
                    }
                    interval.matches(token) -> {
                        val match = interval.matchEntire(token)!!
                        start = match.groupValues[1].toIntOrNull() ?: throw ContractException("Invalid page range")
                        end = match.groupValues[2].toIntOrNull() ?: throw ContractException("Invalid page range")
                    }
                    else -> throw ContractException("Invalid page range")
                }
                if (start < 1 || end < start || end > 100_000) throw ContractException("Invalid page range")
                start..end
            }.sortedBy { it.first }
            val merged = mutableListOf<IntRange>()
            parsed.forEach { range ->
                val previous = merged.lastOrNull()
                if (previous != null && range.first <= previous.last + 1) {
                    merged[merged.lastIndex] = previous.first..maxOf(previous.last, range.last)
                } else merged += range
            }
            return PageSelection(merged)
        }
    }
}
