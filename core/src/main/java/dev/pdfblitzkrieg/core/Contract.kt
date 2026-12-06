package dev.pdfblitzkrieg.core

import org.json.JSONArray
import org.json.JSONObject

/** The only integration contract accepted by the App. No URL is ever dereferenced. */
data class PageContentContract(
    val meta: Meta,
    val pages: List<PageContent>,
    val resources: Map<String, ImageResource>,
    val version: Int = 1,
) {
    val contract: String = CONTRACT_NAME

    companion object { const val CONTRACT_NAME = "pdf-blitzkrieg/page-content" }
}

data class Meta(
    val title: String,
    val sourceUrl: String = "",
    val createdAt: String = "",
    val layout: String = "",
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

    /** Contract v2: one browser-laid-out source slice, painted as independent elements. */
    data class Layout(
        val sourceWidth: Float,
        val sourceHeight: Float,
        val elements: List<LayoutElement>,
    ) : Block
}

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
class UnsupportedContractVersion(val requested: Int) : ContractException("Unsupported contract version: $requested")
class ImageLimitException(ref: String) : ContractException("Image exceeds 5 MiB: $ref")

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
}

private val supportedColor = Regex("^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")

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
                    !supportedColor.matches(element.color)) {
                    throw ContractException("Invalid structured text element")
                }
            }
            is LayoutElement.Image -> {
                if (element.role !in setOf("image", "icon", "fallback") ||
                    element.fit !in setOf("fill", "cover", "contain") ||
                    !element.radius.isFinite() || element.radius < 0f || element.radius > 2_000_000f) {
                    throw ContractException("Invalid structured image element")
                }
            }
            is LayoutElement.Rect -> {
                if ((element.fill == null && element.stroke == null) ||
                    (element.fill != null && !supportedColor.matches(element.fill)) ||
                    (element.stroke != null && !supportedColor.matches(element.stroke)) ||
                    !element.strokeWidth.isFinite() || element.strokeWidth !in 0f..512f ||
                    !element.radius.isFinite() || element.radius !in 0f..2_000_000f) {
                    throw ContractException("Invalid structured decoration")
                }
            }
        }
    }
}

object ContractParser {
    fun parse(json: String): PageContentContract {
        val root = try { JSONObject(json) } catch (e: Exception) { throw ContractException("Malformed JSON") }
        if (root.optString("contract") != PageContentContract.CONTRACT_NAME) {
            throw ContractException("Unexpected contract name")
        }
        val version = root.optInt("version", -1)
        if (version !in setOf(1, 2)) throw UnsupportedContractVersion(version)

        val metaJson = root.optJSONObject("meta") ?: JSONObject()
        val title = metaJson.optString("title", "Untitled").trim().ifEmpty { "Untitled" }.take(300)
        val meta = Meta(
            title,
            metaJson.optString("sourceUrl"),
            metaJson.optString("createdAt"),
            metaJson.optString("layout"),
        )

        val resourcesJson = root.optJSONObject("resources") ?: JSONObject()
        val resources = LinkedHashMap<String, ImageResource>()
        val keys = resourcesJson.keys()
        while (keys.hasNext()) {
            val ref = keys.next()
            if (!ref.startsWith("img://")) throw ContractException("Invalid image ref: $ref")
            val item = resourcesJson.getJSONObject(ref)
            val mime = item.optString("mime")
            if (mime !in setOf("image/png", "image/jpeg", "image/webp")) {
                throw ContractException("Unsupported image MIME: $mime")
            }
            val data = item.optString("data")
            if (data.isEmpty()) throw ContractException("Empty image: $ref")
            val estimatedBytes = data.length.toLong() * 3 / 4
            if (estimatedBytes > Limits.IMAGE_BYTES + 1024) throw ImageLimitException(ref)
            resources[ref] = ImageResource(mime, data)
        }

        val pagesJson = root.optJSONArray("pages") ?: throw ContractException("pages is required")
        if (pagesJson.length() !in 1..Limits.MAX_PAGES) throw ContractException("Page count out of range")
        var totalBlocks = 0
        var totalLayoutElements = 0
        var totalLayoutCharacters = 0
        val pages = (0 until pagesJson.length()).map { pageIndex ->
            val blocksJson = pagesJson.getJSONObject(pageIndex).optJSONArray("blocks")
                ?: throw ContractException("blocks is required at page $pageIndex")
            if (blocksJson.length() > Limits.MAX_BLOCKS_PER_PAGE) throw ContractException("Too many blocks at page $pageIndex")
            totalBlocks += blocksJson.length()
            if (totalBlocks > Limits.MAX_TOTAL_BLOCKS) throw ContractException("Too many total blocks")
            PageContent((0 until blocksJson.length()).map {
                parseBlock(blocksJson.getJSONObject(it), resources, version).also { block ->
                    if (block is Block.Layout) {
                        totalLayoutElements += block.elements.size
                        totalLayoutCharacters += block.elements.filterIsInstance<LayoutElement.Text>().sumOf { text -> text.text.length }
                    }
                }
            })
        }
        if (totalLayoutElements > Limits.MAX_LAYOUT_ELEMENTS) throw ContractException("Too many structured elements")
        if (totalLayoutCharacters > Limits.MAX_LAYOUT_TEXT_CHARS) throw ContractException("Too much structured text")
        val visualRuns = pages.flatMap { page -> page.blocks.filterIsInstance<Block.Image>().flatMap { it.textRuns } }
        if (visualRuns.size > Limits.MAX_VISUAL_TEXT_RUNS) throw ContractException("Too many total visual text runs")
        if (visualRuns.sumOf { it.text.length } > Limits.MAX_VISUAL_TEXT_CHARS) {
            throw ContractException("Too much visual text")
        }
        return PageContentContract(meta, pages, resources, version)
    }

    private fun optionalColor(json: JSONObject, name: String): String? {
        if (!json.has(name) || json.isNull(name)) return null
        val color = json.optString(name)
        if (!supportedColor.matches(color)) throw ContractException("Invalid structured color")
        return color
    }

    private fun parseBlock(json: JSONObject, resources: Map<String, ImageResource>, version: Int): Block = when (json.optString("type")) {
        "heading" -> {
            val level = json.optInt("level", 1)
            val text = json.optString("text").trim()
            if (level !in 1..6 || text.isEmpty()) throw ContractException("Invalid heading")
            Block.Heading(level, text)
        }
        "paragraph" -> {
            val runsJson = json.optJSONArray("runs") ?: throw ContractException("Paragraph runs required")
            if (runsJson.length() == 0) throw ContractException("Paragraph cannot be empty")
            val runs = (0 until runsJson.length()).map { index ->
                val run = runsJson.getJSONObject(index)
                val size = run.optDouble("size", 16.0).toFloat()
                val color = run.optString("color", "#111111")
                if (size !in 6f..96f || !supportedColor.matches(color)) throw ContractException("Invalid text run")
                TextRun(run.optString("text"), run.optBoolean("bold"), size, color)
            }
            if (runs.sumOf { it.text.length } > 1_000_000) throw ContractException("Paragraph too large")
            Block.Paragraph(runs)
        }
        "image" -> {
            val ref = json.optString("ref")
            if (ref !in resources) throw ContractException("Missing image resource: $ref")
            val width = json.optInt("widthHint", 800)
            if (width !in 16..8_192) throw ContractException("Invalid widthHint")
            val runsJson = json.optJSONArray("textRuns")
            if (!json.has("sourceWidth") && !json.has("sourceHeight") && runsJson == null) {
                Block.Image(ref, width)
            } else {
                val sourceWidth = json.optDouble("sourceWidth", Double.NaN).toFloat()
                val sourceHeight = json.optDouble("sourceHeight", Double.NaN).toFloat()
                if (runsJson != null && runsJson.length() > Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE) {
                    throw ContractException("Too many visual text runs: $ref")
                }
                val textRuns = runsJson?.let { runs ->
                    (0 until runs.length()).map { index ->
                        val run = runs.getJSONObject(index)
                        VisualTextRun(
                            text = run.optString("text"),
                            x = run.optDouble("x", Double.NaN).toFloat(),
                            y = run.optDouble("y", Double.NaN).toFloat(),
                            width = run.optDouble("width", Double.NaN).toFloat(),
                            height = run.optDouble("height", Double.NaN).toFloat(),
                            fontSize = run.optDouble("fontSize", Double.NaN).toFloat(),
                            bold = run.optBoolean("bold"),
                        )
                    }
                } ?: emptyList()
                Block.Image(ref, width, sourceWidth, sourceHeight, textRuns).also { validateVisualText(it) }
            }
        }
        "table" -> {
            val rowsJson = json.optJSONArray("rows") ?: throw ContractException("Table rows required")
            if (rowsJson.length() !in 1..2_000) throw ContractException("Invalid table row count")
            val rows = (0 until rowsJson.length()).map { rowIndex ->
                val row = rowsJson.getJSONArray(rowIndex)
                (0 until row.length()).map { row.getString(it).take(100_000) }
            }
            val columns = rows.first().size
            if (columns !in 1..24 || rows.any { it.size != columns }) throw ContractException("Table must be a rectangular grid")
            Block.Table(rows, json.optBoolean("headerRow"))
        }
        "layout" -> {
            if (version < 2) throw ContractException("Structured layout requires contract v2")
            val elementsJson = json.optJSONArray("elements") ?: throw ContractException("Structured elements required")
            if (elementsJson.length() > Limits.MAX_LAYOUT_ELEMENTS_PER_PAGE) throw ContractException("Too many structured elements")
            val elements = (0 until elementsJson.length()).map { index ->
                val item = elementsJson.getJSONObject(index)
                val x = item.optDouble("x", Double.NaN).toFloat()
                val y = item.optDouble("y", Double.NaN).toFloat()
                val width = item.optDouble("width", Double.NaN).toFloat()
                val height = item.optDouble("height", Double.NaN).toFloat()
                when (item.optString("type")) {
                    "text" -> LayoutElement.Text(
                        item.optString("text"), x, y, width, height,
                        item.optDouble("fontSize", Double.NaN).toFloat(),
                        item.optBoolean("bold"), item.optBoolean("italic"),
                        item.optString("color", "#111111"),
                    )
                    "image" -> {
                        val ref = item.optString("ref")
                        if (ref !in resources) throw ContractException("Missing image resource: $ref")
                        LayoutElement.Image(
                            ref, x, y, width, height,
                            item.optString("role", "image"), item.optString("fit", "fill"),
                            item.optDouble("radius", 0.0).toFloat(),
                        )
                    }
                    "rect" -> LayoutElement.Rect(
                        x, y, width, height,
                        optionalColor(item, "fill"), optionalColor(item, "stroke"),
                        item.optDouble("strokeWidth", 0.0).toFloat(),
                        item.optDouble("radius", 0.0).toFloat(),
                    )
                    else -> throw ContractException("Unknown structured element type")
                }
            }
            Block.Layout(
                json.optDouble("sourceWidth", Double.NaN).toFloat(),
                json.optDouble("sourceHeight", Double.NaN).toFloat(),
                elements,
            ).also { validateLayout(it) }
        }
        else -> throw ContractException("Unknown block type: ${json.optString("type")}")
    }
}
