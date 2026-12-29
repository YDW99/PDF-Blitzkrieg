// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.GenerationStats
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.file.Files
import java.util.concurrent.TimeUnit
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
            val settledJob = store.await(id, 2_000)!!
            assertTrue(settledJob.settled.await(2, TimeUnit.SECONDS))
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

    @Test fun jobIdUuidPreservedForCorrelationWhileOtherFieldsAreRedacted() {
        val dir = folder.newFolder("uuid-audit")
        val store = AuditRecordStore(dir)
        val uuid = "123e4567-e89b-12d3-a456-426614174000"
        store.record("job_submitted", mapOf(
            "jobId" to uuid,
            "url" to "https://internal.example/token?secret=1",
            "note" to "credential ${"A".repeat(40)}",
        ))
        store.record("job_settled", mapOf(
            "jobId" to uuid,
            "state" to "FAILED",
            "detail" to "failed https://internal.example/again",
        ))
        store.record("job_submitted", mapOf("jobId" to "B".repeat(40)))

        val events = store.readAll()
        assertEquals(3, events.size)
        assertEquals(uuid, events[0].getString("jobId"))
        assertEquals(uuid, events[1].getString("jobId"))
        assertTrue(events[0].getString("url").contains("[url-redacted]"))
        assertTrue(events[0].getString("note").contains("[token-or-b64-redacted]"))
        assertTrue(events[1].getString("detail").contains("[url-redacted]"))
        assertFalse(events[2].getString("jobId") == "B".repeat(40))
        val raw = File(dir, AuditRecordStore.FILE_NAME).readText()
        assertFalse(raw.contains("internal.example"))
        assertFalse(raw.contains("B".repeat(40)))

        // End-to-end JobStore correlation: job_submitted and job_settled share the raw UUID jobId.
        val endToEndDir = folder.newFolder("uuid-jobstore-audit")
        val audit = AuditRecordStore(endToEndDir)
        val jobs = JobStore(memoryOutput(), jobTimeoutMs = 5_000, auditStore = audit)
        try {
            jobs.generator = { contract, _, progress, _ ->
                progress(contract.pages.size, contract.pages.size)
                dev.pdfblitzkrieg.core.GenerationStats(contract.pages.size, 32L, 1L, "test")
            }
            val id = jobs.submit(dev.pdfblitzkrieg.core.PageContentContract(
                dev.pdfblitzkrieg.core.Meta("UUID audit", sourceUrl = "https://secret.example/page?token=t0ps3cr3t"),
                listOf(dev.pdfblitzkrieg.core.PageContent(listOf(
                    dev.pdfblitzkrieg.core.Block.Paragraph(listOf(dev.pdfblitzkrieg.core.TextRun("x"))),
                ))),
                emptyMap(),
            ))
            val job = jobs.await(id, 2_000)!!
            assertTrue(job.settled.await(2, TimeUnit.SECONDS))
            assertEquals(JobStore.State.COMPLETE, job.state)
            val all = audit.readAll()
            val submitted = all.filter { it.getString("event") == "job_submitted" && it.getString("jobId") == id }
            val settled = all.filter { it.getString("event") == "job_settled" && it.getString("jobId") == id }
            assertEquals(1, submitted.size)
            assertEquals(1, settled.size)
            assertEquals("COMPLETE", settled[0].getString("state"))
            val rawAll = File(endToEndDir, AuditRecordStore.FILE_NAME).readText()
            assertFalse(rawAll.contains("secret.example"))
            assertFalse(rawAll.contains("t0ps3cr3t"))
        } finally {
            jobs.close()
        }
    }

    @Test fun recordNeverThrowsOnSymlinkEscapeOrDirectoryConflict() {
        val uuid = "123e4567-e89b-12d3-a456-426614174000"

        // 1. audit-log.jsonl symlink pointing outside baseDir fails assertWithinDirectory.
        val dir1 = folder.newFolder("audit-link-file")
        val store1 = AuditRecordStore(dir1)
        val outsideFile = File(folder.root, "outside-audit.jsonl").apply { writeText("untouched") }
        java.nio.file.Files.createSymbolicLink(File(dir1, AuditRecordStore.FILE_NAME).toPath(), outsideFile.toPath())
        store1.record("job_submitted", mapOf("jobId" to uuid))
        assertEquals("untouched", outsideFile.readText())

        // 2. Base directory path replaced by a regular file.
        val dir2 = folder.newFolder("audit-conflict-file")
        val store2 = AuditRecordStore(dir2)
        assertTrue(dir2.delete())
        assertTrue(dir2.createNewFile())
        store2.record("job_submitted", mapOf("jobId" to uuid, "note" to "conflict"))

        // 3. Base directory replaced by a symlink to an external directory.
        val dir3 = folder.newFolder("audit-base-symlink")
        val store3 = AuditRecordStore(dir3)
        assertTrue(dir3.delete())
        val outsideDir = folder.newFolder("outside-audit-dir")
        java.nio.file.Files.createSymbolicLink(dir3.toPath(), outsideDir.toPath())
        store3.record("job_submitted", mapOf("jobId" to uuid))
        assertFalse(File(outsideDir, AuditRecordStore.FILE_NAME).exists())
    }

    @Test fun jobStoreFinishesAndReleasesStateWhenAuditPathFails() {
        val auditDir = folder.newFolder("job-broken-audit")
        val audit = AuditRecordStore(auditDir)
        val outsideDir = folder.newFolder("job-broken-audit-outside")
        assertTrue(auditDir.delete())
        java.nio.file.Files.createSymbolicLink(auditDir.toPath(), outsideDir.toPath())

        val store = JobStore(memoryOutput(), jobTimeoutMs = 5_000, auditStore = audit)
        try {
            store.generator = { contract, _, progress, _ ->
                progress(contract.pages.size, contract.pages.size)
                dev.pdfblitzkrieg.core.GenerationStats(contract.pages.size, 10L, 1L, "test")
            }
            val contract = dev.pdfblitzkrieg.core.PageContentContract(
                dev.pdfblitzkrieg.core.Meta("Audit broken"),
                listOf(dev.pdfblitzkrieg.core.PageContent(listOf(
                    dev.pdfblitzkrieg.core.Block.Paragraph(listOf(dev.pdfblitzkrieg.core.TextRun("body"))),
                ))),
                emptyMap(),
            )
            val firstId = store.submit(contract)
            val first = store.await(firstId, 2_000)!!
            assertEquals(JobStore.State.COMPLETE, first.state)
            assertTrue(first.settled.await(100, java.util.concurrent.TimeUnit.MILLISECONDS))
            assertEquals(null, first.contract.get())

            // active slot and state cleanup were not blocked by the failed submit/settle audit writes.
            val secondId = store.submit(contract)
            assertTrue(secondId != firstId)
            assertEquals(JobStore.State.COMPLETE, store.await(secondId, 2_000)!!.state)
        } finally {
            store.close()
        }
        assertFalse(File(outsideDir, AuditRecordStore.FILE_NAME).exists())
    }

    @Test fun currentFileSymlinkToSameDirectoryTargetIsRefusedAfterConstruction() {
        val dir = folder.newFolder("audit-same-dir-symlink-current")
        val keep = File(dir, "keep.dat").apply { writeText("KEEP-ORIGINAL-BYTES") }
        val keepBefore = keep.readBytes()
        val store = AuditRecordStore(dir, maxBytes = 256)
        val uuid = "123e4567-e89b-12d3-a456-426614174000"
        store.record("job_submitted", mapOf("jobId" to uuid))
        val currentPath = File(dir, AuditRecordStore.FILE_NAME).toPath()
        assertTrue(Files.exists(currentPath))
        Files.delete(currentPath)
        Files.createSymbolicLink(currentPath, keep.toPath())

        // Must not throw, must not append through the link into keep.dat, must not rotate over it.
        store.record("job_submitted", mapOf("jobId" to uuid, "note" to "must not follow link"))
        assertTrue("keep.dat must stay byte-identical", keepBefore.contentEquals(keep.readBytes()))
        assertTrue("audit-log.jsonl symlink stays in place", Files.isSymbolicLink(currentPath))
        assertTrue("readAll must not read through the symlink into keep.dat", store.readAll().isEmpty())
    }

    @Test fun rotatedFileSymlinkToSameDirectoryTargetIsRefusedDuringRotation() {
        val dir = folder.newFolder("audit-same-dir-symlink-rotated")
        val current = File(dir, AuditRecordStore.FILE_NAME).apply { writeText("z".repeat(1024)) }
        val keep = File(dir, "keep.dat").apply { writeText("KEEP-ROTATED-TARGET") }
        val keepBefore = keep.readBytes()
        val currentBefore = current.readBytes()
        val store = AuditRecordStore(dir, maxBytes = 256)
        val rotatedPath = File(dir, AuditRecordStore.ROTATED_NAME).toPath()
        Files.createSymbolicLink(rotatedPath, keep.toPath())

        store.record("job_settled", mapOf("state" to "COMPLETE"))
        assertTrue("rotation must not overwrite rotated symlink target", keepBefore.contentEquals(keep.readBytes()))
        assertTrue("current segment must not be moved onto symlink target", currentBefore.contentEquals(current.readBytes()))
        assertTrue("rotated symlink must not be followed or deleted", Files.isSymbolicLink(rotatedPath))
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
