// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.math.BigDecimal
import org.json.JSONArray
import org.json.JSONObject

/** The only integration contract accepted by the App. No URL is ever dereferenced. */
data class PageContentContract(
    val meta: Meta,
    val pages: List<PageContent>,
    val resources: Map<String, ImageResource>,
    val version: Int = 4,
    val losses: List<LossEntry> = emptyList(),
    val attestation: ContractAttestation = ContractAttestation(),
) {
    val contract: String = CONTRACT_NAME

    companion object { const val CONTRACT_NAME = "pdf-blitzkrieg/page-content" }
}

data class Meta(
    val title: String,
    val sourceUrl: String = "",
    val createdAt: String = "",
    val layout: String = "",
    val print: PrintOptions = PrintOptions(),
    val scriptVersion: String = "",
    val captureMode: String = "semantic",
    val coverageClass: String = "U_sem",
    val envelope: SnapshotEnvelope = SnapshotEnvelope(),
    val risk: ModeRiskRecord = ModeRiskRecord(),
    /** Non-empty trusted raster provider id; required before claiming U_ref or visual-complete. */
    val trustedSurface: String = "",
)
data class PageContent(val blocks: List<Block>)
data class ImageResource(val mime: String, val data: String)

sealed interface Block {
    data class Heading(val level: Int, val text: String) : Block
    data class Paragraph(val runs: List<TextRun>) : Block
    data class Image(
        val ref: String,
        val widthHint: Int,
        val sourceWidth: Float = 0f,
        val sourceHeight: Float = 0f,
        val textRuns: List<VisualTextRun> = emptyList(),
    ) : Block
    data class Table(val rows: List<List<String>>, val headerRow: Boolean) : Block

    /** Contract v4: one browser-laid-out source slice, painted as an ordered display list. */
    data class Layout(
        val sourceWidth: Float,
        val sourceHeight: Float,
        val elements: List<LayoutElement>,
        val links: List<LayoutLink> = emptyList(),
        val destinations: List<LayoutDestination> = emptyList(),
        val headings: List<LayoutHeading> = emptyList(),
        val formFields: List<LayoutFormField> = emptyList(),
    ) : Block
}

/** A line fragment, not a bounding box around an entire multi-line anchor. */
data class SourceRect(val x: Float, val y: Float, val width: Float, val height: Float)

sealed interface LayoutAction {
    data class Uri(val uri: String) : LayoutAction
    data class GoTo(val destinationId: String) : LayoutAction
}

data class LayoutLink(
    val fragments: List<SourceRect>,
    val action: LayoutAction,
    val description: String = "",
)

data class LayoutDestination(val id: String, val y: Float)

sealed interface LayoutElement {
    val x: Float
    val y: Float
    val width: Float
    val height: Float

    data class Text(
        val text: String,
        override val x: Float,
        override val y: Float,
        override val width: Float,
        override val height: Float,
        val fontSize: Float,
        val bold: Boolean = false,
        val italic: Boolean = false,
        val color: String = "#111111",
        /** True (legacy default) = browser clipped this line horizontally; false = let the wider bundled font overhang. */
        val clipX: Boolean = true,
        /** Canonical CSS text-decoration-line tokens actually painted ("underline", "line-through"; space-joined). */
        val textDecoration: String = "",
        /** Optional #RRGGBB/#AARRGGBB decoration color; null means "same as text color". */
        val textDecorationColor: String? = null,
        /** Contract v4 W14/W15 display-list v2 fields. */
        val opacity: Float = 1f,
        val letterSpacing: Float = 0f,
        val textTransform: String = "",
        val writingMode: String = "horizontal-tb",
        /** True only for semantic overlay text intentionally painted beneath an opaque raster frame. */
        val underlayText: Boolean = false,
        /** Classified CSS family ("serif"/"sans-serif"/"monospace"); empty = legacy sans default. */
        val fontFamily: String = "",
        /** CSS text-decoration-style token for decorations ("solid"/"dotted"/"dashed"/"double"). */
        val textDecorationStyle: String = "",
    ) : LayoutElement

    data class Image(
        val ref: String,
        override val x: Float,
        override val y: Float,
        override val width: Float,
        override val height: Float,
        val role: String = "image",
        val fit: String = "fill",
        val radius: Float = 0f,
        /** Optional vertical CSS mask (page/slice-space): clipped to [maskTop, maskBottom]. */
        val maskTop: Float? = null,
        val maskBottom: Float? = null,
        /** Alpha 1 above fadeStart, linear to 0 at fadeEnd, 0 below fadeEnd. */
        val fadeStart: Float? = null,
        val fadeEnd: Float? = null,
        /** Optional ancestor-overflow/viewport clip box (page/slice-space); keeps aspect when clipped. */
        val clipLeft: Float? = null,
        val clipTop: Float? = null,
        val clipRight: Float? = null,
        val clipBottom: Float? = null,
        val opacity: Float = 1f,
    ) : LayoutElement

    data class Rect(
        override val x: Float,
        override val y: Float,
        override val width: Float,
        override val height: Float,
        val fill: String? = null,
        val stroke: String? = null,
        val strokeWidth: Float = 0f,
        val radius: Float = 0f,
        val opacity: Float = 1f,
        /** CSS border-style token for stroke/bar patterns ("dotted"/"dashed"/"double"); empty = solid. */
        val strokeStyle: String = "",
    ) : LayoutElement
}

data class TextRun(val text: String, val bold: Boolean = false, val size: Float = 16f, val color: String = "#111111")

/** A browser-laid-out line in the source coordinate system of a legacy visual image block. */
data class VisualTextRun(
    val text: String,
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
    val fontSize: Float,
    val bold: Boolean = false,
)

open class ContractException(message: String) : IllegalArgumentException(message)
class UnsupportedContractVersion(val requested: Int) : ContractException(
    "Unsupported contract version: $requested; Contract v4 only (supportedVersions=[4]). " +
        "Please upgrade to PDF Blitzkrieg v0.4.0+ (请升级 App 与油猴脚本至 v0.4.0 及以上以支持 Contract v4)",
)
class ImageLimitException(
    ref: String,
    detail: String = "Image exceeds 5 MiB: $ref",
) : ContractException(detail)

object Limits {
    const val REQUEST_BYTES: Long = 50L * 1024 * 1024
    const val IMAGE_BYTES: Long = 5L * 1024 * 1024
    const val MAX_PAGES = 500
    const val MAX_BLOCKS_PER_PAGE = 2_000
    const val MAX_TOTAL_BLOCKS = 20_000
    const val MAX_VISUAL_TEXT_RUNS_PER_IMAGE = 2_000
    const val MAX_VISUAL_TEXT_RUNS = 30_000
    const val MAX_VISUAL_TEXT_CHARS = 600_000
    const val MAX_VISUAL_TEXT_RUN_CHARS = 2_000
    const val MAX_LAYOUT_ELEMENTS_PER_PAGE = 4_000
    const val MAX_LAYOUT_ELEMENTS = 30_000
    const val MAX_LAYOUT_TEXT_CHARS = 600_000
    const val MAX_LAYOUT_LINKS_PER_PAGE = 1_000
    const val MAX_LAYOUT_LINKS = 10_000
    const val MAX_LINK_FRAGMENTS_PER_LINK = 64
    const val MAX_LINK_FRAGMENTS = 30_000
    const val MAX_LAYOUT_DESTINATIONS_PER_PAGE = 500
    const val MAX_LAYOUT_DESTINATIONS = 5_000
    const val MAX_LINK_URI_CHARS = 8_192
    const val MAX_LINK_DESCRIPTION_CHARS = 500
    const val MAX_DESTINATION_ID_CHARS = 128
    const val MAX_LOSS_ENTRIES = 10_000
    const val MAX_LOSS_REASON_CHARS = 500
    const val MAX_LAYOUT_HEADINGS_PER_PAGE = 200
    const val MAX_LAYOUT_HEADINGS = 2_000
    const val MAX_LAYOUT_FORM_FIELDS_PER_PAGE = 200
    const val MAX_LAYOUT_FORM_FIELDS = 2_000
    const val MAX_OUTLINE_TITLE_CHARS = 300
}

private val supportedColor = Regex("^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")
private val TEXT_DECORATION_TOKENS = setOf("underline", "line-through")
private val supportedDestinationId = Regex("^[A-Za-z0-9._:-]{1,128}$")
private val supportedUriSchemes = setOf("http", "https", "mailto", "tel")
private val MAILTO_FORBIDDEN_RE = Regex("(?i)%0d|%0a|%00")
private val TEL_NUMBER_RE = Regex("^[+0-9()*#.\\-]{3,40}$")
private val supportedImageMimes = setOf("image/png", "image/jpeg", "image/webp")

internal fun strictIntegerValue(raw: Any?, field: String): Int {
    if (raw !is Number) throw ContractException("$field must be an integer")
    return try {
        BigDecimal(raw.toString()).intValueExact()
    } catch (_: Exception) {
        throw ContractException("$field must be an integer")
    }
}

internal fun stringField(json: JSONObject, key: String, default: String): String {
    if (!json.has(key) || json.isNull(key)) return default
    return json.opt(key) as? String ?: throw ContractException("$key must be a string")
}

internal fun strictInt(json: JSONObject, key: String, default: Int): Int {
    if (!json.has(key) || json.isNull(key)) return default
    return strictIntegerValue(json.opt(key), key)
}

/**
 * Exact Base64 size precheck before decoding: ASCII whitespace is ignored, padding must be
 * terminal (0..2 '=' characters), length must be a multiple of 4, and decoded bytes must not
 * exceed IMAGE_BYTES (without tolerance slack).
 */
internal fun precheckBase64ImageSize(data: String, ref: String): Long {
    var effective = 0L
    var padding = 0
    var sawPadding = false
    for (char in data) {
        when {
            char == ' ' || char == '\t' || char == '\r' || char == '\n' -> continue
            char == '=' -> {
                sawPadding = true
                padding++
            }
            char in 'A'..'Z' || char in 'a'..'z' || char in '0'..'9' || char == '+' || char == '/' -> {
                if (sawPadding) throw ContractException("Invalid base64 image data: $ref")
            }
            else -> throw ContractException("Invalid base64 image data: $ref")
        }
        effective++
    }
    if (effective == 0L || effective % 4L != 0L || padding !in 0..2) {
        throw ContractException("Invalid base64 image data: $ref")
    }
    val decodedBytes = (effective / 4L) * 3L - padding
    if (decodedBytes > Limits.IMAGE_BYTES) throw ImageLimitException(ref)
    return decodedBytes
}

internal fun validateVisualText(image: Block.Image) {
    if (image.textRuns.isEmpty() && image.sourceWidth == 0f && image.sourceHeight == 0f) return
    if (!image.sourceWidth.isFinite() || !image.sourceHeight.isFinite() ||
        image.sourceWidth < 1f || image.sourceHeight < 1f ||
        image.sourceWidth > 2_000_000f || image.sourceHeight > 2_000_000f) {
        throw ContractException("Invalid visual source dimensions: ${image.ref}")
    }
    if (image.textRuns.size > Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE) {
        throw ContractException("Too many visual text runs: ${image.ref}")
    }
    image.textRuns.forEach { run ->
        if (run.text.isBlank() || run.text.length > Limits.MAX_VISUAL_TEXT_RUN_CHARS ||
            !run.x.isFinite() || !run.y.isFinite() || !run.width.isFinite() ||
            !run.height.isFinite() || !run.fontSize.isFinite() ||
            run.x < 0f || run.y < 0f || run.width <= 0f || run.height <= 0f ||
            run.fontSize !in 1f..512f ||
            run.x + run.width > image.sourceWidth + 0.5f ||
            run.y + run.height > image.sourceHeight + 0.5f) {
            throw ContractException("Invalid visual text run: ${image.ref}")
        }
    }
}

internal fun validateSourceRect(rect: SourceRect, layout: Block.Layout) {
    val geometry = listOf(rect.x, rect.y, rect.width, rect.height)
    if (geometry.any { !it.isFinite() || Math.abs(it) > 2_000_000f } ||
        rect.width <= 0f || rect.height <= 0f ||
        rect.x >= layout.sourceWidth || rect.x + rect.width <= 0f ||
        rect.y >= layout.sourceHeight || rect.y + rect.height <= 0f) {
        throw ContractException("Invalid structured link geometry")
    }
}

internal fun validateLinkAction(action: LayoutAction) {
    when (action) {
        is LayoutAction.GoTo -> if (!supportedDestinationId.matches(action.destinationId)) {
            throw ContractException("Invalid structured destination id")
        }
        is LayoutAction.Uri -> {
            val value = action.uri
            if (value.isBlank() || value.length > Limits.MAX_LINK_URI_CHARS ||
                value.any { it.code <= 0x20 || it.code == 0x7f }) {
                throw ContractException("Invalid structured link URI")
            }
            val parsed = try { java.net.URI(value) } catch (_: Exception) {
                throw ContractException("Invalid structured link URI")
            }
            val scheme = parsed.scheme?.lowercase()
            val ok = when (scheme) {
                "http", "https" -> parsed.isAbsolute && !parsed.rawSchemeSpecificPart.isNullOrBlank() &&
                    !parsed.host.isNullOrBlank() && parsed.userInfo == null && parsed.port in -1..65_535
                "mailto" -> {
                    // mailto is an opaque URI (host == null): inspect the raw scheme-specific part so
                    // percent-encoded CR/LF/NUL cannot hide as decoded whitespace.
                    val ssp = parsed.rawSchemeSpecificPart.orEmpty()
                    val qIndex = ssp.indexOf('?')
                    val addr = if (qIndex >= 0) ssp.substring(0, qIndex) else ssp
                    val query = if (qIndex >= 0) ssp.substring(qIndex + 1) else ""
                    parsed.isAbsolute && parsed.rawFragment == null && addr.isNotBlank() && addr.contains("@") && !addr.contains("/") &&
                        !MAILTO_FORBIDDEN_RE.containsMatchIn(ssp) &&
                        query.all { it.code > 0x20 && it.code != 0x7f } && parsed.userInfo == null
                }
                "tel" -> parsed.isAbsolute && parsed.rawFragment == null &&
                    TEL_NUMBER_RE.matches(parsed.rawSchemeSpecificPart.orEmpty()) && parsed.userInfo == null
                else -> false
            }
            if (!ok) throw ContractException("Unsupported structured link URI")
        }
    }
}

internal fun validateLayout(layout: Block.Layout) {
    if (!layout.sourceWidth.isFinite() || !layout.sourceHeight.isFinite() ||
        layout.sourceWidth < 1f || layout.sourceHeight < 1f ||
        layout.sourceWidth > 2_000_000f || layout.sourceHeight > 2_000_000f) {
        throw ContractException("Invalid structured source dimensions")
    }
    if (layout.elements.size > Limits.MAX_LAYOUT_ELEMENTS_PER_PAGE) {
        throw ContractException("Too many structured elements on page")
    }
    layout.elements.forEach { element ->
        val geometry = listOf(element.x, element.y, element.width, element.height)
        if (geometry.any { !it.isFinite() || Math.abs(it) > 2_000_000f } ||
            element.width <= 0f || element.height <= 0f ||
            element.x >= layout.sourceWidth || element.x + element.width <= 0f ||
            element.y >= layout.sourceHeight || element.y + element.height <= 0f) {
            throw ContractException("Invalid structured element geometry")
        }
        when (element) {
            is LayoutElement.Text -> {
                if (element.text.isBlank() || element.text.length > Limits.MAX_VISUAL_TEXT_RUN_CHARS ||
                    !element.fontSize.isFinite() || element.fontSize !in 1f..512f ||
                    !supportedColor.matches(element.color) ||
                    (element.textDecoration.isNotEmpty() &&
                        element.textDecoration.split(" ").any { it !in TEXT_DECORATION_TOKENS }) ||
                    (element.textDecorationColor != null && !supportedColor.matches(element.textDecorationColor)) ||
                    !element.opacity.isFinite() || element.opacity !in 0f..1f ||
                    !element.letterSpacing.isFinite() || kotlin.math.abs(element.letterSpacing) > 100f ||
                    element.textTransform !in ContractV4Schema.TEXT_TRANSFORMS ||
                    element.writingMode !in ContractV4Schema.WRITING_MODES ||
                    element.fontFamily !in setOf("", "serif", "sans-serif", "monospace") ||
                    element.textDecorationStyle !in setOf("", "solid", "dotted", "dashed", "double")) {
                    throw ContractException("Invalid structured text element")
                }
            }
            is LayoutElement.Image -> {
                if (element.role !in setOf("image", "icon", "fallback", "raster") ||
                    element.fit !in setOf("fill", "cover", "contain") ||
                    !element.opacity.isFinite() || element.opacity !in 0f..1f ||
                    !element.radius.isFinite() || element.radius < 0f || element.radius > 2_000_000f) {
                    throw ContractException("Invalid structured image element")
                }
                val maskValues = listOf(element.maskTop, element.maskBottom, element.fadeStart, element.fadeEnd)
                if (maskValues.any { it != null }) {
                    val top = element.maskTop
                    val bottom = element.maskBottom
                    val from = element.fadeStart
                    val to = element.fadeEnd
                    if (top == null || bottom == null || from == null || to == null ||
                        maskValues.any { it == null || !it.isFinite() || Math.abs(it) > 2_000_000f } ||
                        bottom <= top || to < from || from < top || to > bottom) {
                        throw ContractException("Invalid structured image mask")
                    }
                }
                val clipValues = listOf(element.clipLeft, element.clipTop, element.clipRight, element.clipBottom)
                if (clipValues.any { it != null }) {
                    val left = element.clipLeft
                    val top = element.clipTop
                    val right = element.clipRight
                    val bottom = element.clipBottom
                    if (left == null || top == null || right == null || bottom == null ||
                        clipValues.any { it == null || !it.isFinite() || Math.abs(it) > 2_000_000f } ||
                        right <= left || bottom <= top) {
                        throw ContractException("Invalid structured image clip")
                    }
                }
            }
            is LayoutElement.Rect -> {
                if ((element.fill == null && element.stroke == null) ||
                    (element.fill != null && !supportedColor.matches(element.fill)) ||
                    (element.stroke != null && !supportedColor.matches(element.stroke)) ||
                    !element.strokeWidth.isFinite() || element.strokeWidth !in 0f..512f ||
                    !element.opacity.isFinite() || element.opacity !in 0f..1f ||
                    !element.radius.isFinite() || element.radius !in 0f..2_000_000f ||
                    element.strokeStyle !in setOf("", "solid", "dotted", "dashed", "double")) {
                    throw ContractException("Invalid structured decoration")
                }
            }
        }
    }
    if (layout.links.size > Limits.MAX_LAYOUT_LINKS_PER_PAGE ||
        layout.destinations.size > Limits.MAX_LAYOUT_DESTINATIONS_PER_PAGE) {
        throw ContractException("Too many structured links or destinations on page")
    }
    layout.links.forEach { link ->
        if (link.fragments.isEmpty() || link.fragments.size > Limits.MAX_LINK_FRAGMENTS_PER_LINK ||
            link.description.length > Limits.MAX_LINK_DESCRIPTION_CHARS ||
            link.description.any { it.code < 0x09 || it.code in 11..31 || it.code == 0x7F }) {
            throw ContractException("Invalid structured link")
        }
        link.fragments.forEach { validateSourceRect(it, layout) }
        validateLinkAction(link.action)
    }
    layout.destinations.forEach { destination ->
        if (!supportedDestinationId.matches(destination.id) || !destination.y.isFinite() ||
            destination.y < 0f || destination.y > layout.sourceHeight) {
            throw ContractException("Invalid structured destination")
        }
    }
    ContractV4Schema.validateHeadings(layout.headings, layout.sourceHeight)
    ContractV4Schema.validateFormFields(layout.formFields, layout)
}

private class BudgetAccumulator {
    var totalBlocks = 0
    var layoutElements = 0L
    var layoutCharacters = 0L
    var visualRuns = 0L
    var visualCharacters = 0L
    var links = 0L
    var fragments = 0L
    var destinations = 0L
    var headings = 0L
    var formFields = 0L

    fun addLayoutElementCount(count: Int, chars: Long = 0L) {
        layoutElements += count
        layoutCharacters += chars
        if (layoutElements > Limits.MAX_LAYOUT_ELEMENTS) throw ContractException("Too many structured elements")
        if (layoutCharacters > Limits.MAX_LAYOUT_TEXT_CHARS) throw ContractException("Too much structured text")
    }

    fun addVisualRuns(count: Int, chars: Long) {
        visualRuns += count
        visualCharacters += chars
        if (visualRuns > Limits.MAX_VISUAL_TEXT_RUNS) throw ContractException("Too many total visual text runs")
        if (visualCharacters > Limits.MAX_VISUAL_TEXT_CHARS) throw ContractException("Too much visual text")
    }

    fun checkLinkBudget() {
        if (links > Limits.MAX_LAYOUT_LINKS || fragments > Limits.MAX_LINK_FRAGMENTS ||
            destinations > Limits.MAX_LAYOUT_DESTINATIONS) {
            throw ContractException("Too many structured links or destinations")
        }
    }
}

internal fun validateBlock(
    block: Block,
    resources: Map<String, ImageResource>,
    version: Int,
) {
    if (version !in ContractParser.SUPPORTED_VERSIONS) throw UnsupportedContractVersion(version)
    when (block) {
        is Block.Heading -> {
            if (block.level !in 1..6 || block.text.isBlank()) throw ContractException("Invalid heading")
        }
        is Block.Paragraph -> {
            var chars = 0L
            block.runs.forEach { run ->
                chars += run.text.length
                if (!run.size.isFinite() || run.size !in 6f..96f || !supportedColor.matches(run.color)) {
                    throw ContractException("Invalid text run")
                }
            }
            if (block.runs.isEmpty() || chars > 1_000_000L) throw ContractException("Paragraph too large or empty")
        }
        is Block.Image -> {
            val resource = resources[block.ref] ?: throw ContractException("Missing image resource: ${block.ref}")
            if (resource.mime !in supportedImageMimes) throw ContractException("Unsupported image MIME: ${resource.mime}")
            if (block.widthHint !in 16..8_192) throw ContractException("Invalid widthHint")
            validateVisualText(block)
        }
        is Block.Table -> {
            val columns = block.rows.firstOrNull()?.size ?: 0
            if (block.rows.size !in 1..2_000 || columns !in 1..24 ||
                block.rows.any { row -> row.size != columns || row.any { it.length > 100_000 } }) {
                throw ContractException("Table must be a valid rectangular grid within cell limits")
            }
        }
        is Block.Layout -> {
            validateLayout(block)
            block.elements.filterIsInstance<LayoutElement.Image>().forEach { element ->
                val resource = resources[element.ref] ?: throw ContractException("Missing image resource: ${element.ref}")
                if (resource.mime !in supportedImageMimes) throw ContractException("Unsupported image MIME: ${resource.mime}")
            }
        }
    }
}

private fun validateLinksAndDestinations(contract: PageContentContract, validateLayouts: Boolean) {
    if (contract.version !in ContractParser.SUPPORTED_VERSIONS) throw UnsupportedContractVersion(contract.version)
    var linkCount = 0L
    var fragmentCount = 0L
    var destinationCount = 0L
    val destinations = HashSet<String>()
    for (page in contract.pages) {
        for (block in page.blocks) {
            if (block !is Block.Layout) continue
            if (validateLayouts) validateLayout(block)
            linkCount += block.links.size
            destinationCount += block.destinations.size
            for (link in block.links) fragmentCount += link.fragments.size
            if (linkCount > Limits.MAX_LAYOUT_LINKS || fragmentCount > Limits.MAX_LINK_FRAGMENTS ||
                destinationCount > Limits.MAX_LAYOUT_DESTINATIONS) {
                throw ContractException("Too many structured links or destinations")
            }
            for (destination in block.destinations) {
                if (!destinations.add(destination.id)) throw ContractException("Duplicate structured destination id")
            }
        }
    }
    for (page in contract.pages) {
        for (block in page.blocks) {
            if (block !is Block.Layout) continue
            for (link in block.links) {
                if (link.action is LayoutAction.GoTo && link.action.destinationId !in destinations) {
                    throw ContractException("Missing structured link destination")
                }
            }
        }
    }
}

internal fun validateContractLinks(contract: PageContentContract) {
    validateLinksAndDestinations(contract, validateLayouts = true)
}

/** Single semantic validator shared by ContractParser.parse and direct PdfForge.generate calls. */
internal fun validateContract(contract: PageContentContract) {
    if (contract.version !in ContractParser.SUPPORTED_VERSIONS) {
        throw UnsupportedContractVersion(contract.version)
    }
    ContractV4Schema.validateMetaExtensions(contract.meta)
    ContractV4Schema.validateLosses(contract.losses)
    ContractV4Schema.validateAttestation(contract.attestation)
    PageGeometry.from(contract.meta.print)
    PageSelection.parse(contract.meta.print.pageRange)
    if (contract.pages.size !in 1..Limits.MAX_PAGES) throw ContractException("Page count out of range")
    val budget = BudgetAccumulator()
    for (page in contract.pages) {
        if (page.blocks.size > Limits.MAX_BLOCKS_PER_PAGE) throw ContractException("Too many blocks on page")
        budget.totalBlocks += page.blocks.size
        if (budget.totalBlocks > Limits.MAX_TOTAL_BLOCKS) throw ContractException("Too many total blocks")
        var pageHeadings = 0L
        var pageFormFields = 0L
        for (block in page.blocks) {
            validateBlock(block, contract.resources, contract.version)
            when (block) {
                is Block.Layout -> {
                    budget.addLayoutElementCount(
                        block.elements.size,
                        block.elements.sumOf { (it as? LayoutElement.Text)?.text?.length?.toLong() ?: 0L },
                    )
                    pageHeadings += block.headings.size
                    pageFormFields += block.formFields.size
                    if (pageHeadings > Limits.MAX_LAYOUT_HEADINGS_PER_PAGE ||
                        pageFormFields > Limits.MAX_LAYOUT_FORM_FIELDS_PER_PAGE
                    ) {
                        throw ContractException("Too many headings or form fields on page")
                    }
                    budget.headings += block.headings.size
                    budget.formFields += block.formFields.size
                    if (budget.headings > Limits.MAX_LAYOUT_HEADINGS || budget.formFields > Limits.MAX_LAYOUT_FORM_FIELDS) {
                        throw ContractException("Too many headings or form fields in contract")
                    }
                }
                is Block.Image -> budget.addVisualRuns(
                    block.textRuns.size,
                    block.textRuns.sumOf { it.text.length.toLong() },
                )
                else -> Unit
            }
        }
    }
    validateLinksAndDestinations(contract, validateLayouts = false)
}

object ContractParser {
    val SUPPORTED_VERSIONS: Set<Int> = setOf(4)

    fun parse(json: String): PageContentContract {
        val root = try { JSONObject(json) } catch (e: Exception) { throw ContractException("Malformed JSON") }
        if (root.opt("contract") != PageContentContract.CONTRACT_NAME) {
            throw ContractException("Unexpected contract name")
        }
        if (!root.has("version") || root.isNull("version")) {
            throw ContractException("version must be an integer")
        }
        val version = strictIntegerValue(root.opt("version"), "version")
        if (version !in SUPPORTED_VERSIONS) throw UnsupportedContractVersion(version)

        try {
            val metaJson = if (root.has("meta") && !root.isNull("meta")) {
                root.optJSONObject("meta") ?: throw ContractException("meta must be an object")
            } else JSONObject()
            val title = stringField(metaJson, "title", "Untitled").trim().ifEmpty { "Untitled" }.take(300)
            val layoutLabel = stringField(metaJson, "layout", "")
            val envelopeJson = if (metaJson.has("envelope") && !metaJson.isNull("envelope")) {
                metaJson.optJSONObject("envelope") ?: throw ContractException("meta.envelope must be an object")
            } else null
            val riskJson = if (metaJson.has("risk") && !metaJson.isNull("risk")) {
                metaJson.optJSONObject("risk") ?: throw ContractException("meta.risk must be an object")
            } else null
            val meta = Meta(
                title,
                stringField(metaJson, "sourceUrl", ""),
                stringField(metaJson, "createdAt", ""),
                layoutLabel,
                parsePrintOptions(metaJson),
                stringField(metaJson, "scriptVersion", "").take(32),
                stringField(metaJson, "captureMode", if (layoutLabel == "article") "article" else "semantic"),
                stringField(metaJson, "coverageClass", "U_sem"),
                parseSnapshotEnvelope(envelopeJson),
                parseModeRisk(riskJson),
                stringField(metaJson, "trustedSurface", ""),
            )

            val resourcesJson = if (root.has("resources") && !root.isNull("resources")) {
                root.optJSONObject("resources") ?: throw ContractException("resources must be an object")
            } else JSONObject()
            val resources = LinkedHashMap<String, ImageResource>()
            val keys = resourcesJson.keys()
            while (keys.hasNext()) {
                val ref = keys.next()
                if (!ref.startsWith("img://")) throw ContractException("Invalid image ref: $ref")
                val item = resourcesJson.getJSONObject(ref)
                val mime = item.opt("mime") as? String ?: ""
                if (mime !in supportedImageMimes) {
                    throw ContractException("Unsupported image MIME: $mime")
                }
                val data = item.opt("data") as? String ?: ""
                if (data.isEmpty()) throw ContractException("Empty image: $ref")
                precheckBase64ImageSize(data, ref)
                resources[ref] = ImageResource(mime, data)
            }

            val pagesJson = if (root.has("pages") && !root.isNull("pages")) {
                root.optJSONArray("pages") ?: throw ContractException("pages must be an array")
            } else throw ContractException("pages is required")
            if (pagesJson.length() !in 1..Limits.MAX_PAGES) throw ContractException("Page count out of range")
            val budget = BudgetAccumulator()
            val pages = ArrayList<PageContent>(pagesJson.length())
            for (pageIndex in 0 until pagesJson.length()) {
                val pageObject = pagesJson.getJSONObject(pageIndex)
                val blocksJson = if (pageObject.has("blocks") && !pageObject.isNull("blocks")) {
                    pageObject.optJSONArray("blocks") ?: throw ContractException("blocks must be an array at page $pageIndex")
                } else throw ContractException("blocks is required at page $pageIndex")
                if (blocksJson.length() > Limits.MAX_BLOCKS_PER_PAGE) throw ContractException("Too many blocks at page $pageIndex")
                budget.totalBlocks += blocksJson.length()
                if (budget.totalBlocks > Limits.MAX_TOTAL_BLOCKS) throw ContractException("Too many total blocks")
                val blocks = ArrayList<Block>(blocksJson.length())
                for (blockIndex in 0 until blocksJson.length()) {
                    blocks += parseBlock(blocksJson.getJSONObject(blockIndex), resources, budget)
                }
                pages += PageContent(blocks)
            }
            val lossesJson = if (root.has("losses") && !root.isNull("losses")) {
                root.optJSONArray("losses") ?: throw ContractException("losses must be an array")
            } else null
            val attestationJson = if (root.has("attestation") && !root.isNull("attestation")) {
                root.optJSONObject("attestation") ?: throw ContractException("attestation must be an object")
            } else null
            val contract = PageContentContract(
                meta, pages, resources, version,
                parseLosses(lossesJson), parseAttestation(attestationJson),
            )
            validateContract(contract)
            return contract
        } catch (e: org.json.JSONException) {
            throw ContractException("Invalid JSON structure: ${e.message}")
        }
    }

    private fun parsePrintOptions(meta: JSONObject): PrintOptions {
        if (!meta.has("print") || meta.isNull("print")) return PrintOptions()
        val json = meta.optJSONObject("print") ?: throw ContractException("Invalid print options")
        val marginsJson = if (json.has("margins") && !json.isNull("margins")) {
            json.optJSONObject("margins") ?: throw ContractException("Invalid page margins")
        } else JSONObject()
        fun margin(name: String): Float {
            if (!marginsJson.has(name)) return 48f
            val raw = marginsJson.opt(name)
            if (raw !is Number) throw ContractException("Invalid page margin: $name")
            val value = raw.toDouble()
            if (!value.isFinite() || value.toFloat().let { !it.isFinite() }) throw ContractException("Invalid page margin: $name")
            return value.toFloat()
        }
        val range = stringField(json, "pageRange", "all")
        val options = PrintOptions(
            paper = PaperSize.parse(stringField(json, "paper", "a4")),
            orientation = PageOrientation.parse(stringField(json, "orientation", "portrait")),
            margins = PageMargins(margin("top"), margin("right"), margin("bottom"), margin("left")),
            pageRange = PageSelection.parse(range).canonical(),
        )
        PageGeometry.from(options)
        return options
    }

    private fun optionalColor(json: JSONObject, name: String): String? {
        if (!json.has(name) || json.isNull(name)) return null
        val color = json.opt(name) as? String
            ?: throw ContractException("Invalid structured color")
        if (!supportedColor.matches(color)) throw ContractException("Invalid structured color")
        return color
    }

    /** Optional CSS text-decoration-line: keep only the two line types native draws, in stable order. */
    private fun textDecorationField(json: JSONObject): String {
        if (!json.has("textDecoration") || json.isNull("textDecoration")) return ""
        val raw = json.opt("textDecoration") as? String ?: throw ContractException("Invalid text decoration")
        val tokens = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (tokens.any { it !in TEXT_DECORATION_TOKENS }) throw ContractException("Invalid text decoration")
        return tokens.distinct().sorted().joinToString(" ")
    }

    internal fun strictNumber(json: JSONObject, key: String, default: Double): Float {
        if (!json.has(key) || json.isNull(key)) return default.toFloat()
        val raw = json.opt(key)
        if (raw !is Number) throw ContractException("Invalid numeric field: $key")
        return raw.toDouble().toFloat()
    }

    private fun parseSourceRect(json: JSONObject): SourceRect = SourceRect(
        strictNumber(json, "x", Double.NaN),
        strictNumber(json, "y", Double.NaN),
        strictNumber(json, "width", Double.NaN),
        strictNumber(json, "height", Double.NaN),
    )

    private fun parseLinks(
        json: JSONObject,
        budget: BudgetAccumulator,
    ): Pair<List<LayoutLink>, List<LayoutDestination>> {
        val linksJson = if (json.has("links") && !json.isNull("links")) {
            json.optJSONArray("links") ?: throw ContractException("Invalid structured links")
        } else null
        val destinationsJson = if (json.has("destinations") && !json.isNull("destinations")) {
            json.optJSONArray("destinations") ?: throw ContractException("Invalid structured destinations")
        } else null
        if (linksJson != null && linksJson.length() > Limits.MAX_LAYOUT_LINKS_PER_PAGE) {
            throw ContractException("Too many structured links")
        }
        if (destinationsJson != null && destinationsJson.length() > Limits.MAX_LAYOUT_DESTINATIONS_PER_PAGE) {
            throw ContractException("Too many structured destinations")
        }
        val links = linksJson?.let { items ->
            (0 until items.length()).map { index ->
                budget.links++
                val item = items.getJSONObject(index)
                val fragmentsJson = item.optJSONArray("fragments")
                    ?: throw ContractException("Structured link fragments required")
                if (fragmentsJson.length() !in 1..Limits.MAX_LINK_FRAGMENTS_PER_LINK) {
                    throw ContractException("Invalid structured link fragment count")
                }
                budget.fragments += fragmentsJson.length()
                budget.checkLinkBudget()
                val actionJson = item.optJSONObject("action")
                    ?: throw ContractException("Structured link action required")
                val action = when (actionJson.opt("type") as? String) {
                    "uri" -> LayoutAction.Uri(stringField(actionJson, "uri", ""))
                    "goto" -> LayoutAction.GoTo(stringField(actionJson, "destination", ""))
                    else -> throw ContractException("Unknown structured link action")
                }
                LayoutLink(
                    (0 until fragmentsJson.length()).map { fragmentIndex ->
                        parseSourceRect(fragmentsJson.getJSONObject(fragmentIndex))
                    }, action, stringField(item, "description", ""),
                )
            }
        } ?: emptyList()
        val destinations = destinationsJson?.let { items ->
            (0 until items.length()).map { index ->
                budget.destinations++
                budget.checkLinkBudget()
                val item = items.getJSONObject(index)
                LayoutDestination(stringField(item, "id", ""), strictNumber(item, "y", Double.NaN))
            }
        } ?: emptyList()
        return links to destinations
    }

    private fun parseBlock(
        json: JSONObject,
        resources: Map<String, ImageResource>,
        budget: BudgetAccumulator,
    ): Block {
        val block = when (val type = json.opt("type") as? String ?: "") {
            "heading" -> {
                val level = strictInt(json, "level", 1)
                val text = stringField(json, "text", "").trim()
                if (level !in 1..6 || text.isEmpty()) throw ContractException("Invalid heading")
                Block.Heading(level, text)
            }
            "paragraph" -> {
                val runsJson = json.optJSONArray("runs") ?: throw ContractException("Paragraph runs required")
                if (runsJson.length() == 0) throw ContractException("Paragraph cannot be empty")
                var totalChars = 0L
                val runs = (0 until runsJson.length()).map { index ->
                    val run = runsJson.getJSONObject(index)
                    val size = strictNumber(run, "size", 16.0)
                    val color = stringField(run, "color", "#111111")
                    if (!size.isFinite() || size !in 6f..96f || !supportedColor.matches(color)) {
                        throw ContractException("Invalid text run")
                    }
                    val text = stringField(run, "text", "")
                    totalChars += text.length
                    if (totalChars > 1_000_000L) throw ContractException("Paragraph too large")
                    TextRun(text, run.optBoolean("bold"), size, color)
                }
                Block.Paragraph(runs)
            }
            "image" -> {
                val ref = stringField(json, "ref", "")
                if (ref !in resources) throw ContractException("Missing image resource: $ref")
                val width = strictInt(json, "widthHint", 800)
                if (width !in 16..8_192) throw ContractException("Invalid widthHint")
                val runsJson = if (json.has("textRuns") && !json.isNull("textRuns")) {
                    json.optJSONArray("textRuns") ?: throw ContractException("Invalid textRuns")
                } else null
                val hasSourceDims = json.has("sourceWidth") || json.has("sourceHeight")
                if (!hasSourceDims && runsJson == null) {
                    Block.Image(ref, width)
                } else {
                    val sourceWidth = strictNumber(json, "sourceWidth", Double.NaN)
                    val sourceHeight = strictNumber(json, "sourceHeight", Double.NaN)
                    if (runsJson != null && runsJson.length() > Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE) {
                        throw ContractException("Too many visual text runs: $ref")
                    }
                    val runCount = runsJson?.length() ?: 0
                    var runChars = 0L
                    val textRuns = runsJson?.let { runs ->
                        (0 until runs.length()).map { index ->
                            val run = runs.getJSONObject(index)
                            val text = stringField(run, "text", "")
                            runChars += text.length
                            VisualTextRun(
                                text = text,
                                x = strictNumber(run, "x", Double.NaN),
                                y = strictNumber(run, "y", Double.NaN),
                                width = strictNumber(run, "width", Double.NaN),
                                height = strictNumber(run, "height", Double.NaN),
                                fontSize = strictNumber(run, "fontSize", Double.NaN),
                                bold = run.optBoolean("bold"),
                            )
                        }
                    } ?: emptyList()
                    budget.addVisualRuns(runCount, runChars)
                    Block.Image(ref, width, sourceWidth, sourceHeight, textRuns)
                }
            }
            "table" -> {
                val rowsJson = json.optJSONArray("rows") ?: throw ContractException("Table rows required")
                if (rowsJson.length() !in 1..2_000) throw ContractException("Invalid table row count")
                val rows = (0 until rowsJson.length()).map { rowIndex ->
                    val row = rowsJson.getJSONArray(rowIndex)
                    if (row.length() !in 1..24) throw ContractException("Table must be a rectangular grid")
                    (0 until row.length()).map { columnIndex ->
                        val cell = row.getString(columnIndex)
                        if (cell.length > 100_000) throw ContractException("Table cell too long")
                        cell
                    }
                }
                val columns = rows.first().size
                if (rows.any { it.size != columns }) throw ContractException("Table must be a rectangular grid")
                Block.Table(rows, json.optBoolean("headerRow"))
            }
            "layout" -> {
                val elementsJson = json.optJSONArray("elements") ?: throw ContractException("Structured elements required")
                if (elementsJson.length() > Limits.MAX_LAYOUT_ELEMENTS_PER_PAGE) throw ContractException("Too many structured elements")
                var textChars = 0L
                val elements = (0 until elementsJson.length()).map { index ->
                    val item = elementsJson.getJSONObject(index)
                    val x = strictNumber(item, "x", Double.NaN)
                    val y = strictNumber(item, "y", Double.NaN)
                    val width = strictNumber(item, "width", Double.NaN)
                    val height = strictNumber(item, "height", Double.NaN)
                    when (item.opt("type") as? String) {
                        "text" -> {
                            val text = stringField(item, "text", "")
                            textChars += text.length
                            LayoutElement.Text(
                                text, x, y, width, height,
                                strictNumber(item, "fontSize", Double.NaN),
                                item.optBoolean("bold"), item.optBoolean("italic"),
                                stringField(item, "color", "#111111"),
                                item.optBoolean("clipX", true),
                                textDecorationField(item),
                                optionalColor(item, "textDecorationColor"),
                                strictNumber(item, "opacity", 1.0),
                                strictNumber(item, "letterSpacing", 0.0),
                                stringField(item, "textTransform", ""),
                                stringField(item, "writingMode", "horizontal-tb"),
                                strictBoolField(item, "underlayText", false),
                                stringField(item, "fontFamily", ""),
                                stringField(item, "textDecorationStyle", ""),
                            )
                        }
                        "image" -> {
                            val ref = stringField(item, "ref", "")
                            if (ref !in resources) throw ContractException("Missing image resource: $ref")
                            val hasMask = item.has("maskTop") || item.has("maskBottom") || item.has("fadeStart") || item.has("fadeEnd")
                            val hasClip = item.has("clipLeft") || item.has("clipTop") || item.has("clipRight") || item.has("clipBottom")
                            LayoutElement.Image(
                                ref, x, y, width, height,
                                stringField(item, "role", "image"), stringField(item, "fit", "fill"),
                                strictNumber(item, "radius", 0.0),
                                if (hasMask) strictNumber(item, "maskTop", Double.NaN).toFloat() else null,
                                if (hasMask) strictNumber(item, "maskBottom", Double.NaN).toFloat() else null,
                                if (hasMask) strictNumber(item, "fadeStart", Double.NaN).toFloat() else null,
                                if (hasMask) strictNumber(item, "fadeEnd", Double.NaN).toFloat() else null,
                                if (hasClip) strictNumber(item, "clipLeft", Double.NaN).toFloat() else null,
                                if (hasClip) strictNumber(item, "clipTop", Double.NaN).toFloat() else null,
                                if (hasClip) strictNumber(item, "clipRight", Double.NaN).toFloat() else null,
                                if (hasClip) strictNumber(item, "clipBottom", Double.NaN).toFloat() else null,
                                strictNumber(item, "opacity", 1.0),
                            )
                        }
                        "rect" -> LayoutElement.Rect(
                            x, y, width, height,
                            optionalColor(item, "fill"), optionalColor(item, "stroke"),
                            strictNumber(item, "strokeWidth", 0.0),
                            strictNumber(item, "radius", 0.0),
                            strictNumber(item, "opacity", 1.0),
                            stringField(item, "strokeStyle", ""),
                        )
                        else -> throw ContractException("Unknown structured element type")
                    }
                }
                budget.addLayoutElementCount(elements.size, textChars)
                val (links, destinations) = parseLinks(json, budget)
                Block.Layout(
                    sourceWidth = strictNumber(json, "sourceWidth", Double.NaN),
                    sourceHeight = strictNumber(json, "sourceHeight", Double.NaN),
                    elements = elements,
                    links = links,
                    destinations = destinations,
                    headings = parseLayoutHeadings(if (json.has("headings") && !json.isNull("headings")) {
                        json.optJSONArray("headings") ?: throw ContractException("headings must be an array")
                    } else null),
                    formFields = parseLayoutFormFields(if (json.has("formFields") && !json.isNull("formFields")) {
                        json.optJSONArray("formFields") ?: throw ContractException("formFields must be an array")
                    } else null),
                )
            }
            else -> throw ContractException("Unknown block type: $type")
        }
        // Semantic validation (layout geometry, image resources, links) runs once in validateContract.
        return block
    }
}
