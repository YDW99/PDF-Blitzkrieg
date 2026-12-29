// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.GenerationStats
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AuditRecordStoreTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun auditRecordsAreJsonlBoundedAndRedactUrlsAndTokens() {
        val dir = folder.newFolder("audit")
        val redactDir = folder.newFolder("redact-only")
        val redactStore = AuditRecordStore(redactDir, maxBytes = 65_536)
        val secretUrl = "https://internal.example/private?token=TOPSECRET999"
        redactStore.record("job_submitted", mapOf(
            "sourceUrlSha256" to "a".repeat(64),
            "note" to "failed url=$secretUrl Authorization=abcdefghijklmnop1234567890ABCDEFGH",
            "lossEntries" to 3,
        ))
        val redactRaw = File(redactDir, AuditRecordStore.FILE_NAME).readText()
        assertFalse(redactRaw.contains("internal.example"))
        assertFalse(redactRaw.contains("TOPSECRET999"))
        assertFalse(redactRaw.contains("abcdefghijklmnop1234567890ABCDEFGH"))
        assertTrue(redactRaw.contains("[url-redacted]"))
        assertEquals("a".repeat(64), redactStore.readAll().first { it.has("sourceUrlSha256") }.getString("sourceUrlSha256"))

        val store = AuditRecordStore(dir, maxBytes = 2_048)
        for (i in 0 until 40) {
            store.record("job_settled", mapOf("state" to "COMPLETE", "totalPages" to i, "padding" to "x".repeat(60)))
        }
        val current = File(dir, AuditRecordStore.FILE_NAME)
        val rotated = File(dir, AuditRecordStore.ROTATED_NAME)
        assertTrue(current.isFile && current.length() > 0)
        assertTrue("Expected rotation to .1 segment", rotated.isFile)
        assertTrue("Disk usage must stay bounded: ${current.length() + rotated.length()}", current.length() + rotated.length() <= 2 * 2_048L + 1_024L)
        assertTrue(store.readAll().size >= 5)
    }

    @Test fun jobStoreWritesSanitizedSubmitAndSettledAuditEvents() {
        val auditDir = folder.newFolder("job-audit")
        val audit = AuditRecordStore(auditDir)
        val store = JobStore(memoryOutput(), jobTimeoutMs = 5_000, auditStore = audit)
        try {
            val privateUrl = "https://payroll-internal.example.com/sheet?id=42&token=abcsecret"
            store.generator = { _, _, _, _ -> throw IOException("disk path /data/user/0/secret.db failed for $privateUrl") }
            val contract = dev.pdfblitzkrieg.core.PageContentContract(
                dev.pdfblitzkrieg.core.Meta("T", sourceUrl = privateUrl),
                listOf(dev.pdfblitzkrieg.core.PageContent(listOf(dev.pdfblitzkrieg.core.Block.Paragraph(listOf(dev.pdfblitzkrieg.core.TextRun("x")))))),
                emptyMap(),
            )
            val id = store.submit(contract)
            store.await(id, 2_000)
            val events = audit.readAll()
            val submitted = events.filter { it.getString("event") == "job_submitted" }
            val settled = events.filter { it.getString("event") == "job_settled" }
            assertEquals(1, submitted.size)
            assertEquals(1, settled.size)
            val expectedHash = MessageDigest.getInstance("SHA-256").digest(privateUrl.toByteArray())
                .joinToString("") { "%02x".format(it.toInt() and 0xff) }
            assertEquals(expectedHash, submitted[0].getString("sourceUrlSha256"))
            assertEquals("FAILED", settled[0].getString("state"))
            val raw = File(auditDir, AuditRecordStore.FILE_NAME).readText()
            assertFalse(raw.contains("payroll-internal.example.com"))
            assertFalse(raw.contains("abcsecret"))
            assertFalse(raw.contains("/data/user/0"))
            assertFalse(raw.contains("secret.db"))
        } finally {
            store.close()
        }
    }

    private fun memoryOutput() = object : OutputProvider {
        override fun create(title: String) = object : OutputTransaction {
            private val bytes = ByteArrayOutputStream()
            override val outputStream: OutputStream = bytes
            override fun commit(stats: GenerationStats) = OutputResult("memory://audit-test", stats.sizeBytes, stats.durationMs, stats.pages)
            override fun abort() = Unit
        }
    }
}
