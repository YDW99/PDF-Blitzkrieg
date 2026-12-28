// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
plugins { id("com.android.test"); kotlin("android") }

android {
    namespace = "dev.pdfblitzkrieg.benchmark.runner"
    compileSdk = 35
    defaultConfig {
        minSdk = 26
        targetSdk = 35
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    targetProjectPath = ":app"
    sourceSets.getByName("main").java.srcDir("${rootDir}/benchmark/android")
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation(project(":bridge"))
    implementation(project(":core"))
    implementation("junit:junit:4.13.2")
    implementation("androidx.test.ext:junit:1.2.1")
    implementation("androidx.test:runner:1.6.2")
}
