// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.io.File
import java.nio.file.Files
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Contract v4 only (Q6), envelope/risk/loss/attestation hard rules and W17 PathSafety. */
class ContractV4Test {
    @get:Rule val folder = TemporaryFolder()

    private val defaultBlock = """{"type":"layout","sourceWidth":400,"sourceHeight":800,"elements":[
        {"type":"text","text":"Hello","x":10,"y":20,"width":120,"height":20,"fontSize":14,"color":"#112233"}
    ]}"""

    private fun rootJson(version: Any = 4, block: JSONObject = JSONObject(defaultBlock)): JSONObject {
        return JSONObject()
            .put("contract", PageContentContract.CONTRACT_NAME)
            .put("version", version)
            .put("meta", JSONObject().put("title", "v4").put("sourceUrl", "https://example.test/a"))
            .put("pages", JSONArray().put(JSONObject().put("blocks", JSONArray().put(block))))
            .put("resources", JSONObject())
    }

    private fun withMeta(metaFields: JSONObject.() -> Unit): String {
        val root = rootJson()
        root.getJSONObject("meta").apply(metaFields)
        return root.toString()
    }

    private fun withTop(topFields: JSONObject.() -> Unit): String {
        val root = rootJson()
        root.apply(topFields)
        return root.toString()
    }

    private fun rectObj(): JSONObject = JSONObject()
        .put("x", 1).put("y", 2).put("width", 30).put("height", 20)

    private fun expectInvalid(json: String): ContractException {
        try {
            ContractParser.parse(json)
            throw AssertionError("Expected ContractException for $json")
        } catch (error: ContractException) {
            return error
        }
    }

    @Test fun defaultsAreV4DocumentSrgbAndNotPixelPass() {
        val parsed = ContractParser.parse(rootJson().toString())
        assertEquals(4, parsed.version)
        assertEquals(setOf(4), ContractParser.SUPPORTED_VERSIONS)
        assertEquals("semantic", parsed.meta.captureMode)
        assertEquals("U_sem", parsed.meta.coverageClass)
        assertEquals("", parsed.meta.trustedSurface)
        assertEquals("document", parsed.meta.envelope.strategy)
        assertEquals("srgb", parsed.meta.envelope.colorSpace)
        assertEquals(20_000f, parsed.meta.envelope.hCap, 0.01f)
        assertEquals(200, parsed.meta.envelope.pCap)
        assertEquals("NOT_RUN", parsed.attestation.status)
        assertNull(parsed.attestation.mad)
        assertTrue(parsed.losses.isEmpty())
    }

    @Test fun legacyVersionsRejectedWithUpgradePromptAndNonIntegersAre400() {
        for (old in listOf(1, 2, 3, 99)) {
            val error = expectInvalid(rootJson(version = old).toString())
            assertTrue(error is UnsupportedContractVersion)
            assertEquals(old, (error as UnsupportedContractVersion).requested)
            assertTrue(error.message!!.contains("upgrade", ignoreCase = true))
            assertTrue(error.message!!.contains("v4", ignoreCase = true))
        }
        for (raw in listOf("4", "2", 4.5, true, false, "abc")) {
            val error = expectInvalid(rootJson(version = raw).toString())
            assertFalse("Non-integer type must not be 415: $raw", error is UnsupportedContractVersion)
        }
        val missingRoot = rootJson().apply { remove("version") }
        val missingError = expectInvalid(missingRoot.toString())
        assertFalse(missingError is UnsupportedContractVersion)
    }

    @Test fun envelopeRejectsWideGamutBadStrategyAndDocumentPolicyViolations() {
        expectInvalid(withMeta { put("envelope", JSONObject().put("colorSpace", "display-p3")) })
        expectInvalid(withMeta { put("envelope", JSONObject().put("colorSpace", "icc")) })
        expectInvalid(withMeta { put("envelope", JSONObject().put("strategy", "unknown")) })
        expectInvalid(withMeta { put("envelope", JSONObject().put("hCap", 10)) })
        expectInvalid(withMeta { put("envelope", JSONObject().put("pCap", 0)) })
        expectInvalid(withMeta { put("envelope", JSONObject().put("strategy", "document").put("stickyMode", "viewport")) })
        expectInvalid(withMeta { put("envelope", JSONObject().put("strategy", "document").put("scrollLazyLoad", false)) })
    }

    @Test fun validCustomEnvelopeParses() {
        val parsed = ContractParser.parse(withMeta {
            put("envelope", JSONObject()
                .put("strategy", "document").put("interactionState", "expand-all")
                .put("hCap", 12000).put("stopReason", "h-cap").put("coverageRatio", 0.5)
                .put("finalHeightPx", 12000).put("snapshotId", "snap_1"))
        })
        assertEquals("expand-all", parsed.meta.envelope.interactionState)
        assertEquals(0.5f, parsed.meta.envelope.coverageRatio, 0.0001f)
        assertEquals("h-cap", parsed.meta.envelope.stopReason)
    }

    @Test fun modeRiskForbidsSilentSelectionAndUnpresentedSemanticLimits() {
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", false).put("selectedMode", "semantic").put("choiceSource", "default-no-risk"))
        })
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", true).put("selectedMode", "semantic").put("choiceSource", "default-no-risk"))
        })
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", true).put("selectedMode", "semantic").put("choiceSource", "user")
                .put("limitationsPresented", false))
        })
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("Canvas_Present")))
                .put("promptShown", true).put("selectedMode", "visual-complete").put("choiceSource", "user"))
        })

        val ok = ContractParser.parse(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present", "cross-origin-iframe")))
                .put("promptShown", true).put("selectedMode", "semantic").put("choiceSource", "user")
                .put("limitationsPresented", true).put("semanticLimitCodes", JSONArray(listOf("OPAQUE_TEXT"))))
        })
        assertEquals(listOf("canvas-present", "cross-origin-iframe"), ok.meta.risk.riskFeatures)
        assertTrue(ok.meta.risk.promptShown)
        assertTrue(ok.meta.risk.limitationsPresented)
    }

    @Test fun savedPreferenceModeChoiceAllowsOptOutButRequiresHonestFlagsAndLimitations() {
        val ok = ContractParser.parse(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", false).put("selectedMode", "semantic").put("choiceSource", "saved-preference")
                .put("limitationsPresented", true).put("semanticLimitCodes", JSONArray(listOf("OPAQUE_REGION"))))
        })
        assertEquals("saved-preference", ok.meta.risk.choiceSource)
        assertFalse(ok.meta.risk.promptShown)

        // saved-preference with promptShown=true would be a false audit claim -> rejected.
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", true).put("selectedMode", "semantic").put("choiceSource", "saved-preference")
                .put("limitationsPresented", true))
        })
        // Saved semantic preference on risky page still requires presented limitations.
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", false).put("selectedMode", "semantic").put("choiceSource", "saved-preference")
                .put("limitationsPresented", false))
        })
        // default-no-risk on risky pages remains forbidden even with promptShown=false.
        expectInvalid(withMeta {
            put("risk", JSONObject().put("riskFeatures", JSONArray(listOf("canvas-present")))
                .put("promptShown", false).put("selectedMode", "semantic").put("choiceSource", "default-no-risk")
                .put("limitationsPresented", true))
        })
    }

    @Test fun uRefRequiresTrustedSurfaceAndVisualCloneCannotClaimURef() {
        expectInvalid(withMeta { put("coverageClass", "U_ref") })
        expectInvalid(withMeta { put("captureMode", "visual-complete") })
        expectInvalid(withMeta { put("captureMode", "visual-clone").put("coverageClass", "U_ref").put("trustedSurface", "chrome-cdp") })
        expectInvalid(withMeta {
            put("captureMode", "visual-complete").put("coverageClass", "U_ref")
                .put("trustedSurface", "chrome-cdp") // envelope.snapshotId defaults to "default"
        })
        expectInvalid(withMeta { put("trustedSurface", "unknown-provider") })

        val ok = ContractParser.parse(withMeta {
            put("captureMode", "visual-complete").put("coverageClass", "U_ref").put("trustedSurface", "chrome-cdp")
            put("envelope", JSONObject().put("snapshotId", "cdp-snap-1").put("finalHeightPx", 800))
        })
        assertEquals("U_ref", ok.meta.coverageClass)
        assertEquals("chrome-cdp", ok.meta.trustedSurface)
        assertEquals("visual-complete", ok.meta.captureMode)

        val clone = ContractParser.parse(withMeta {
            put("layout", "visual").put("captureMode", "visual-clone").put("coverageClass", "U_cur")
        })
        assertEquals("U_cur", clone.meta.coverageClass)
    }

    @Test fun lossLedgerRulesAndLogInjectionGuard() {
        fun loss(code: String, mechanism: String = "M1", reason: String = "reason", count: Int = 1, bbox: JSONObject? = rectObj()) =
            JSONObject().put("code", code).put("mechanism", mechanism).put("reason", reason).put("count", count)
                .apply { if (bbox != null) put("bbox", bbox) }

        expectInvalid(withTop { put("losses", JSONArray().put(loss("OPAQUE_REGION", bbox = null))) })
        expectInvalid(withTop { put("losses", JSONArray().put(loss("OPAQUE_REGION", mechanism = "M14"))) })
        expectInvalid(withTop { put("losses", JSONArray().put(loss("OPAQUE_REGION", count = 0))) })
        expectInvalid(withTop { put("losses", JSONArray().put(loss("OPAQUE_REGION", reason = "line1\nline2"))) })
        expectInvalid(withTop { put("losses", JSONArray().put(loss("bad-code"))) })

        val ok = ContractParser.parse(withTop {
            put("losses", JSONArray()
                .put(loss("OPAQUE_REGION").put("severity", "opaque").put("category", "F1"))
                .put(loss("CONTENT_TRUNCATED", mechanism = "M5", reason = "H_cap reached", bbox = null)))
        })
        assertEquals(2, ok.losses.size)
        assertNotNull(ok.losses[0].bbox)
        assertNull(ok.losses[1].bbox)
    }

    @Test fun attestationReferenceRasterPassRequiresMeasuredPixelThresholds() {
        fun att(extra: JSONObject.() -> Unit) = withTop {
            put("attestation", JSONObject().put("status", "PASS").put("scope", "reference-raster")
                .put("referenceRasterizer", "pymupdf").put("dpi", 96).apply(extra))
        }
        expectInvalid(att { })
        expectInvalid(att { put("mad", 0.01).put("deltaGt8Ratio", 0) })
        expectInvalid(att { put("mad", 0).put("deltaGt8Ratio", 0.01) })
        expectInvalid(att { put("mad", 0).put("deltaGt8Ratio", 0).put("blankFallbacksAccepted", 1) })
        expectInvalid(withTop { put("attestation", JSONObject().put("status", "NOT_RUN").put("mad", "NaN")) })

        val ok = ContractParser.parse(att { put("mad", 0.0005).put("deltaGt8Ratio", 0.0002).put("blankFallbacksAccepted", 0) })
        assertEquals("PASS", ok.attestation.status)
        assertEquals("reference-raster", ok.attestation.scope)
        assertNotNull(ok.attestation.mad)

        val notRun = ContractParser.parse(withTop {
            put("attestation", JSONObject().put("status", "NOT_RUN").put("scope", "reference-raster").put("notes", JSONArray(listOf("device NOT_RUN"))))
        })
        assertEquals("NOT_RUN", notRun.attestation.status)
    }

    @Test fun sourceUrlOnlyAllowsCleanHttpHttps() {
        val badUrls = listOf(
            "file:///etc/passwd", "javascript:alert(1)", "content://com.android.contacts/a",
            "intent://scan", "about:blank", "https://user:pass@example.test/", "https://", "ftp://example.test/a",
        )
        for (url in badUrls) {
            expectInvalid(withMeta { put("sourceUrl", url) })
        }
        assertEquals("https://example.test/ok?q=1", ContractParser.parse(withMeta { put("sourceUrl", "https://example.test/ok?q=1") }).meta.sourceUrl)
    }

    @Test fun displayListV2FieldsAndHeadingsFormFieldsValidate() {
        val block = JSONObject()
            .put("type", "layout").put("sourceWidth", 400).put("sourceHeight", 800)
            .put("elements", JSONArray()
                .put(JSONObject()
                    .put("type", "text").put("text", "Hello").put("x", 10).put("y", 20)
                    .put("width", 120).put("height", 20).put("fontSize", 14).put("color", "#112233")
                    .put("opacity", 0.5).put("letterSpacing", 1.5).put("textTransform", "uppercase")
                    .put("writingMode", "vertical-rl").put("underlayText", true))
                .put(JSONObject()
                    .put("type", "rect").put("x", 0).put("y", 0).put("width", 400).put("height", 20)
                    .put("fill", "#8000FF00").put("opacity", 0.45))
                .put(JSONObject()
                    .put("type", "image").put("ref", "img://bg").put("x", 0).put("y", 0)
                    .put("width", 400).put("height", 800).put("role", "raster").put("fit", "fill")))
            .put("headings", JSONArray()
                .put(JSONObject().put("level", 1).put("text", "Chapter").put("y", 20))
                .put(JSONObject().put("level", 2).put("text", "Sub").put("y", 60)))
            .put("formFields", JSONArray()
                .put(JSONObject().put("name", "agree").put("fieldType", "checkbox").put("value", "true").put("rect", rectObj()))
                .put(JSONObject().put("name", "choice").put("fieldType", "dropdown").put("value", "A")
                    .put("options", JSONArray(listOf("A", "B"))).put("rect", rectObj()).put("label", "Pick")))

        val root = rootJson(block = block)
        root.getJSONObject("meta").put("layout", "raster")
        root.put("resources", JSONObject("""{"img://bg":{"mime":"image/png","data":"AA=="}}"""))
        val parsed = ContractParser.parse(root.toString())
        val layout = parsed.pages.single().blocks.single() as Block.Layout
        val text = layout.elements[0] as LayoutElement.Text
        assertEquals(0.5f, text.opacity, 0.0001f)
        assertEquals(1.5f, text.letterSpacing, 0.0001f)
        assertEquals("uppercase", text.textTransform)
        assertEquals("vertical-rl", text.writingMode)
        assertTrue(text.underlayText)
        assertEquals(0.45f, (layout.elements[1] as LayoutElement.Rect).opacity, 0.0001f)
        assertEquals(2, layout.headings.size)
        assertEquals(2, layout.formFields.size)

        fun withTextField(key: String, value: Any): String {
            val r = rootJson()
            val elem = r.getJSONArray("pages").getJSONObject(0).getJSONArray("blocks").getJSONObject(0)
                .getJSONArray("elements").getJSONObject(0)
            elem.put(key, value)
            return r.toString()
        }
        expectInvalid(withTextField("opacity", 1.2))
        expectInvalid(withTextField("opacity", -0.1))
        expectInvalid(withTextField("letterSpacing", 500))
        expectInvalid(withTextField("textTransform", "full-width"))
        expectInvalid(withTextField("writingMode", "sideways"))

        fun withFormField(field: JSONObject): String {
            val r = rootJson()
            r.getJSONArray("pages").getJSONObject(0).getJSONArray("blocks").getJSONObject(0)
                .put("formFields", JSONArray().put(field))
            return r.toString()
        }
        expectInvalid(withFormField(JSONObject().put("name", "r1").put("fieldType", "radio").put("value", "甲")
            .put("options", JSONArray(listOf("甲", "乙"))).put("rect", rectObj())))
        // PDF appearance state /Off is reserved; accepting it as a radio option token risks colliding
        // with the widget's off-state appearance key.
        expectInvalid(withFormField(JSONObject().put("name", "r_off").put("fieldType", "radio").put("value", "Off")
            .put("options", JSONArray(listOf("Off", "On"))).put("rect", rectObj()).put("label", "Pick")))
        expectInvalid(withFormField(JSONObject().put("name", "c1").put("fieldType", "checkbox").put("value", "yes").put("rect", rectObj())))
        expectInvalid(withFormField(JSONObject().put("name", "d1").put("fieldType", "dropdown").put("value", "Z")
            .put("options", JSONArray(listOf("A", "B"))).put("rect", rectObj())))
    }

    @Test fun contractGeometryPassRejectsPositiveTextBboxCrossings() {
        for (crossings in listOf(1, 5, 100)) {
            expectInvalid(withTop {
                put("attestation", JSONObject().put("status", "PASS").put("scope", "contract-geometry")
                    .put("textBboxCrossings", crossings))
            })
        }
        try {
            ContractV4Schema.validateAttestation(
                ContractAttestation(status = "PASS", scope = "contract-geometry", textBboxCrossings = 2),
            )
            fail("contract-geometry PASS with textBboxCrossings > 0 must be rejected")
        } catch (_: ContractException) { }

        for (crossings in listOf<Int?>(null, 0)) {
            val json = JSONObject().put("status", "PASS").put("scope", "contract-geometry")
            if (crossings != null) json.put("textBboxCrossings", crossings)
            val parsed = ContractParser.parse(withTop { put("attestation", json) })
            assertEquals("PASS", parsed.attestation.status)
            assertEquals(crossings, parsed.attestation.textBboxCrossings)
        }
        val partial = ContractParser.parse(withTop {
            put("attestation", JSONObject().put("status", "PARTIAL").put("scope", "contract-geometry")
                .put("textBboxCrossings", 3))
        })
        assertEquals(3, partial.attestation.textBboxCrossings)
    }

    @Test fun formOptionsRejectDelControlCharacter() {
        fun dropdownWithOption(badOption: String) = JSONObject()
            .put("name", "opt").put("fieldType", "dropdown").put("value", "clean")
            .put("options", JSONArray(listOf("clean", badOption))).put("rect", rectObj())
        fun withField(field: JSONObject) = rootJson().apply {
            getJSONArray("pages").getJSONObject(0).getJSONArray("blocks").getJSONObject(0)
                .put("formFields", JSONArray().put(field))
        }.toString()

        expectInvalid(withField(dropdownWithOption("bad\u007foption")))
        expectInvalid(withField(dropdownWithOption("bad\u0001option")))
        expectInvalid(withField(JSONObject()
            .put("name", "r1").put("fieldType", "radio").put("value", "A")
            .put("options", JSONArray(listOf("A", "B\u007f"))).put("rect", rectObj())))
        val ok = ContractParser.parse(withField(JSONObject()
            .put("name", "opt").put("fieldType", "dropdown").put("value", "clean option")
            .put("options", JSONArray(listOf("clean option", "other"))).put("rect", rectObj())))
        val layout = ok.pages.single().blocks.single() as Block.Layout
        assertEquals(listOf("clean option", "other"), layout.formFields.single().options)
    }

    @Test fun dropdownEmptyOptionsRequiresEmptyValue() {
        fun dropdown(value: String, options: JSONArray) = JSONObject()
            .put("name", "dd").put("fieldType", "dropdown").put("value", value)
            .put("options", options).put("rect", rectObj())
        fun withField(field: JSONObject) = rootJson().apply {
            getJSONArray("pages").getJSONObject(0).getJSONArray("blocks").getJSONObject(0)
                .put("formFields", JSONArray().put(field))
        }.toString()

        expectInvalid(withField(dropdown("non-empty", JSONArray())))
        expectInvalid(withField(dropdown("Z", JSONArray(listOf("A", "B")))))
        ContractParser.parse(withField(dropdown("", JSONArray())))
        ContractParser.parse(withField(dropdown("B", JSONArray(listOf("A", "B")))))
        ContractV4Schema.validateFormFields(
            listOf(LayoutFormField("dd", "dropdown", "", emptyList(), SourceRect(1f, 2f, 30f, 20f))),
            Block.Layout(400f, 800f, emptyList()),
        )
    }

    @Test fun pageLevelHeadingsAndFormFieldBudgetsAccumulateAcrossLayoutBlocks() {
        fun headings(count: Int, offset: Int = 0) = JSONArray().apply {
            repeat(count) { i ->
                put(JSONObject().put("level", 1).put("text", "Heading ${offset + i}").put("y", 10))
            }
        }
        fun fields(count: Int, prefix: String) = JSONArray().apply {
            repeat(count) { i ->
                put(JSONObject().put("name", "${prefix}_$i").put("fieldType", "text")
                    .put("value", "").put("rect", rectObj()))
            }
        }
        fun layoutBlock(h: JSONArray = JSONArray(), f: JSONArray = JSONArray()) = JSONObject()
            .put("type", "layout").put("sourceWidth", 400).put("sourceHeight", 800)
            .put("elements", JSONArray()).put("headings", h).put("formFields", f)
        fun pageOf(vararg blocks: JSONObject) = JSONObject().put("blocks", JSONArray(blocks.toList()))

        expectInvalid(rootJson().apply {
            put("pages", JSONArray().put(pageOf(layoutBlock(h = headings(110, 0)), layoutBlock(h = headings(110, 110)))))
        }.toString())
        expectInvalid(rootJson().apply {
            put("pages", JSONArray().put(pageOf(layoutBlock(f = fields(110, "a")), layoutBlock(f = fields(110, "b")))))
        }.toString())

        val okPage = pageOf(layoutBlock(h = headings(100, 0), f = fields(100, "a")),
            layoutBlock(h = headings(100, 100), f = fields(100, "b")))
        // Per-page budget resets on the next page while global budgets (2000) still hold.
        val ok = ContractParser.parse(rootJson().apply {
            put("pages", JSONArray().put(okPage).put(pageOf(
                layoutBlock(h = headings(100, 0), f = fields(100, "c")),
                layoutBlock(h = headings(100, 100), f = fields(100, "d")),
            )))
        }.toString())
        assertEquals(2, ok.pages.size)
        assertEquals(200, (ok.pages[0].blocks[0] as Block.Layout).let {
            it.headings.size + (ok.pages[0].blocks[1] as Block.Layout).headings.size
        })

        fun directLayout(h: Int, f: Int, prefix: String) = Block.Layout(
            400f, 800f, emptyList(),
            headings = List(h) { LayoutHeading(1, "$prefix-h$it", 10f) },
            formFields = List(f) { LayoutFormField("${prefix}_f$it", "text", "", emptyList(), SourceRect(1f, 2f, 30f, 20f)) },
        )
        fun directContract(blocks: List<Block>) = PageContentContract(Meta("direct"), listOf(PageContent(blocks)), emptyMap())
        try {
            validateContract(directContract(listOf(directLayout(110, 0, "a"), directLayout(110, 0, "b"))))
            fail("Direct contract with 220 headings on one page must be rejected")
        } catch (_: ContractException) { }
        try {
            validateContract(directContract(listOf(directLayout(0, 110, "a"), directLayout(0, 110, "b"))))
            fail("Direct contract with 220 form fields on one page must be rejected")
        } catch (_: ContractException) { }
        validateContract(directContract(listOf(directLayout(100, 100, "a"), directLayout(100, 100, "b"))))
    }

    @Test fun pathSafetyRejectsTraversalSymlinksAndEscapes() {
        val base = folder.newFolder("base")
        assertEquals("normal.pdf", PathSafety.resolveChild(base, "normal.pdf").name)
        for (bad in listOf("..", "../evil", "a/b", "a\\b", "/abs", "a..b", "a\u0000b", ".")) {
            try {
                PathSafety.resolveChild(base, bad)
                fail("Expected PathSafety rejection for $bad")
            } catch (_: Exception) { }
        }
        assertEquals("PDF-Blitzkrieg", PathSafety.safeOutputFileName("///..."))

        val outside = File(folder.root, "outside.pdf").apply { writeText("secret") }
        try {
            PathSafety.assertWithinDirectory(base, outside)
            fail("Outside file must be rejected")
        } catch (_: Exception) { }

        val realDir = folder.newFolder("real")
        val link = File(base, "linked-dir")
        Files.createSymbolicLink(link.toPath(), realDir.toPath())
        try {
            PathSafety.resolveChild(link, "child.pdf")
            fail("Symlink base must not be silently followed")
        } catch (_: Exception) {
        } finally {
            link.delete()
        }
    }

    @Test fun formFieldOptionalAppearanceStylesParsedAndValidated() {
        fun contractWithField(extra: JSONObject.() -> Unit): String {
            val r = rootJson()
            val f = JSONObject().put("name", "city").put("fieldType", "text").put("value", "杭州").put("rect", rectObj())
            f.extra()
            r.getJSONArray("pages").getJSONObject(0).getJSONArray("blocks").getJSONObject(0)
                .put("formFields", JSONArray().put(f))
            return r.toString()
        }
        val ok = ContractParser.parse(contractWithField {
            put("fontSize", 15.5).put("color", "#1e50c8").put("align", "center")
        })
        val layout = ok.pages.single().blocks.single() as Block.Layout
        val field = layout.formFields.single()
        assertEquals(15.5, field.fontSize!!, 0.0001)
        assertEquals("#1e50c8", field.color)
        assertEquals("center", field.align)

        val bare = ContractParser.parse(contractWithField {})
        val bf = (bare.pages.single().blocks.single() as Block.Layout).formFields.single()
        assertEquals(null, bf.fontSize)
        assertEquals(null, bf.color)
        assertEquals(null, bf.align)

        expectInvalid(contractWithField { put("fontSize", 0.5) })
        expectInvalid(contractWithField { put("fontSize", 999) })
        expectInvalid(contractWithField { put("fontSize", "15px") })
        expectInvalid(contractWithField { put("color", "blue") })
        expectInvalid(contractWithField { put("color", "#12345") })
        expectInvalid(contractWithField { put("align", "justify") })
    }
}
