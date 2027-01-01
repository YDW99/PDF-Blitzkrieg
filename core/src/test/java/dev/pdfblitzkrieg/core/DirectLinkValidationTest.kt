// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Direct Kotlin callers bypass the JSON parser; these tests prove the same validator
 * runs for programmatic contracts, links do not become DrawOps, and the v1/v2 fast
 * path is preserved.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DirectLinkValidationTest {

    private fun assertRejects(contract: PageContentContract, messageFragment: String) {
        try {
            validateContractLinks(contract)
            fail("Expected rejection: $messageFragment")
        } catch (e: ContractException) {
            assertTrue("Expected '$messageFragment' in '${e.message}'", e.message!!.contains(messageFragment, ignoreCase = true))
        }
    }

    private fun assertRejectsLayout(layout: Block.Layout, messageFragment: String) {
        try {
            validateLayout(layout)
            fail("Expected rejection: $messageFragment")
        } catch (e: ContractException) {
            assertTrue("Expected '$messageFragment' in '${e.message}'", e.message!!.contains(messageFragment, ignoreCase = true))
        }
    }

    private fun layout(
        links: List<LayoutLink> = emptyList(),
        destinations: List<LayoutDestination> = emptyList(),
    ) = Block.Layout(
        sourceWidth = 390f,
        sourceHeight = 800f,
        elements = listOf(
            LayoutElement.Text("x", 10f, 10f, 100f, 20f, 14f),
        ),
        links = links,
        destinations = destinations,
    )

    @Test fun directKotlinCallerRejectsDangerousUriSchemes() {
        val dangerous = listOf(
            "javascript:alert(1)" to "Unsupported",
            "data:text/html,hello" to "Unsupported",
            "file:///sdcard/a" to "Unsupported",
            "content://downloads/a" to "Unsupported",
            "intent://scan" to "Unsupported",
        )
        dangerous.forEach { (uri, expected) ->
            val contract = PageContentContract(
                meta = Meta("Direct"),
                pages = listOf(PageContent(listOf(layout(links = listOf(
                    LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.Uri(uri))
                ))))),
                resources = emptyMap(),
                version = 4,
            )
            assertRejects(contract, expected)
        }
    }

    @Test fun mailtoAndTelLinkActionsAreAcceptedWhileInjectedFormsAreRejected() {
        val valid = listOf(
            "https://www.google.com/maps/place/Bentonville,%20AR",
            "mailto:hello@example.com",
            "mailto:hello@example.com?subject=Hello%20World",
            "tel:+18005550100",
            "tel:+1-800-555-0100",
        )
        valid.forEach { uri -> validateLinkAction(LayoutAction.Uri(uri)) }
        val invalid = listOf(
            "mailto:hello@example.com?subject=a%0D%0ABcc:x@y.com",
            "mailto:not-an-email",
            "tel:1800%201234",
            "tel:+123456789012345678901234567890123456789012345",
            "mailto:test@example.com#frag",
            "https://",
        )
        invalid.forEach { uri ->
            assertThrows(ContractException::class.java) { validateLinkAction(LayoutAction.Uri(uri)) }
        }
    }

    @Test fun directKotlinCallerRejectsRelativeUris() {
        val relatives = listOf("/absolute-path", "../parent", "page.html", "#fragment-only")
        relatives.forEach { uri ->
            val contract = PageContentContract(
                meta = Meta("Direct"),
                pages = listOf(PageContent(listOf(layout(links = listOf(
                    LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.Uri(uri))
                ))))),
                resources = emptyMap(),
                version = 4,
            )
            assertRejects(contract, "Unsupported")
        }
    }

    @Test fun directKotlinCallerRejectsControlCharactersInUri() {
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(PageContent(listOf(layout(links = listOf(
                LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.Uri("https://example.test/\u0001bad"))
            ))))),
            resources = emptyMap(),
            version = 4,
        )
        assertRejects(contract, "Invalid")
    }

    @Test fun directKotlinCallerRejectsMissingDestination() {
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(PageContent(listOf(layout(links = listOf(
                LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.GoTo("missing"))
            ))))),
            resources = emptyMap(),
            version = 4,
        )
        assertRejects(contract, "Missing")
    }

    @Test fun directKotlinCallerRejectsDuplicateDestinationIds() {
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(
                PageContent(listOf(layout(destinations = listOf(LayoutDestination("same", 10f))))),
                PageContent(listOf(layout(destinations = listOf(LayoutDestination("same", 20f))))),
            ),
            resources = emptyMap(),
            version = 4,
        )
        assertRejects(contract, "Duplicate")
    }

    @Test fun directKotlinCallerEnforcesLinkBudgets() {
        val fragment = SourceRect(1f, 1f, 20f, 10f)
        val link = LayoutLink(listOf(fragment), LayoutAction.Uri("https://example.test"))

        // Per-page link limit
        val tooManyLinks = layout(links = List(Limits.MAX_LAYOUT_LINKS_PER_PAGE + 1) { link })
        assertRejectsLayout(tooManyLinks, "Too many")

        // Per-link fragment limit
        val tooManyFragments = layout(links = listOf(
            LayoutLink(List(Limits.MAX_LINK_FRAGMENTS_PER_LINK + 1) { fragment }, LayoutAction.Uri("https://example.test"))
        ))
        assertRejectsLayout(tooManyFragments, "Invalid")

        // Total link limit across pages
        val pageLink = List(Limits.MAX_LAYOUT_LINKS_PER_PAGE) { link }
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = List((Limits.MAX_LAYOUT_LINKS / Limits.MAX_LAYOUT_LINKS_PER_PAGE) + 2) {
                PageContent(listOf(layout(links = pageLink)))
            },
            resources = emptyMap(),
            version = 4,
        )
        assertRejects(contract, "Too many")
    }

    @Test fun directKotlinCallerEnforcesDestinationBudgets() {
        val dest = LayoutDestination("id", 10f)

        // Per-page destination limit
        val tooManyDests = layout(destinations = List(Limits.MAX_LAYOUT_DESTINATIONS_PER_PAGE + 1) { dest })
        assertRejectsLayout(tooManyDests, "Too many")

        // Total destination limit across pages with globally unique IDs
        val pagesPerBlock = Limits.MAX_LAYOUT_DESTINATIONS / Limits.MAX_LAYOUT_DESTINATIONS_PER_PAGE
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = List(pagesPerBlock + 2) { pageIndex ->
                val pageDest = List(Limits.MAX_LAYOUT_DESTINATIONS_PER_PAGE) { index ->
                    LayoutDestination("dest-${pageIndex}-$index", 10f)
                }
                PageContent(listOf(layout(destinations = pageDest)))
            },
            resources = emptyMap(),
            version = 4,
        )
        assertRejects(contract, "Too many")
    }

    @Test fun directKotlinCallerEnforcesUriAndDescriptionLength() {
        val longUri = "https://example.test/" + "a".repeat(Limits.MAX_LINK_URI_CHARS)
        val longDesc = "d".repeat(Limits.MAX_LINK_DESCRIPTION_CHARS + 1)

        assertRejectsLayout(
            layout(links = listOf(LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.Uri(longUri)))),
            "Invalid"
        )
        assertRejectsLayout(
            layout(links = listOf(LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.Uri("https://example.test"), longDesc))),
            "Invalid"
        )
    }

    @Test fun legacyVersionsRejectedBeforeLinkValidation() {
        listOf(1, 2, 3).forEach { version ->
            val contract = PageContentContract(
                meta = Meta("Direct"),
                pages = listOf(PageContent(listOf(layout(links = listOf(
                    LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.Uri("https://example.test"))
                ))))),
                resources = emptyMap(),
                version = version,
            )
            try {
                validateContractLinks(contract)
                fail("Legacy version $version must be rejected")
            } catch (error: UnsupportedContractVersion) {
                assertEquals(version, error.requested)
                assertTrue(error.message!!.contains("upgrade", ignoreCase = true))
            }
        }
    }

    @Test fun v4LayoutWithoutLinksPassesValidation() {
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(PageContent(listOf(
                Block.Layout(390f, 800f, listOf(LayoutElement.Text("text", 10f, 10f, 100f, 20f, 14f)))
            ))),
            resources = emptyMap(),
            version = 4,
        )
        // Should not throw
        validateContractLinks(contract)
        validateContract(contract)
    }

    @Test fun v1LayoutIsRejectedWithUpgradePrompt() {
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(PageContent(listOf(
                Block.Layout(390f, 800f, listOf(LayoutElement.Text("text", 10f, 10f, 100f, 20f, 14f)))
            ))),
            resources = emptyMap(),
            version = 1,
        )
        try {
            validateContract(contract)
            fail("v1 must be rejected")
        } catch (error: UnsupportedContractVersion) {
            assertTrue(error.message!!.contains("upgrade", ignoreCase = true))
        }
    }

    @Test fun v4WithEmptyLinksAndDestinationsPasses() {
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(PageContent(listOf(layout()))),
            resources = emptyMap(),
            version = 4,
        )
        validateContractLinks(contract)
    }

    @Test fun preparedPageWithLinksHasNoDrawOpsForLinks() {
        val linkLayout = Block.Layout(
            sourceWidth = 390f,
            sourceHeight = 800f,
            elements = listOf(
                LayoutElement.Text("Click me", 10f, 10f, 100f, 20f, 14f),
            ),
            links = listOf(
                LayoutLink(
                    fragments = listOf(SourceRect(10f, 10f, 100f, 20f)),
                    action = LayoutAction.Uri("https://example.test"),
                ),
            ),
        )
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(linkLayout)), emptyMap()
        )
        val page = chunk.pages.single()
        try {
            assertEquals(1, page.ops.size)
            assertTrue(page.ops[0] is StructuredTextOp)
            assertTrue("Links must not create DrawOp instances", page.ops.none { it is StructuredRectOp })
            assertEquals(1, page.links.size)
            assertEquals(1, page.links[0].fragments.size)
        } finally {
            chunk.close()
        }
    }

    @Test fun multiLineLinkProducesPerLineRectangles() {
        val linkLayout = Block.Layout(
            sourceWidth = 390f,
            sourceHeight = 800f,
            elements = listOf(
                LayoutElement.Text("Line one", 10f, 10f, 100f, 20f, 14f),
                LayoutElement.Text("Line two", 10f, 35f, 100f, 20f, 14f),
            ),
            links = listOf(
                LayoutLink(
                    fragments = listOf(
                        SourceRect(10f, 10f, 100f, 20f),
                        SourceRect(10f, 35f, 100f, 20f),
                    ),
                    action = LayoutAction.Uri("https://example.test"),
                ),
            ),
        )
        val chunk = PagePreparer(CancellationToken(), null).prepare(
            0, PageContent(listOf(linkLayout)), emptyMap()
        )
        val page = chunk.pages.single()
        try {
            assertEquals(2, page.links[0].fragments.size)
            val first = page.links[0].fragments[0]
            val second = page.links[0].fragments[1]
            assertTrue("Fragments must be separate", first.top < second.top)
            assertTrue("Each fragment must have positive area", first.width() > 0 && first.height() > 0)
            assertTrue("Each fragment must have positive area", second.width() > 0 && second.height() > 0)
        } finally {
            chunk.close()
        }
    }

    @Test fun crossPageDestinationMappingIsValidated() {
        val linkLayout = layout(links = listOf(
            LayoutLink(listOf(SourceRect(1f, 1f, 20f, 10f)), LayoutAction.GoTo("dest-1"))
        ))
        val destLayout = layout(destinations = listOf(LayoutDestination("dest-1", 100f)))
        val contract = PageContentContract(
            meta = Meta("Direct"),
            pages = listOf(
                PageContent(listOf(linkLayout)),
                PageContent(listOf(destLayout)),
            ),
            resources = emptyMap(),
            version = 4,
        )
        // Should not throw - destination exists on page 2
        validateContractLinks(contract)
    }
}
