package dev.pdfblitzkrieg

import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.action.ViewActions.scrollTo
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.isEnabled
import androidx.test.espresso.matcher.ViewMatchers.withId
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.hamcrest.Matchers.containsString
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppUiTest {
    @Test fun coldStartAndSampleGenerationAreUsable() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.executeShellCommand("pm grant dev.pdfblitzkrieg android.permission.POST_NOTIFICATIONS").close()
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { }
            onView(withText("生成测试 PDF")).perform(scrollTo(), click())
            eventually {
                onView(withId(R.id.output_status)).check(matches(withText(containsString("已生成"))))
                onView(withText("生成测试 PDF")).check(matches(isEnabled()))
                onView(withText("打开最近生成的 PDF")).perform(scrollTo()).check(matches(isDisplayed()))
            }
        }
    }

    private fun eventually(block: () -> Unit) {
        var last: Throwable? = null
        repeat(80) {
            try { block(); return } catch (error: Throwable) { last = error; Thread.sleep(500) }
        }
        throw last ?: AssertionError("Condition not reached")
    }
}
