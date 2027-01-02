// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.net.URI
import org.json.JSONArray
import org.json.JSONObject

/** Snapshot envelope E (包络 ℰ). Never omitted on a parsed or constructed Contract v4. */
data class SnapshotEnvelope(
    val strategy: String = "document",
    val interactionState: String = "visible",
    val colorSpace: String = "srgb",
    val scrollLazyLoad: Boolean = true,
    val lazyReturnToTop: Boolean = true,
    val animationFreeze: Boolean = true,
    val stickyMode: String = "in-flow",
    val fixedMode: String = "once-ledger",
    val hCap: Float = 20_000f,
    val pCap: Int = 200,
    val finalHeightPx: Float = 0f,
    val coverageRatio: Float = 1f,
    val stopReason: String = "complete",
    val frozen: Boolean = true,
    val snapshotId: String = "default",
)

/** Mode selection audit record implementing Q1/Q2/Q8 (auto-detect -> prompt -> user chooses). */
data class ModeRiskRecord(
    val riskFeatures: List<String> = emptyList(),
    val promptShown: Boolean = false,
    val selectedMode: String = "semantic",
    val choiceSource: String = "default-no-risk",
    val limitationsPresented: Boolean = false,
    val semanticLimitCodes: List<String> = emptyList(),
)

/** Structured loss ledger item (INV-7, W4): 0 silent omissions. */
data class LossEntry(
    val code: String,
    val count: Int,
    val bbox: SourceRect? = null,
    val mechanism: String,
    val reason: String,
    val severity: String = "warn",
    val sliceIndex: Int? = null,
    val category: String? = null,
)

/** Self-attestation result; PASS with scope=reference-raster requires measured pixel metrics. */
data class ContractAttestation(
    val status: String = "NOT_RUN",
    val scope: String = "contract-geometry",
    val referenceRasterizer: String = "",
    val dpi: Double = 0.0,
    val mad: Double? = null,
    val deltaGt8Ratio: Double? = null,
    val textNodeRecall: Double? = null,
    val linkCoverage: Double? = null,
    val textBboxCrossings: Int? = null,
    val blankPages: Int? = null,
    val blankFallbacksAccepted: Int = 0,
    val notes: List<String> = emptyList(),
)

data class LayoutHeading(val level: Int, val text: String, val y: Float)

data class LayoutFormField(
    val name: String,
    val fieldType: String,
    val value: String,
    val options: List<String> = emptyList(),
    val rect: SourceRect,
    val label: String = "",
    val fontSize: Double? = null,
    val color: String? = null,
    val align: String? = null,
)

object ContractV4Schema {
    val COVERAGE_CLASSES = setOf("U_sem", "U_ref", "U_ref_sem", "U_cur")
    val CAPTURE_MODES = setOf("semantic", "visual-complete", "article", "visual-clone")
    val FORM_COLOR_RE = Regex("^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$")
    val TRUSTED_SURFACES = setOf(
        "chrome-cdp", "extension-captureVisibleTab", "android-webview", "media-projection", "host-injected",
    )
    val ENVELOPE_STRATEGIES = setOf("document", "viewport-sequence")
    val INTERACTION_STATES = setOf("visible", "expand-all")
    val STICKY_MODES = setOf("in-flow", "viewport")
    val FIXED_MODES = setOf("once-ledger", "per-viewport")
    val STOP_REASONS = setOf("complete", "h-cap", "p-cap", "viewport-end", "budget", "user")
    val CHOICE_SOURCES = setOf("user", "explicit-menu", "default-no-risk", "benchmark-explicit", "saved-preference")
    val SELECTED_MODES = setOf("semantic", "visual-complete", "article")
    val SEVERITIES = setOf("info", "warn", "degraded", "opaque", "refused")
    val CATEGORIES = setOf("F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8")
    val ATTESTATION_STATUSES = setOf("PASS", "PARTIAL", "NOT_RUN", "REFUSED")
    val ATTESTATION_SCOPES = setOf("contract-geometry", "reference-raster")
    val FORM_FIELD_TYPES = setOf("text", "checkbox", "radio", "dropdown")
    val TEXT_TRANSFORMS = setOf("", "none", "uppercase", "lowercase", "capitalize")
    val WRITING_MODES = setOf("horizontal-tb", "vertical-rl", "vertical-lr")
    val DOCUMENT_SCOPE_LOSS_CODES = setOf(
        "CONTENT_TRUNCATED", "SNAPSHOT_NON_DETERMINISTIC", "MODE_SEMANTIC_LIMIT",
        "WIDE_GAMUT_L2", "MODE_FALLBACK_EXPLICIT", "BUDGET_IMAGE_BYTES", "ENVELOPE_POLICY_APPLIED",
        "INTERACTION_LIMIT_DOC", "MODE_CAPTURE_FAILED", "PAGE_BUDGET_REACHED",
        "LOSSY_ENCODING", "IMAGE_RESOURCE_SKIPPED",
    )

    /** Normalized MAD threshold: 1/255 on [0,1], identically 1.0 on [0,255]. */
    const val MAX_MAD_NORMALIZED = 1.0 / 255.0
    const val MAX_DELTA_GT8_RATIO = 0.001

    private val lossCodeRegex = Regex("^[A-Z][A-Z0-9_]{2,63}$")
    private val mechanismRegex = Regex("^M([0-9]|1[0-3])$")
    private val riskFeatureRegex = Regex("^[a-z0-9-]{1,64}$")
    private val snapshotIdRegex = Regex("^[A-Za-z0-9_-]{1,128}$")
    private val formNameRegex = Regex("^[A-Za-z0-9_.:-]{1,128}$")
    fun isSafeHttpUrl(value: String): Boolean {
        if (value.isEmpty()) return true
        if (value.length > Limits.MAX_LINK_URI_CHARS || value.any { it.code <= 0x20 || it.code == 0x7f }) return false
        val parsed = try { URI(value) } catch (_: Exception) { return false }
        val scheme = parsed.scheme?.lowercase()
        return scheme in setOf("http", "https") && parsed.isAbsolute &&
            !parsed.host.isNullOrBlank() && parsed.userInfo == null && parsed.port <= 65_535
    }

    private fun requireSingleLine(value: String, maxLen: Int, label: String, allowBlank: Boolean = false) {
        if ((!allowBlank && value.isBlank()) || value.length > maxLen) {
            throw ContractException("Invalid $label length or blank value")
        }
        for (ch in value) {
            if ((ch.code < 0x20 && ch != '\t') || ch.code == 0x7f) {
                throw ContractException("Invalid control character in $label")
            }
        }
        if (value.contains('\n') || value.contains('\r')) {
            throw ContractException("$label must be single-line (log injection guard)")
        }
    }

    fun validateEnvelope(e: SnapshotEnvelope) {
        if (e.strategy !in ENVELOPE_STRATEGIES) throw ContractException("Unsupported envelope strategy: ${e.strategy}")
        if (e.interactionState !in INTERACTION_STATES) throw ContractException("Unsupported interactionState envelope")
        if (e.colorSpace != "srgb") {
            throw ContractException("colorSpace '${e.colorSpace}' rejected: wide-gamut/ICC capture stays disabled until target-device and viewer verification")
        }
        if (e.stickyMode !in STICKY_MODES || e.fixedMode !in FIXED_MODES) {
            throw ContractException("Invalid sticky/fixed envelope policy")
        }
        if (e.strategy == "document" && e.stickyMode != "in-flow") {
            throw ContractException("document envelope strategy requires stickyMode=in-flow")
        }
        if (e.strategy == "document" && (!e.scrollLazyLoad || !e.lazyReturnToTop)) {
            throw ContractException("document envelope strategy requires scroll lazy-load and return-to-top")
        }
        if (!e.hCap.isFinite() || e.hCap !in 64f..1_000_000f) throw ContractException("Invalid envelope hCap")
        if (e.pCap !in 1..Limits.MAX_PAGES) throw ContractException("Invalid envelope pCap")
        if (!e.finalHeightPx.isFinite() || e.finalHeightPx !in 0f..2_000_000f) {
            throw ContractException("Invalid envelope finalHeightPx")
        }
        if (!e.coverageRatio.isFinite() || e.coverageRatio !in 0f..1f) throw ContractException("Invalid envelope coverageRatio")
        if (e.stopReason !in STOP_REASONS) throw ContractException("Invalid envelope stopReason")
        if (!snapshotIdRegex.matches(e.snapshotId)) throw ContractException("Invalid envelope snapshotId")
    }

    fun validateModeRisk(risk: ModeRiskRecord, captureMode: String) {
        if (risk.riskFeatures.size > 64 || risk.riskFeatures.distinct().size != risk.riskFeatures.size ||
            risk.riskFeatures.any { !riskFeatureRegex.matches(it) }) {
            throw ContractException("Invalid riskFeatures list")
        }
        if (risk.selectedMode !in SELECTED_MODES || risk.choiceSource !in CHOICE_SOURCES) {
            throw ContractException("Invalid mode risk selectedMode or choiceSource")
        }
        if (risk.semanticLimitCodes.size > 50 || risk.semanticLimitCodes.any { !lossCodeRegex.matches(it) }) {
            throw ContractException("Invalid semanticLimitCodes")
        }
        if (risk.choiceSource == "saved-preference" && risk.promptShown) {
            throw ContractException("saved-preference choice must record promptShown=false (explicit opt-out from prompts)")
        }
        if (risk.riskFeatures.isNotEmpty()) {
            if (risk.choiceSource != "saved-preference") {
                if (!risk.promptShown) {
                    throw ContractException("Risk features require promptShown=true; silent mode selection is forbidden (Q1/Q2/Q8)")
                }
                if (risk.choiceSource == "default-no-risk") {
                    throw ContractException("default-no-risk choice is forbidden when risk features are detected")
                }
            }
            if (risk.selectedMode == "semantic" && !risk.limitationsPresented) {
                throw ContractException("Choosing semantic mode on a risky page requires limitationsPresented=true")
            }
        }
    }

    fun validateMetaExtensions(meta: Meta) {
        if (meta.captureMode !in CAPTURE_MODES) throw ContractException("Invalid meta.captureMode")
        if (meta.coverageClass !in COVERAGE_CLASSES) throw ContractException("Invalid meta.coverageClass")
        if (meta.trustedSurface.isNotEmpty() && meta.trustedSurface !in TRUSTED_SURFACES) {
            throw ContractException("Invalid meta.trustedSurface identifier")
        }
        if (!isSafeHttpUrl(meta.sourceUrl)) {
            throw ContractException("Unsupported sourceUrl scheme or unsafe URL; only http/https URLs are allowed")
        }
        if (meta.captureMode == "visual-clone" && meta.coverageClass !in setOf("U_sem", "U_cur")) {
            throw ContractException("visual-clone must never claim U_ref coverage (SVG clone is not a trusted raster surface)")
        }
        if (meta.captureMode == "visual-complete") {
            if (meta.trustedSurface.isEmpty()) {
                throw ContractException("visual-complete requires a non-empty trustedSurface (TRUSTED_SURFACE_UNAVAILABLE otherwise)")
            }
        }
        if (meta.coverageClass == "U_ref" || meta.coverageClass == "U_ref_sem") {
            if (meta.captureMode != "visual-complete" || meta.trustedSurface.isEmpty() ||
                meta.envelope.snapshotId == "default") {
                throw ContractException("U_ref coverage requires visual-complete mode, trustedSurface and a non-default snapshotId")
            }
        }
        validateEnvelope(meta.envelope)
        validateModeRisk(meta.risk, meta.captureMode)
    }

    fun validateLosses(losses: List<LossEntry>) {
        if (losses.size > Limits.MAX_LOSS_ENTRIES) throw ContractException("Too many loss ledger entries")
        var totalCount = 0L
        for (entry in losses) {
            if (!lossCodeRegex.matches(entry.code)) throw ContractException("Invalid loss code: ${entry.code.take(64)}")
            if (!mechanismRegex.matches(entry.mechanism)) throw ContractException("Invalid loss mechanism: ${entry.mechanism}")
            if (entry.count !in 1..10_000_000) throw ContractException("Invalid loss count for ${entry.code}")
            totalCount += entry.count
            if (totalCount > 50_000_000L) throw ContractException("Total loss count budget exceeded")
            if (entry.severity !in SEVERITIES) throw ContractException("Invalid loss severity")
            if (entry.category != null && entry.category !in CATEGORIES) throw ContractException("Invalid loss category")
            if (entry.sliceIndex != null && entry.sliceIndex < 0) throw ContractException("Invalid loss sliceIndex")
            requireSingleLine(entry.reason, Limits.MAX_LOSS_REASON_CHARS, "loss reason")
            val bbox = entry.bbox
            if (bbox != null) {
                val values = listOf(bbox.x, bbox.y, bbox.width, bbox.height)
                if (values.any { !it.isFinite() || kotlin.math.abs(it) > 2_000_000f } || bbox.width <= 0f || bbox.height <= 0f) {
                    throw ContractException("Invalid loss bbox for ${entry.code}")
                }
            } else if (entry.code !in DOCUMENT_SCOPE_LOSS_CODES) {
                throw ContractException("Region-level loss ${entry.code} requires bbox")
            }
        }
    }

    fun validateAttestation(a: ContractAttestation) {
        if (a.status !in ATTESTATION_STATUSES || a.scope !in ATTESTATION_SCOPES) {
            throw ContractException("Invalid attestation status or scope")
        }
        if (a.referenceRasterizer.length > 128 || a.referenceRasterizer.any { it.code < 0x20 || it.code == 0x7f }) {
            throw ContractException("Invalid referenceRasterizer")
        }
        if (!a.dpi.isFinite() || a.dpi !in 0.0..1200.0) throw ContractException("Invalid attestation dpi")
        for (value in listOfNotNull(a.mad, a.deltaGt8Ratio, a.textNodeRecall, a.linkCoverage)) {
            if (!value.isFinite() || value < 0.0) throw ContractException("Invalid non-negative attestation metric")
        }
        if (a.textNodeRecall != null && a.textNodeRecall > 1.0) throw ContractException("textNodeRecall > 1")
        if (a.linkCoverage != null && a.linkCoverage > 1.0) throw ContractException("linkCoverage > 1")
        if (a.deltaGt8Ratio != null && a.deltaGt8Ratio > 1.0) throw ContractException("deltaGt8Ratio > 1")
        if (a.textBboxCrossings != null && a.textBboxCrossings < 0) throw ContractException("Negative textBboxCrossings")
        if (a.scope == "contract-geometry" && a.status == "PASS" && a.textBboxCrossings != null && a.textBboxCrossings > 0) {
            throw ContractException("contract-geometry PASS forbids textBboxCrossings > 0")
        }
        if (a.blankPages != null && a.blankPages < 0) throw ContractException("Negative blankPages")
        if (a.blankFallbacksAccepted < 0) throw ContractException("Negative blankFallbacksAccepted")
        if (a.notes.size > 30) throw ContractException("Too many attestation notes")
        for (note in a.notes) requireSingleLine(note, 300, "attestation note")
        if (a.status == "PASS" && a.scope == "reference-raster") {
            if (a.referenceRasterizer.isBlank() || a.dpi <= 0.0 || a.mad == null || a.deltaGt8Ratio == null) {
                throw ContractException("reference-raster PASS requires referenceRasterizer, dpi, measured mad and deltaGt8Ratio")
            }
            if (a.mad > MAX_MAD_NORMALIZED + 1e-9 || a.deltaGt8Ratio > MAX_DELTA_GT8_RATIO) {
                throw ContractException("reference-raster PASS metrics exceed E_vis thresholds (MAD<=1/255, delta>8<=0.1%)")
            }
            if (a.blankFallbacksAccepted != 0) {
                throw ContractException("reference-raster PASS requires blankFallbacksAccepted=0")
            }
        }
    }

    fun validateHeadings(headings: List<LayoutHeading>, sourceHeight: Float) {
        if (headings.size > Limits.MAX_LAYOUT_HEADINGS_PER_PAGE) throw ContractException("Too many layout headings")
        for (h in headings) {
            if (h.level !in 1..6 || !h.y.isFinite() || h.y < 0f || h.y > sourceHeight) {
                throw ContractException("Invalid layout heading level or y")
            }
            requireSingleLine(h.text, Limits.MAX_OUTLINE_TITLE_CHARS, "heading title")
        }
    }

    fun validateFormFields(fields: List<LayoutFormField>, layout: Block.Layout) {
        if (fields.size > Limits.MAX_LAYOUT_FORM_FIELDS_PER_PAGE) throw ContractException("Too many layout form fields")
        for (field in fields) {
            if (!formNameRegex.matches(field.name) || field.fieldType !in FORM_FIELD_TYPES) {
                throw ContractException("Invalid form field name or type")
            }
            if (field.value.length > 2_000 || field.value.any { it.code < 0x20 || it.code == 0x7f }) {
                throw ContractException("Invalid form field value")
            }
            requireSingleLine(field.label, 500, "form field label", allowBlank = true)
            if (field.options.size > 200 || field.options.any {
                    it.isBlank() || it.length > 500 || it.any { ch -> ch.code < 0x20 || ch.code == 0x7f }
                }) {
                throw ContractException("Invalid form field options")
            }
            if (field.fieldType == "dropdown" && field.options.isEmpty() && field.value.isNotEmpty()) {
                throw ContractException("Dropdown field with empty options must have an empty value")
            }
            if (field.fieldType in setOf("radio", "dropdown") && field.options.isNotEmpty() && field.value !in field.options) {
                throw ContractException("Form field value not in options for ${field.name}")
            }
            if (field.fieldType == "radio") {
                val radioOption = Regex("^[A-Za-z0-9_.-]{1,64}$")
                if (field.options.isEmpty() || field.options.any { !radioOption.matches(it) }) {
                    throw ContractException("Radio form field options must be non-empty ASCII tokens")
                }
                if (field.options.any { it == "Off" }) {
                    throw ContractException("Radio form field option 'Off' is reserved for PDF appearance state")
                }
            }
            if (field.fieldType == "checkbox" && field.value !in setOf("true", "false")) {
                throw ContractException("Checkbox form field value must be 'true' or 'false'")
            }
            if (field.fontSize != null && (!field.fontSize.isFinite() || field.fontSize < 1.0 || field.fontSize > 512.0)) {
                throw ContractException("Invalid form field fontSize")
            }
            if (field.color != null && !FORM_COLOR_RE.matches(field.color)) {
                throw ContractException("Invalid form field color")
            }
            if (field.align != null && field.align !in setOf("left", "center", "right")) {
                throw ContractException("Invalid form field align")
            }
            validateSourceRect(field.rect, layout)
        }
    }
}

internal fun strictBoolField(json: JSONObject, key: String, default: Boolean): Boolean {
    if (!json.has(key) || json.isNull(key)) return default
    return json.opt(key) as? Boolean ?: throw ContractException("$key must be a boolean")
}

private fun stringList(json: JSONObject, key: String, maxCount: Int): List<String> {
    if (!json.has(key) || json.isNull(key)) return emptyList()
    val arr = json.optJSONArray(key) ?: throw ContractException("$key must be an array")
    if (arr.length() > maxCount) throw ContractException("Too many items in $key")
    return (0 until arr.length()).map { i ->
        arr.opt(i) as? String ?: throw ContractException("$key[$i] must be a string")
    }
}

internal fun parseSnapshotEnvelope(json: JSONObject?): SnapshotEnvelope {
    if (json == null) return SnapshotEnvelope()
    val hCapRaw = if (json.has("hCap")) ContractParser.strictNumber(json, "hCap", Double.NaN).toDouble() else 20_000.0
    return SnapshotEnvelope(
        strategy = stringField(json, "strategy", "document"),
        interactionState = stringField(json, "interactionState", "visible"),
        colorSpace = stringField(json, "colorSpace", "srgb"),
        scrollLazyLoad = strictBoolField(json, "scrollLazyLoad", true),
        lazyReturnToTop = strictBoolField(json, "lazyReturnToTop", true),
        animationFreeze = strictBoolField(json, "animationFreeze", true),
        stickyMode = stringField(json, "stickyMode", "in-flow"),
        fixedMode = stringField(json, "fixedMode", "once-ledger"),
        hCap = hCapRaw.toFloat(),
        pCap = strictInt(json, "pCap", 200),
        finalHeightPx = ContractParser.strictNumber(json, "finalHeightPx", 0.0),
        coverageRatio = ContractParser.strictNumber(json, "coverageRatio", 1.0),
        stopReason = stringField(json, "stopReason", "complete"),
        frozen = strictBoolField(json, "frozen", true),
        snapshotId = stringField(json, "snapshotId", "default"),
    )
}

internal fun parseModeRisk(json: JSONObject?): ModeRiskRecord {
    if (json == null) return ModeRiskRecord()
    return ModeRiskRecord(
        riskFeatures = stringList(json, "riskFeatures", 64),
        promptShown = strictBoolField(json, "promptShown", false),
        selectedMode = stringField(json, "selectedMode", "semantic"),
        choiceSource = stringField(json, "choiceSource", "default-no-risk"),
        limitationsPresented = strictBoolField(json, "limitationsPresented", false),
        semanticLimitCodes = stringList(json, "semanticLimitCodes", 50),
    )
}

private fun parseNullableRect(json: JSONObject, key: String): SourceRect? {
    if (!json.has(key) || json.isNull(key)) return null
    val obj = json.optJSONObject(key) ?: throw ContractException("$key must be an object")
    return SourceRect(
        ContractParser.strictNumber(obj, "x", Double.NaN),
        ContractParser.strictNumber(obj, "y", Double.NaN),
        ContractParser.strictNumber(obj, "width", Double.NaN),
        ContractParser.strictNumber(obj, "height", Double.NaN),
    )
}

internal fun parseLosses(json: JSONArray?): List<LossEntry> {
    if (json == null) return emptyList()
    if (json.length() > Limits.MAX_LOSS_ENTRIES) throw ContractException("Too many loss ledger entries")
    return (0 until json.length()).map { i ->
        val item = json.optJSONObject(i) ?: throw ContractException("losses[$i] must be an object")
        val mechanism = item.opt("mechanism") as? String ?: throw ContractException("loss mechanism must be a string")
        val code = item.opt("code") as? String ?: throw ContractException("loss code must be a string")
        val reason = item.opt("reason") as? String ?: throw ContractException("loss reason must be a string")
        LossEntry(
            code = code,
            count = strictInt(item, "count", 1),
            bbox = parseNullableRect(item, "bbox"),
            mechanism = mechanism,
            reason = reason,
            severity = stringField(item, "severity", "warn"),
            sliceIndex = if (item.has("sliceIndex") && !item.isNull("sliceIndex")) strictInt(item, "sliceIndex", 0) else null,
            category = if (item.has("category") && !item.isNull("category")) stringField(item, "category", "") else null,
        )
    }
}

private fun nullableDouble(json: JSONObject, key: String): Double? {
    if (!json.has(key) || json.isNull(key)) return null
    val raw = json.opt(key)
    if (raw !is Number) throw ContractException("$key must be a number")
    return raw.toDouble()
}

private fun nullableInt(json: JSONObject, key: String): Int? {
    if (!json.has(key) || json.isNull(key)) return null
    return strictInt(json, key, 0)
}

internal fun parseAttestation(json: JSONObject?): ContractAttestation {
    if (json == null) return ContractAttestation()
    return ContractAttestation(
        status = stringField(json, "status", "NOT_RUN"),
        scope = stringField(json, "scope", "contract-geometry"),
        referenceRasterizer = stringField(json, "referenceRasterizer", ""),
        dpi = nullableDouble(json, "dpi") ?: 0.0,
        mad = nullableDouble(json, "mad"),
        deltaGt8Ratio = nullableDouble(json, "deltaGt8Ratio"),
        textNodeRecall = nullableDouble(json, "textNodeRecall"),
        linkCoverage = nullableDouble(json, "linkCoverage"),
        textBboxCrossings = nullableInt(json, "textBboxCrossings"),
        blankPages = nullableInt(json, "blankPages"),
        blankFallbacksAccepted = strictInt(json, "blankFallbacksAccepted", 0),
        notes = stringList(json, "notes", 30),
    )
}

internal fun parseLayoutHeadings(json: JSONArray?): List<LayoutHeading> {
    if (json == null) return emptyList()
    if (json.length() > Limits.MAX_LAYOUT_HEADINGS_PER_PAGE) throw ContractException("Too many layout headings")
    return (0 until json.length()).map { i ->
        val item = json.optJSONObject(i) ?: throw ContractException("headings[$i] must be an object")
        LayoutHeading(
            level = strictInt(item, "level", 1),
            text = item.opt("text") as? String ?: throw ContractException("heading text must be a string"),
            y = ContractParser.strictNumber(item, "y", Double.NaN),
        )
    }
}

internal fun parseLayoutFormFields(json: JSONArray?): List<LayoutFormField> {
    if (json == null) return emptyList()
    if (json.length() > Limits.MAX_LAYOUT_FORM_FIELDS_PER_PAGE) throw ContractException("Too many layout form fields")
    return (0 until json.length()).map { i ->
        val item = json.optJSONObject(i) ?: throw ContractException("formFields[$i] must be an object")
        val rectJson = item.optJSONObject("rect") ?: throw ContractException("form field rect required")
        LayoutFormField(
            name = item.opt("name") as? String ?: throw ContractException("form field name must be a string"),
            fieldType = item.opt("fieldType") as? String ?: throw ContractException("form field fieldType must be a string"),
            value = stringField(item, "value", ""),
            options = stringList(item, "options", 200),
            rect = SourceRect(
                ContractParser.strictNumber(rectJson, "x", Double.NaN),
                ContractParser.strictNumber(rectJson, "y", Double.NaN),
                ContractParser.strictNumber(rectJson, "width", Double.NaN),
                ContractParser.strictNumber(rectJson, "height", Double.NaN),
            ),
            label = stringField(item, "label", ""),
            fontSize = when (val v = item.opt("fontSize")) {
                null, org.json.JSONObject.NULL -> null
                is Number -> v.toDouble()
                else -> Double.NaN
            },
            color = when (val v = item.opt("color")) {
                null, org.json.JSONObject.NULL -> null
                is String -> v
                else -> ""
            },
            align = when (val v = item.opt("align")) {
                null, org.json.JSONObject.NULL -> null
                is String -> v
                else -> ""
            },
        )
    }
}
