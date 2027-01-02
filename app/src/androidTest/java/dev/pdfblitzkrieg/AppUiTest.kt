// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.matcher.RootMatchers.isDialog
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

@RunWith(AndroidJUnit4::class)
class AppUiTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private var originalToken: String = ""
    private var maxRowIdBefore = 0L

    @Before fun setUp() {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        originalToken = TokenStore(context).token()
        maxRowIdBefore = maxOwnedDownloadId()
        BridgeForegroundService.start(context, manual = true)
        eventually { assertTrue(BridgeForegroundService.running) }
    }

    @After fun tearDown() {
        context.stopService(Intent(context, BridgeForegroundService::class.java))
        eventually { assertFalse(BridgeForegroundService.running) }
        try { TokenStore(context).adopt(originalToken) } catch (_: Throwable) { }
        // Remove only Downloads rows created by this test run; keep pre-existing user files untouched.
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            val selection = "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ? AND ${MediaStore.MediaColumns._ID} > ?"
            val cursor = context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.MediaColumns._ID),
                selection, arrayOf(context.packageName, maxRowIdBefore.toString()), null,
            )
            val uris = mutableListOf<Uri>()
            cursor?.use { c -> while (c.moveToNext()) uris.add(MediaStore.Downloads.getContentUri("external").let { base -> android.content.ContentUris.withAppendedId(base, c.getLong(0)) }) }
            uris.forEach { try { context.contentResolver.delete(it, null, null) } catch (_: Throwable) { } }
        }
    }

    @Test fun coldStartKeepsBridgeOffUntilManualStartThenServesV4Health() {
        context.startService(Intent(context, BridgeForegroundService::class.java).setAction(BridgeForegroundService.ACTION_STOP))
        eventually { assertFalse(BridgeForegroundService.running); assertTrue(BridgeForegroundService.manuallyStopped) }
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            Thread.sleep(1_500)
            assertFalse("Bridge must stay off on ordinary cold start until user starts it", BridgeForegroundService.running)
            scenario.onActivity { activity ->
                val toggle = findButton(activity, "启动本地桥")
                assertNotNull(toggle)
                assertTrue(toggle!!.isShown)
                toggle.performClick()
            }
            eventually {
                assertTrue(BridgeForegroundService.running)
                assertFalse(BridgeForegroundService.manuallyStopped)
            }
            val port = BridgeForegroundService.port!!
            val connection = (URL("http://127.0.0.1:$port/v1/health").openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout = 5_000
            }
            try {
                assertEquals(200, connection.responseCode)
                val body = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                assertTrue(body.getBoolean("ok"))
                assertEquals(1, body.getJSONArray("contractVersions").length())
                assertEquals(4, body.getJSONArray("contractVersions").getInt(0))
                assertEquals(BuildConfig.VERSION_NAME, body.getString("appVersion"))
            } finally { connection.disconnect() }
        }
    }

    @Test fun coldStartAndSampleGenerationAreUsableAndCleanable() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val generate = findButton(activity, "生成测试 PDF")
                assertNotNull(generate)
                assertTrue(generate!!.isShown)
                assertTrue(generate.performClick())
            }
            eventually {
                scenario.onActivity { activity ->
                    val status = activity.findViewById<TextView>(R.id.output_status)
                    assertTrue(status.text.toString().contains("已生成"))
                    assertTrue(findButton(activity, "生成测试 PDF")!!.isEnabled)
                    val open = findButton(activity, "打开最近生成的 PDF")
                    assertNotNull(open)
                    assertTrue(open!!.isShown)
                }
            }
        }
    }

    @Test fun cleanupButtonDeletesPrivateTemporaryFilesAndReportsResult() {
        val temporary = File(context.cacheDir, "ui-cleanup-test.bin").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { activity ->
                    val cleanup = findButton(activity, "清理临时文件")
                    assertNotNull(cleanup)
                    assertTrue(cleanup!!.isShown)
                    assertTrue(cleanup.performClick())
                    assertFalse(cleanup.isEnabled)
                }
                eventually {
                    scenario.onActivity { activity ->
                        val status = activity.findViewById<TextView>(R.id.cleanup_status)
                        assertTrue(status.text.toString().contains("已删除"))
                        assertTrue(status.text.toString().contains("跳过活动输出"))
                        assertTrue(findButton(activity, "清理临时文件")!!.isEnabled)
                    }
                }
                assertFalse(temporary.exists())
            }
        } finally { temporary.delete() }
    }

    @Test fun manualBridgeStopSurvivesActivityRotation() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                assertTrue(findButton(activity, "停止本地桥")!!.performClick())
            }
            eventually { assertFalse(BridgeForegroundService.running) }
            // Recreate simulates rotation / configuration change.
            scenario.recreate()
            Thread.sleep(2_000)
            assertFalse("Manually stopped bridge must not auto-restart on rotation", BridgeForegroundService.running)
            scenario.onActivity { activity ->
                assertTrue(findButton(activity, "启动本地桥")!!.performClick())
            }
            eventually { assertTrue(BridgeForegroundService.running) }
        }
    }

    @Test fun deepLinkTokenDoesNotChangeUntilUserConfirmsDialog() {
        val candidate = if (originalToken.startsWith("AAAA")) "B".repeat(43) else "A".repeat(43)
        val deepLink = Intent(Intent.ACTION_VIEW, Uri.parse("pdfblitzkrieg://connect?token=$candidate"))
        ActivityScenario.launch(MainActivity::class.java, null).use { scenario ->
            instrumentation.targetContext.startActivity(
                deepLink.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
            Thread.sleep(1_500)
            assertEquals("Token must not change before confirmation", originalToken, TokenStore(context).token())
            onView(withText("替换并启动")).inRoot(isDialog()).perform(click())
            eventually { assertEquals(candidate, TokenStore(context).token()) }
        }
    }

    @Test fun deepLinkNegativeButtonKeepsOriginalToken() {
        val candidate = if (originalToken.startsWith("AAAA")) "C".repeat(43) else "E".repeat(43)
        val deepLink = Intent(Intent.ACTION_VIEW, Uri.parse("blitzkrieg://generate?token=$candidate"))
        ActivityScenario.launch(MainActivity::class.java, null).use {
            context.startActivity(deepLink.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            Thread.sleep(1_500)
            assertEquals(originalToken, TokenStore(context).token())
            onView(withText("保留原令牌启动")).inRoot(isDialog()).perform(click())
            Thread.sleep(800)
            assertEquals(originalToken, TokenStore(context).token())
        }
    }

    @Test fun tokenlessDeepLinkDoesNotAutoStartManuallyStoppedBridge() {
        context.startService(Intent(context, BridgeForegroundService::class.java).setAction(BridgeForegroundService.ACTION_STOP))
        eventually { assertFalse(BridgeForegroundService.running); assertTrue(BridgeForegroundService.manuallyStopped) }
        ActivityScenario.launch(MainActivity::class.java, null).use { scenario ->
            var launched: MainActivity? = null
            scenario.onActivity { launched = it }
            val activity = launched ?: throw AssertionError("Activity not launched")
            val beforeSeq = activity.handledIntentSeq
            val deepLink = Intent(Intent.ACTION_VIEW, Uri.parse("blitzkrieg://generate"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            context.startActivity(deepLink)
            // Bounded wait until this deep link has been handled (onNewIntent -> handleIntent completed),
            // rather than a fixed sleep that can read pre-delivery state and pass negative assertions vacuously.
            val deadline = System.currentTimeMillis() + 5_000
            while (activity.handledIntentSeq <= beforeSeq && System.currentTimeMillis() < deadline) {
                Thread.sleep(50)
            }
            instrumentation.waitForIdleSync()
            assertTrue("Timed out waiting for tokenless deep link to be handled by Activity", activity.handledIntentSeq > beforeSeq)
            assertFalse("Tokenless deep link must not auto-start a stopped bridge", BridgeForegroundService.running)
            assertTrue(BridgeForegroundService.manuallyStopped)
            assertEquals(originalToken, TokenStore(context).token())
        }
    }

    private fun maxOwnedDownloadId(): Long {
        if (android.os.Build.VERSION.SDK_INT < 29) return 0L
        var maxId = 0L
        context.contentResolver.query(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ?", arrayOf(context.packageName), null,
        )?.use { c -> while (c.moveToNext()) maxId = maxOf(maxId, c.getLong(0)) }
        return maxId
    }

    private fun findButton(activity: MainActivity, label: String): Button? = findButton(activity.window.decorView, label)

    private fun findButton(view: View, label: String): Button? {
        if (view is Button && view.text.toString() == label) return view
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) {
                findButton(view.getChildAt(index), label)?.let { return it }
            }
        }
        return null
    }

    private fun eventually(block: () -> Unit) {
        var last: Throwable? = null
        repeat(80) {
            try { block(); return } catch (error: Throwable) { last = error; Thread.sleep(500) }
        }
        throw last ?: AssertionError("Condition not reached")
    }
}
