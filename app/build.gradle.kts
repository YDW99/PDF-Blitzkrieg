// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
plugins { id("com.android.application"); kotlin("android") }
android {
    namespace = "dev.pdfblitzkrieg"
    compileSdk = 35
    defaultConfig {
        applicationId = "dev.pdfblitzkrieg"
        minSdk = 26
        targetSdk = 35
        versionCode = 57
        versionName = "0.4.0-rc.17"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables.useSupportLibrary = true
    }
    buildFeatures { buildConfig = true }
    packaging {
        resources {
            // BouncyCastle jdk18on jars are multi-release jars; versioned META-INF entries are not used on Android.
            excludes += setOf("META-INF/versions/**", "module-info.class")
            // Identical Bouncy Castle licence text ships once (kept in APK).
            pickFirsts += setOf("META-INF/LICENSE.md", "META-INF/NOTICE.md")
        }
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation(project(":bridge"))
    implementation("androidx.core:core:1.13.1")
    testImplementation("junit:junit:4.13.2")
    // Same Robolectric version already used by :core unit tests (test-only dependency).
    testImplementation("org.robolectric:robolectric:4.14.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
}
