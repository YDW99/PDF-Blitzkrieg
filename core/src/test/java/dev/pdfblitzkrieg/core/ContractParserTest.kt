package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ContractParserTest {
    private val valid = """
        {"contract":"pdf-blitzkrieg/page-content","version":1,
         "meta":{"title":"Fixture","sourceUrl":"https://example.test"},
         "pages":[{"blocks":[
           {"type":"heading","level":1,"text":"Title"},
           {"type":"paragraph","runs":[{"text":"Hello","bold":true,"size":16,"color":"#111111"}]},
           {"type":"table","rows":[["a","b"],["1","2"]],"headerRow":true}
         ]}],"resources":{}}
    """.trimIndent()

    private fun visual(runJson: String, sourceWidth: String = "390", sourceHeight: String = "800") = """
        {"contract":"pdf-blitzkrieg/page-content","version":1,
         "meta":{"title":"Visual","layout":"visual"},
         "pages":[{"blocks":[{"type":"image","ref":"img://visual-0","widthHint":499,
           "sourceWidth":$sourceWidth,"sourceHeight":$sourceHeight,"textRuns":[$runJson]}]}],
         "resources":{"img://visual-0":{"mime":"image/jpeg","data":"AA=="}}}
    """.trimIndent()

    private fun visualPages(pages: String): String = """
        {"contract":"pdf-blitzkrieg/page-content","version":1,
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
        assertEquals(1, parsed.version)
        assertEquals("Fixture", parsed.meta.title)
        assertEquals(3, parsed.pages.single().blocks.size)
    }

    @Test fun parsesVisualSnapshotPagesWithoutChangingContractVersion() {
        val visual = """
            {"contract":"pdf-blitzkrieg/page-content","version":1,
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
        assertEquals(1, parsed.version)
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

    @Test fun parsesStructuredV2WithIndependentTextImageAndDecoration() {
        val parsed = ContractParser.parse("""
            {"contract":"pdf-blitzkrieg/page-content","version":2,
             "meta":{"title":"Structured","layout":"structured"},
             "pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
               {"type":"rect","x":0,"y":0,"width":390,"height":800,"fill":"#FFFFFFFF","radius":0},
               {"type":"text","text":"独立文本","x":12,"y":20,"width":160,"height":24,"fontSize":18,"bold":true,"color":"#FF112233"},
               {"type":"image","ref":"img://icon","x":200,"y":20,"width":24,"height":24,"role":"icon","fit":"contain","radius":0}
             ]}]}],
             "resources":{"img://icon":{"mime":"image/png","data":"AA=="}}}
        """.trimIndent())
        assertEquals(2, parsed.version)
        assertEquals("structured", parsed.meta.layout)
        val layout = parsed.pages.single().blocks.single() as Block.Layout
        assertEquals(3, layout.elements.size)
        assertTrue(layout.elements[0] is LayoutElement.Rect)
        assertTrue(layout.elements[1] is LayoutElement.Text)
        assertEquals("icon", (layout.elements[2] as LayoutElement.Image).role)
    }

    @Test fun structuredLayoutIsRejectedByLegacyV1() {
        val layout = """
            {"contract":"pdf-blitzkrieg/page-content","version":1,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[]}
            ]}],"resources":{}}
        """.trimIndent()
        assertInvalid(layout)
    }

    @Test fun rejectsStructuredImageWithMissingResource() {
        val missing = """
            {"contract":"pdf-blitzkrieg/page-content","version":2,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
                {"type":"image","ref":"img://missing","x":0,"y":0,"width":20,"height":20}
              ]}
            ]}],"resources":{}}
        """.trimIndent()
        assertInvalid(missing)
    }

    @Test fun rejectsStructuredTextOutsideEverySourceSlice() {
        val outside = """
            {"contract":"pdf-blitzkrieg/page-content","version":2,"pages":[{"blocks":[
              {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[
                {"type":"text","text":"outside","x":0,"y":800,"width":20,"height":20,"fontSize":12}
              ]}
            ]}],"resources":{}}
        """.trimIndent()
        assertInvalid(outside)
    }

    @Test(expected = UnsupportedContractVersion::class)
    fun rejectsUnknownMajorVersion() {
        ContractParser.parse(valid.replace("\"version\":1", "\"version\":3"))
    }

    @Test(expected = ContractException::class)
    fun rejectsNonRectangularTables() {
        ContractParser.parse(valid.replace("[\"1\",\"2\"]", "[\"1\"]"))
    }
}
