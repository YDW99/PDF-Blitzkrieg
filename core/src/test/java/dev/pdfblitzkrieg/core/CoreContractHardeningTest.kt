// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import java.util.Base64 as JavaBase64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Pure JVM tests for JSON type strictness, shared semantic budgets and base64 prechecks. */
class CoreContractHardeningTest {
    private fun doc(version: String = "4", blocks: String = """{"type":"heading","level":1,"text":"Hi"}""", resources: String = ""): String {
        val pageObject = org.json.JSONObject().put("blocks", org.json.JSONArray("[$blocks]"))
        val pagesArray = org.json.JSONArray().put(pageObject)
        val root = org.json.JSONObject()
            .put("contract", "pdf-blitzkrieg/page-content")
            .put("version", org.json.JSONTokener(version).nextValue())
            .put("pages", pagesArray)
            .put("resources", org.json.JSONObject("{$resources}"))
        return root.toString()
    }

    private fun expectContractError(json: String): ContractException {
        try {
            ContractParser.parse(json)
            throw AssertionError("Expected ContractException for: ${json.take(200)}")
        } catch (error: ContractException) {
            return error
        }
    }

    private fun expectUnsupportedOrError(block: () -> Unit): Throwable {
        try {
            block()
            throw AssertionError("Expected validation error")
        } catch (error: Throwable) {
            return error
        }
    }

    @Test fun sharedSupportedVersionsConstantMatchesFrozenContract() {
        assertEquals(setOf(4), ContractParser.SUPPORTED_VERSIONS)
    }

    @Test fun strictVersionRejectsStringsFloatsBooleansAndMissingAs400Not415() {
        listOf("\"4\"", "\"2\"", "4.5", "2.9", "true", "false", "null", "\"abc\"").forEach { raw ->
            val error = expectContractError(doc(version = raw))
            assertFalse("Expected 400-style ContractException, got ${error.javaClass}", error is UnsupportedContractVersion)
        }
        val missing = expectContractError(
            """{"contract":"pdf-blitzkrieg/page-content","pages":[{"blocks":[]}]}""",
        )
        assertFalse(missing is UnsupportedContractVersion)

        listOf(1, 2, 3, 99).forEach { version ->
            val error = try {
                ContractParser.parse(doc(version = version.toString()))
                throw AssertionError("Version $version must be UnsupportedContractVersion")
            } catch (unsupported: UnsupportedContractVersion) { unsupported }
            assertEquals(version, error.requested)
            assertTrue(error.message!!.contains("upgrade", ignoreCase = true))
        }
        assertEquals(setOf(4), ContractParser.SUPPORTED_VERSIONS)
    }

    @Test fun strictLevelAndWidthHintRejectStringsAndFractionalValues() {
        expectContractError(doc(blocks = """{"type":"heading","level":"2","text":"Hi"}"""))
        expectContractError(doc(blocks = """{"type":"heading","level":2.5,"text":"Hi"}"""))
        val resource = """"img://p":{"mime":"image/png","data":"AA=="}"""
        expectContractError(doc("4", """{"type":"image","ref":"img://p","widthHint":"800"}""", resource))
        expectContractError(doc("4", """{"type":"image","ref":"img://p","widthHint":16.9}""", resource))
        assertEquals(2, ContractParser.parse(doc(blocks = """{"type":"heading","level":2,"text":"Hi"}"""))
            .pages.single().blocks.filterIsInstance<Block.Heading>().single().level)
    }

    @Test fun jsonTypeErrorsBecomeContractExceptionInsteadOfLeakingJsonException() {
        val payloads = listOf(
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[[]],"resources":{}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[123]}],"resources":{}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[]}],"resources":{"img://a":"not-object"}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[{"type":"table","rows":[["数量",12]]}]}],"resources":{}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":{"0":{}}}]}],"resources":{}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":"https://example.test"}]}],"resources":{}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"destinations":{}}]}],"resources":{}}""",
            """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":"bad"}]}],"resources":{}}""",
        )
        payloads.forEach { json ->
            val error = expectContractError(json)
            assertTrue(error is ContractException)
            assertFalse(error is org.json.JSONException)
        }
    }

    @Test fun base64PrecheckAcceptsCrlfWithinLimitAndRejectsOneByteOverBeforeDecode() {
        val exactAllowed = 5 * 1024 * 1024
        val rawUnder = ByteArray(5_220_000)
        val encodedUnder = JavaBase64.getEncoder().encodeToString(rawUnder)
        val wrapped = StringBuilder()
        encodedUnder.chunked(76).forEach { wrapped.append(it).append("\r\n") }
        assertEquals(5_220_000L, precheckBase64ImageSize(wrapped.toString(), "img://ok"))
        assertEquals(exactAllowed.toLong(), precheckBase64ImageSize(
            JavaBase64.getEncoder().encodeToString(ByteArray(exactAllowed)), "img://exact",
        ))

        val overByOne = JavaBase64.getEncoder().encodeToString(ByteArray(exactAllowed + 1))
        val overError = try {
            precheckBase64ImageSize(overByOne, "img://over")
            fail("One byte over 5 MiB must be rejected pre-decode")
        } catch (error: ImageLimitException) { error }
        assertTrue(overError is ContractException)

        // Malformed padding or embedded non-alphabet characters are rejected, whitespace accepted.
        expectContractError(doc("4", """{"type":"image","ref":"img://b","widthHint":100}""",
            """"img://b":{"mime":"image/png","data":"A===AA=="}"""))
        assertEquals(1L, precheckBase64ImageSize("AA==\r\n", "img://tiny"))
    }

    @Test fun tableCellLengthIsNeverSilentlyTruncated() {
        val okCell = "x".repeat(100_000)
        val parsed = ContractParser.parse(doc(blocks = """{"type":"table","rows":[["$okCell"]],"headerRow":false}"""))
        assertEquals(100_000, (parsed.pages.single().blocks.single() as Block.Table).rows[0][0].length)
        expectContractError(doc(blocks = """{"type":"table","rows":[["${"x".repeat(100_001)}"]],"headerRow":false}"""))
    }

    @Test fun directValidateContractEnforcesVersionBudgetsGeometryTablesAndResources() {
        val validLayout = Block.Layout(390f, 800f, listOf(LayoutElement.Text("ok", 1f, 1f, 50f, 20f, 12f)))
        fun direct(
            version: Int = 4,
            pages: List<PageContent> = listOf(PageContent(listOf(Block.Paragraph(listOf(TextRun("ok")))))),
            resources: Map<String, ImageResource> = emptyMap(),
        ) = PageContentContract(Meta("Direct"), pages, resources, version)

        validateContract(direct())
        assertTrue(expectUnsupportedOrError { validateContract(direct(version = 99)) } is UnsupportedContractVersion)
        assertTrue(expectUnsupportedOrError { validateContract(direct(version = 1)) } is UnsupportedContractVersion)
        assertTrue(expectUnsupportedOrError { validateContract(direct(version = 2)) } is UnsupportedContractVersion)
        assertTrue(expectUnsupportedOrError { validateContract(direct(version = 3)) } is UnsupportedContractVersion)
        validateContract(direct(version = 4, pages = listOf(PageContent(listOf(validLayout)))))
        assertTrue(expectUnsupportedOrError { validateContract(direct(pages = emptyList())) } is ContractException)
        assertTrue(expectUnsupportedOrError {
            validateContract(direct(pages = List(501) { PageContent(emptyList()) }))
        } is ContractException)
        assertTrue(expectUnsupportedOrError {
            validateContract(direct(pages = listOf(PageContent(List(2_001) { Block.Heading(1, "x") }))))
        } is ContractException)

        listOf(
            Block.Table(emptyList(), false),
            Block.Table(listOf(emptyList()), false),
            Block.Table(listOf(listOf("a"), listOf("a", "b")), false),
            Block.Table(listOf(listOf("a".repeat(100_001))), false),
            Block.Paragraph(listOf(TextRun("x", size = -10f))),
            Block.Paragraph(listOf(TextRun("x", size = Float.NaN))),
            Block.Paragraph(listOf(TextRun("x", color = "red"))),
        ).forEach { badBlock ->
            assertTrue(expectUnsupportedOrError {
                validateContract(direct(pages = listOf(PageContent(listOf(badBlock)))))
            } is ContractException)
        }

        val resource = mapOf("img://ok" to ImageResource("image/png", "AA=="))
        assertTrue(expectUnsupportedOrError {
            validateContract(direct(resources = resource, pages = listOf(PageContent(listOf(Block.Image("img://absent", 800))))))
        } is ContractException)
        assertTrue(expectUnsupportedOrError {
            validateContract(direct(resources = resource, pages = listOf(PageContent(listOf(Block.Image("img://ok", -100))))))
        } is ContractException)
        val missingResource = expectUnsupportedOrError {
            validateContract(direct(version = 4, resources = resource, pages = listOf(PageContent(listOf(
                validLayout.copy(elements = listOf(LayoutElement.Image("img://absent", 1f, 1f, 20f, 20f))),
            )))))
        }
        assertTrue(missingResource is ContractException && missingResource !is UnsupportedContractVersion)
    }

    @Test fun uriUserInfoAndLinkDescriptionControlCharactersAreRejected() {
        fun contractWithLink(action: LayoutAction, description: String = "") = PageContentContract(
            Meta("Links"),
            listOf(PageContent(listOf(Block.Layout(
                390f, 800f, emptyList(),
                links = listOf(LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), action, description)),
            )))),
            emptyMap(),
            version = 4,
        )
        assertTrue(expectUnsupportedOrError {
            validateContract(contractWithLink(LayoutAction.Uri("https://user:pass@example.com/")))
        } is ContractException)
        assertTrue(expectUnsupportedOrError {
            validateContract(contractWithLink(LayoutAction.Uri("https://example.com/"), "bell\u0007here"))
        } is ContractException)
        assertTrue(expectUnsupportedOrError {
            validateContract(contractWithLink(LayoutAction.Uri("https://example.com/"), "del\u007F"))
        } is ContractException)
        // IPv6, normal Chinese description and allowed tab/LF whitespace remain valid.
        validateContract(contractWithLink(LayoutAction.Uri("https://[::1]:8443/a"), "说明\t\nok"))
        // JSON parser and direct validator agree.
        val goodJson = """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":[{"blocks":[
            {"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":[
              {"fragments":[{"x":1,"y":1,"width":20,"height":10}],"action":{"type":"uri","uri":"https://example.com/a"}}
            ]}
        ]}],"resources":{}}"""
        val parsed = ContractParser.parse(goodJson)
        validateContract(parsed)
        val badJson = goodJson.replace("https://example.com/a", "https://u:p@example.com/a")
        expectContractError(badJson)
    }

    @Test fun budgetAccumulatorRejectsOversizedGlobalLinksAndFragmentsEarly() {
        // Each layout is within per-page limit (1000), but total across layouts exceeds MAX_LAYOUT_LINKS (10,000).
        val linkJson = """{"fragments":[{"x":1,"y":1,"width":20,"height":10}],"action":{"type":"uri","uri":"https://example.test"}}"""
        val perLayoutLinks = (0 until Limits.MAX_LAYOUT_LINKS_PER_PAGE).joinToString(",", prefix = "[", postfix = "]") { linkJson }
        val layoutCount = Limits.MAX_LAYOUT_LINKS / Limits.MAX_LAYOUT_LINKS_PER_PAGE + 1
        val pages = (0 until layoutCount).joinToString(",", prefix = "[", postfix = "]") {
            """{"blocks":[{"type":"layout","sourceWidth":390,"sourceHeight":800,"elements":[],"links":$perLayoutLinks}]}"""
        }
        val json = """{"contract":"pdf-blitzkrieg/page-content","version":4,"pages":$pages,"resources":{}}"""
        val error = expectContractError(json)
        assertTrue(error.message!!.contains("links", ignoreCase = true))
    }

    @Test fun generationOptionsValidateBeforeDividingAndClampInLongDomain() {
        val zeroEstimate = expectUnsupportedOrError { GenerationOptions(estimatedChunkBytes = 0L) }
        assertTrue(zeroEstimate is IllegalArgumentException && zeroEstimate !is ArithmeticException)
        val huge = GenerationOptions(memoryBudgetBytes = Long.MAX_VALUE, estimatedChunkBytes = 1L)
        assertEquals(16, huge.queueCapacity)
        val overflowBoundary = GenerationOptions(memoryBudgetBytes = (1L shl 32) + 8L, estimatedChunkBytes = 1L)
        assertEquals(16, overflowBoundary.queueCapacity)
        assertEquals(8, GenerationOptions(preparerThreads = 4).queueCapacity)
        assertEquals(12, GenerationOptions(preparerThreads = 4).maxInFlight)
        assertTrue(expectUnsupportedOrError { GenerationOptions(preparerThreads = 0) } is IllegalArgumentException)
    }

    @Test fun slidingWindowAdmissionCountsQueuedChunksAndTerminatesUnderSlowWriter() {
        val queue = BoundedPageQueue<Int>(capacity = 2)
        val pool = java.util.concurrent.Executors.newFixedThreadPool(4)
        val total = 120
        val unconsumed = java.util.concurrent.atomic.AtomicInteger(0)
        val peak = java.util.concurrent.atomic.AtomicInteger(0)
        val maxInFlight = 2 + 2 // T + Q
        try {
            val writer = pool.submit(java.util.concurrent.Callable {
                val received = mutableListOf<Int>()
                while (true) {
                    val item = queue.take() ?: break
                    Thread.sleep(1)
                    received += item
                    unconsumed.decrementAndGet()
                }
                received
            })
            val producer = pool.submit {
                val pending = java.util.ArrayDeque<java.util.concurrent.Future<Int>>()
                var next = 0
                fun submitOne() {
                    val value = next++
                    unconsumed.incrementAndGet()
                    peak.updateAndGet { old -> maxOf(old, unconsumed.get()) }
                    pending.addLast(pool.submit<Int> { value })
                }
                while (next < total && hasSlidingWindowCapacity(pending.size, queue.size, maxInFlight)) submitOne()
                while (pending.isNotEmpty()) {
                    val chunk = pending.removeFirst().get(5, java.util.concurrent.TimeUnit.SECONDS)
                    queue.put(chunk)
                    while (next < total && hasSlidingWindowCapacity(pending.size, queue.size, maxInFlight)) submitOne()
                }
                queue.finish()
            }
            producer.get(15, java.util.concurrent.TimeUnit.SECONDS)
            val received = writer.get(15, java.util.concurrent.TimeUnit.SECONDS)
            assertEquals((0 until total).toList(), received)
            // In-flight chunks counted at task start: bounded by maxInFlight + at most one handoff/writer slack.
            assertTrue("Peak unconsumed=${peak.get()}", peak.get() <= maxInFlight + 2)
        } finally {
            pool.shutdownNow()
            assertTrue(pool.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS))
        }
    }
}
