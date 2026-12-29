// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
plugins { id("com.android.library"); kotlin("android") }
android {
    namespace = "dev.pdfblitzkrieg.bridge"
    compileSdk = 35
    defaultConfig { minSdk = 26 }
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
    api(project(":core"))
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20260719")
}
