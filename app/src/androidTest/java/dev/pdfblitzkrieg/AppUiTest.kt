package dev.pdfblitzkrieg

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.HttpURLConnection
import java.net.URL

@RunWith(AndroidJUnit4::class)
class AppUiTest {
    @Test fun ordinaryColdStartServesRealBridgeHealth() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        instrumentation.uiAutomation.executeShellCommand("pm grant dev.pdfblitzkrieg android.permission.POST_NOTIFICATIONS").close()
        context.stopService(Intent(context, BridgeForegroundService::class.java))
        eventually { assertFalse(BridgeForegroundService.running) }
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                eventually {
                    assertTrue(BridgeForegroundService.running)
                    scenario.onActivity { activity ->
                        val toggle = findButton(activity, "停止本地桥")
                        assertNotNull(toggle)
                        assertTrue(toggle!!.isShown)
                    }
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
                    assertEquals(1, body.getJSONArray("contractVersions").getInt(0))
                    assertEquals("0.1.3", body.getString("appVersion"))
                } finally { connection.disconnect() }
            }
        } finally {
            context.stopService(Intent(context, BridgeForegroundService::class.java))
        }
    }

    @Test fun coldStartAndSampleGenerationAreUsable() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.executeShellCommand("pm grant dev.pdfblitzkrieg android.permission.POST_NOTIFICATIONS").close()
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
