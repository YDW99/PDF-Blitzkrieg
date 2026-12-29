// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ContractParserTest {
    private val valid = """
        {"contract":"pdf-blitzkrieg/page-content","version":4,
         "meta":{"title":"Fixture","sourceUrl":"https://example.test"},
         "pages":[{"blocks":[
           {"type":"heading","level":1,"text":"Title"},
           {"type":"paragraph","runs":[{"text":"Hello","bold":true,"size":16,"color":"#111111"}]},
           {"type":"table","rows":[["a","b"],["1","2"]],"headerRow":true}
         ]}],"resources":{}}
    """.trimIndent()

    private fun visual(runJson: String, sourceWidth: String = "390", sourceHeight: String = "800") = """
        {"contract":"pdf-blitzkrieg/page-content","version":4,
         "meta":{"title":"Visual","layout":"visual"},
         "pages":[{"blocks":[{"type":"image","ref":"img://visual-0","widthHint":499,
           "sourceWidth":$sourceWidth,"sourceHeight":$sourceHeight,"textRuns":[$runJson]}]}],
         "resources":{"img://visual-0":{"mime":"image/jpeg","data":"AA=="}}}
    """.trimIndent()

    private fun visualPages(pages: String): String = """
        {"contract":"pdf-blitzkrieg/page-content","version":4,
         "pages":[$pages],"resources":{}}
    """.trimIndent()

    private fun assertInvalid(contract: String) {
        try {
            ContractParser.parse(contract)
            fail("Invalid visual text layer must be rejected")
        } catch (_: ContractException) {
            // Expected strict input rejection.
        }
    }

    @Test fun parsesFrozenContract() {
        val parsed = ContractParser.parse(valid)
        assertEquals(4, parsed.version)
        assertEquals("Fixture", parsed.meta.title)
        assertEquals(3, parsed.pages.single().blocks.size)
        assertEquals(PrintOptions(), parsed.meta.print)
    }

    @Test fun parsesAndValidatesOptionalPrintGeometryForEveryContractVersion() {
        val parsed = ContractParser.parse(valid.replace(
            "\"sourceUrl\":\"https://example.test\"",
            "\"sourceUrl\":\"https://example.test\",\"print\":{" +
                "\"paper\":\"letter\",\"orientation\":\"landscape\"," +
                "\"margins\":{\"top\":10,\"right\":20,\"bottom\":30,\"left\":40}," +
                "\"pageRange\":\"1-3, 2,5\"}",
        ))
        assertEquals(PaperSize.LETTER, parsed.meta.print.paper)
        assertEquals(PageOrientation.LANDSCAPE, parsed.meta.print.orientation)
        assertEquals(PageMargins(10f, 20f, 30f, 40f), parsed.meta.print.margins)
        assertEquals("1-3,5", parsed.meta.print.pageRange)
        val geometry = PageGeometry.from(parsed.meta.print)
        assertEquals(792, geometry.pageWidth)
        assertEquals(612, geometry.pageHeight)
    }

    @Test fun rejectsInvalidPrintGeometryAndPageRanges() {
        val invalidPrint = listOf(
            "\"paper\":\"tabloid\"",
            "\"orientation\":\"sideways\"",
            "\"margins\":{\"left\":-1}",
            "\"margins\":{\"top\":145}",
            "\"pageRange\":\"3-1\"",
            "\"pageRange\":\"0\"",
        )
        invalidPrint.forEach { option ->
            val json = valid.replace(
                "\"sourceUrl\":\"https://example.test\"",
                "\"sourceUrl\":\"https://example.test\",\"print\":{$option}",
            )
            assertInvalid(json)
        }
        assertInvalid(valid.replace("\"meta\":{", "\"meta\":{\"print\":\"invalid\","))
    }

    @Test fun parsesVisualSnapshotPagesWithoutChangingContractVersion() {
        val visual = """
            {"contract":"pdf-blitzkrieg/page-content","version":4,
             "meta":{"title":"Portal","layout":"visual"},
             "pages":[
               {"blocks":[{"type":"image","ref":"img://visual-0","widthHint":499}]},
               {"blocks":[{"type":"image","ref":"img://visual-1","widthHint":499}]}
             ],
             "resources":{
               "img://visual-0":{"mime":"image/jpeg","data":"AA=="},
               "img://visual-1":{"mime":"image/jpeg","data":"AA=="}
             }}
        """.trimIndent()
        val parsed = ContractParser.parse(visual)
        assertEquals(4, parsed.version)
        assertEquals(2, parsed.pages.size)
        parsed.pages.forEachIndexed { index, page ->
            val image = page.blocks.single() as Block.Image
            assertEquals("img://visual-$index", image.ref)
            assertEquals(499, image.widthHint)
            assertTrue(image.textRuns.isEmpty())
        }
    }

    @Test fun parsesSelectableVisualTextLayer() {
        val parsed = ContractParser.parse(visual("""{"text":"城市 Portal","x":12.5,"y":40,"width":180,"height":24,"fontSize":18,"bold":true}"""))
        val image = parsed.pages.single().blocks.single() as Block.Image
        assertEquals(390f, image.sourceWidth)
        assertEquals(800f, image.sourceHeight)
        assertEquals(VisualTextRun("城市 Portal", 12.5f, 40f, 180f, 24f, 18f, true), image.textRuns.single())
    }

    @Test fun acceptsVisualGeometryWithoutTextForImageOnlyPages() {
        val image = ContractParser.parse(visual("")).pages.single().blocks.single() as Block.Image
        assertTrue(image.textRuns.isEmpty())
        assertEquals(390f, image.sourceWidth)
    }

    @Test fun rejectsMissingOrInvalidVisualSourceDimensions() {
        val run = """{"text":"Visible","x":1,"y":1,"width":20,"height":10,"fontSize":10}"""
        assertInvalid(visual(run, sourceWidth = "0"))
        assertInvalid(visual(run, sourceHeight = "\"NaN\""))
        assertInvalid(visual(run, sourceWidth = "2_000_001".replace("_", "")))
    }

    @Test fun rejectsNonFiniteNegativeAndOutOfBoundsTextGeometry() {
        val invalid = listOf(
            """{"text":"Visible","x":"NaN","y":1,"width":20,"height":10,"fontSize":10}""",
            """{"text":"Visible","x":-1,"y":1,"width":20,"height":10,"fontSize":10}""",
            """{"text":"Visible","x":380,"y":1,"width":20,"height":10,"fontSize":10}""",
            """{"text":"Visible","x":1,"y":795,"width":20,"height":10,"fontSize":10}""",
            """{"text":"Visible","x":1,"y":1,"width":20,"height":10,"fontSize":0}""",
        )
        invalid.forEach { assertInvalid(visual(it)) }
    }

    @Test fun rejectsBlankAndOverlongVisualTextRuns() {
        assertInvalid(visual("""{"text":"   ","x":1,"y":1,"width":20,"height":10,"fontSize":10}"""))
        val long = "a".repeat(Limits.MAX_VISUAL_TEXT_RUN_CHARS + 1)
        assertInvalid(visual("""{"text":"$long","x":1,"y":1,"width":20,"height":10,"fontSize":10}"""))
    }

    @Test fun rejectsTooManyRunsInOneVisualImage() {
        val run = """{"text":"x","x":1,"y":1,"width":20,"height":10,"fontSize":10}"""
        assertInvalid(visual((1..Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE + 1).joinToString(",") { run }))
    }

    @Test fun rejectsTooManyTotalVisualTextRuns() {
        val run = """{"text":"x","x":1,"y":1,"width":20,"height":10,"fontSize":10}"""
        val runs = (1..Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE).joinToString(",") { run }
        val pages = (1..(Limits.MAX_VISUAL_TEXT_RUNS / Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE) + 1).joinToString(",") { index ->
            """{"blocks":[{"type":"image","ref":"img://v$index","widthHint":499,"sourceWidth":390,"sourceHeight":800,"textRuns":[$runs]}]}"""
        }
        val resources = (1..(Limits.MAX_VISUAL_TEXT_RUNS / Limits.MAX_VISUAL_TEXT_RUNS_PER_IMAGE) + 1).joinToString(",") { index ->
            """"img://v$index":{"mime":"image/jpeg","data":"AA=="}"""
        }
        assertInvalid(visualPages(pages).replace("\"resources\":{}", "\"resources\":{$resources}"))
    }

    @Test fun rejectsTooMuchTotalVisualText() {
        val text = "文".repeat(Limits.MAX_VISUAL_TEXT_RUN_CHARS)
        val run = """{"text":"$text","x":1,"y":1,"width":20,"height":10,"fontSize":10}"""
        val count = Limits.MAX_VISUAL_TEXT_CHARS / Limits.MAX_VISUAL_TEXT_RUN_CHARS + 1
        assertInvalid(visual((1..count).joinToString(",") { run }))
    }

    @Test fun parsesV4LayoutWithIndependentTextImageAndDecoration() {
        val parsed = ContractParser.parse("""
            {"contract":"pdf-blitzkrieg/page-content","version":4,
             "meta":{"title":"Structured","layout":"structured"},
             "pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
               {"type":"rect","x":0,"y":0,"width":390,"height":800,"fill":"#FFFFFFFF","radius":0},
               {"type":"text","text":"独立文本","x":12,"y":20,"width":160,"height":24,"fontSize":18,"bold":true,"color":"#FF112233"},
               {"type":"image","ref":"img://icon","x":200,"y":20,"width":24,"height":24,"role":"icon","fit":"contain","radius":0}
             ]}]}],
             "resources":{"img://icon":{"mime":"image/png","data":"AA=="}}}
        """.trimIndent())
        assertEquals(4, parsed.version)
        assertEquals("structured", parsed.meta.layout)
        val layout = parsed.pages.single().blocks.single() as Block.Layout
        assertEquals(3, layout.elements.size)
        assertTrue(layout.elements[0] is LayoutElement.Rect)
        assertTrue(layout.elements[1] is LayoutElement.Text)
        assertEquals("icon", (layout.elements[2] as LayoutElement.Image).role)
    }

    @Test fun structuredLayoutInLegacyV1RejectedWithUpgradePromptPerQ6() {
        val layout = """
            {"contract":"pdf-blitzkrieg/page-content","version":1,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[]}
            ]}],"resources":{}}
        """.trimIndent()
        try {
            ContractParser.parse(layout)
            fail("Legacy v1 must be rejected")
        } catch (error: UnsupportedContractVersion) {
            assertEquals(1, error.requested)
            assertTrue(error.message!!.contains("upgrade", ignoreCase = true))
        }
    }

    @Test fun rejectsStructuredImageWithMissingResource() {
        val missing = """
            {"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
                {"type":"image","ref":"img://missing","x":0,"y":0,"width":20,"height":20}
              ]}
            ]}],"resources":{}}
        """.trimIndent()
        assertInvalid(missing)
    }

    @Test fun rejectsStructuredTextOutsideEverySourceSlice() {
        val outside = """
            {"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
                {"type":"text","text":"outside","x":0,"y":800,"width":20,"height":20,"fontSize":12}
              ]}
            ]}],"resources":{}}
        """.trimIndent()
        assertInvalid(outside)
    }

    @Test fun parsesV4UriFragmentsAndInternalDestination() {
        val parsed = ContractParser.parse("""
            {"contract":"pdf-blitzkrieg/page-content","version":4,
             "meta":{"title":"Linked","layout":"structured"},"pages":[
               {"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
                 {"type":"text","text":"Linked text","x":10,"y":20,"width":200,"height":40,"fontSize":14}
               ],"links":[
                 {"fragments":[{"x":10,"y":20,"width":90,"height":18},{"x":10,"y":40,"width":70,"height":18}],
                  "action":{"type":"uri","uri":"https://example.test/path?q=PDF%20Blitzkrieg&lang=zh-CN"},"description":"External"},
                 {"fragments":[{"x":120,"y":20,"width":60,"height":18}],
                  "action":{"type":"goto","destination":"target-1"},"description":"Internal"}
               ],"destinations":[]}]},
               {"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":[],
                 "destinations":[{"id":"target-1","y":120}]}]}
             ],"resources":{}}
        """.trimIndent())
        assertEquals(4, parsed.version)
        val first = parsed.pages[0].blocks.single() as Block.Layout
        assertEquals(2, first.links.size)
        assertEquals(2, first.links[0].fragments.size)
        assertEquals("External", first.links[0].description)
        assertEquals(LayoutAction.GoTo("target-1"), first.links[1].action)
        val second = parsed.pages[1].blocks.single() as Block.Layout
        assertEquals(LayoutDestination("target-1", 120f), second.destinations.single())
    }

    @Test fun rejectsUnsafeStructuredLinkSchemesAndControlCharacters() {
        val schemes = listOf("javascript:alert(1)", "data:text/html,hello", "file:///sdcard/a",
            "content://downloads/a", "intent://scan", "/relative-only", "https://example.test/\u0001")
        schemes.forEach { uri ->
            val encoded = org.json.JSONObject.quote(uri).let { it.substring(1, it.length - 1) }
            assertInvalid("""
                {"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
                  {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":[
                    {"fragments":[{"x":1,"y":1,"width":20,"height":10}],
                     "action":{"type":"uri","uri":"$encoded"}}
                  ],"destinations":[]}
                ]}],"resources":{}}
            """.trimIndent())
        }
    }

    @Test fun rejectsMissingDuplicateAndLegacyStructuredDestinations() {
        val missing = """
            {"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":[
                {"fragments":[{"x":1,"y":1,"width":20,"height":10}],
                 "action":{"type":"goto","destination":"absent"}}
              ],"destinations":[]}
            ]}],"resources":{}}
        """.trimIndent()
        assertInvalid(missing)
        assertInvalid(missing.replace("\"version\":4", "\"version\":999"))
        val duplicate = missing.replace("\"action\":{\"type\":\"goto\",\"destination\":\"absent\"}",
            "\"action\":{\"type\":\"uri\",\"uri\":\"https://example.test\"}")
            .replace("\"destinations\":[]", "\"destinations\":[{\"id\":\"same\",\"y\":1}]")
            .replace("\"resources\":{}", "\"resources\":{}")
            .replace("]}],\"resources\"", "]},{\"blocks\":[{\"type\":\"layout\",\"sourceWidth\":390,\"sourceHeight\":800,\"elements\":[],\"links\":[],\"destinations\":[{\"id\":\"same\",\"y\":2}]}]}],\"resources\"")
        assertInvalid(duplicate)
    }

    @Test fun enforcesStructuredLinkAndFragmentBudgets() {
        val link = """{"fragments":[{"x":1,"y":1,"width":20,"height":10}],"action":{"type":"uri","uri":"https://example.test"}}"""
        val links = (0..Limits.MAX_LAYOUT_LINKS_PER_PAGE).joinToString(",") { link }
        assertInvalid("""
            {"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":[$links],"destinations":[]}
            ]}],"resources":{}}
        """.trimIndent())
        val fragments = (0..Limits.MAX_LINK_FRAGMENTS_PER_LINK).joinToString(",") {
            """{"x":1,"y":1,"width":20,"height":10}"""
        }
        assertInvalid("""
            {"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":[
                {"fragments":[$fragments],"action":{"type":"uri","uri":"https://example.test"}}
              ],"destinations":[]}
            ]}],"resources":{}}
        """.trimIndent())
    }

    @Test fun rejectsLegacyAndUnknownVersionsWithUpgradePrompt() {
        listOf(1, 2, 3, 99).forEach { version ->
            try {
                ContractParser.parse(valid.replace("\"version\":4", "\"version\":$version"))
                fail("Version $version must be rejected")
            } catch (error: UnsupportedContractVersion) {
                assertEquals(version, error.requested)
                assertTrue(error.message!!.contains("upgrade", ignoreCase = true))
            }
        }
    }

    @Test(expected = ContractException::class)
    fun rejectsNonRectangularTables() {
        ContractParser.parse(valid.replace("[\"1\",\"2\"]", "[\"1\"]"))
    }
}
