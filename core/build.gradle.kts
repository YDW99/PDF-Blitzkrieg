// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import java.io.FileInputStream
import java.security.DigestInputStream
import java.security.MessageDigest

plugins { id("com.android.library"); kotlin("android") }

val verifyVisualTextFont by tasks.registering {
    doLast {
        val metadataFile = file("tools/visual_text_font_source.json")
        require(metadataFile.isFile) { "Missing font provenance metadata: $metadataFile" }
        val metadata = metadataFile.readText(Charsets.UTF_8)
        val expectedSha = Regex("\"outputSha256\"\\s*:\\s*\"([0-9a-f]{64})\"")
            .find(metadata)?.groupValues?.get(1)
            ?: throw IllegalStateException("Missing outputSha256 in $metadataFile")
        val expectedBytes = Regex("\"outputBytes\"\\s*:\\s*(\\d+)")
            .find(metadata)?.groupValues?.get(1)?.toLong()
            ?: throw IllegalStateException("Missing outputBytes in $metadataFile")
        val font = file("src/main/assets/blitzkrieg_text.otf")
        require(font.isFile) {
            "Missing generated visual-text font. Run core/tools/build_visual_text_font.py first."
        }
        require(font.length() == expectedBytes) {
            "Unexpected visual-text font byte size: ${font.length()} != $expectedBytes"
        }
        val digest = MessageDigest.getInstance("SHA-256")
        DigestInputStream(FileInputStream(font).buffered(), digest).use { input ->
            val buffer = ByteArray(8 * 1024)
            while (input.read(buffer) != -1) { /* digest update */ }
        }
        val actual = digest.digest().joinToString("") { byte -> "%02x".format(byte) }
        require(actual == expectedSha) {
            "Unexpected visual-text font SHA-256: $actual"
        }
    }
}
tasks.named("preBuild") { dependsOn(verifyVisualTextFont) }

configurations.configureEach {
    // Legacy jdk15to18 BC modules are superseded by bc*-jdk18on:1.85 across all configs (incl. androidTest).
    exclude(group = "org.bouncycastle", module = "bcprov-jdk15to18")
    exclude(group = "org.bouncycastle", module = "bcpkix-jdk15to18")
    exclude(group = "org.bouncycastle", module = "bcutil-jdk15to18")
}

android {
    namespace = "dev.pdfblitzkrieg.core"
    compileSdk = 35
    defaultConfig { minSdk = 26; testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner" }
    testOptions { unitTests.isIncludeAndroidResources = true }
    packaging {
        resources {
            excludes += setOf("META-INF/versions/**", "module-info.class")
            pickFirsts += setOf("META-INF/LICENSE.md", "META-INF/NOTICE.md")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    // Supply-chain remediation (STR SD-10 / A06): pdfbox-android 2.0.27.0 pulls BouncyCastle 1.72
    // (13 runtime OSV CVEs) with legacy jdk15to18 packaging that duplicates a class in 1.85 bcprov.
    // Exclude jdk15to18 modules from pdfbox-android and use clean, disjoint jdk18on:1.85 modules
    // (Java 8 bytecode, supported on Android minSdk 26 via AGP D8; OSV clean for all three in 1.85).
    implementation("com.tom-roush:pdfbox-android:2.0.27.0")
    implementation("org.bouncycastle:bcprov-jdk18on:1.85")
    implementation("org.bouncycastle:bcpkix-jdk18on:1.85")
    implementation("org.bouncycastle:bcutil-jdk18on:1.85")
testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20260719")
    testImplementation("com.google.guava:guava:33.7.2-jre")
    testImplementation("org.apache.pdfbox:pdfbox:2.0.31")
    testImplementation("org.robolectric:robolectric:4.14.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
}
