import java.security.MessageDigest

plugins { id("com.android.library"); kotlin("android") }

val verifyVisualTextFont by tasks.registering {
    doLast {
        val font = file("src/main/assets/blitzkrieg_text.otf")
        require(font.isFile) {
            "Missing generated visual-text font. Run core/tools/build_visual_text_font.py first."
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(font.readBytes())
        val actual = digest.joinToString("") { byte -> "%02x".format(byte) }
        require(actual == "226f23081eba18a9ed9ba1b2833216234dda0ee5e82fd4c821817b45cdc4805b") {
            "Unexpected visual-text font SHA-256: $actual"
        }
    }
}
tasks.named("preBuild") { dependsOn(verifyVisualTextFont) }

android {
    namespace = "dev.pdfblitzkrieg.core"
    compileSdk = 35
    defaultConfig { minSdk = 26; testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner" }
    testOptions { unitTests.isIncludeAndroidResources = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("com.tom-roush:pdfbox-android:2.0.27.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.apache.pdfbox:pdfbox:2.0.31")
    testImplementation("org.robolectric:robolectric:4.14.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
}
