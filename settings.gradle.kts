// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Official Maven Central mirror avoids transient rate limits on repo.maven.apache.org.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
}
rootProject.name = "pdf-blitzkrieg"
include(":core", ":bridge", ":app", ":benchmark:inspector", ":benchmark:runner")
