package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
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
        }
    }

    @Test(expected = UnsupportedContractVersion::class)
    fun rejectsUnknownMajorVersion() {
        ContractParser.parse(valid.replace("\"version\":1", "\"version\":2"))
    }

    @Test(expected = ContractException::class)
    fun rejectsNonRectangularTables() {
        ContractParser.parse(valid.replace("[\"1\",\"2\"]", "[\"1\"]"))
    }
}
