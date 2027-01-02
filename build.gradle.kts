// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99

plugins {
    id("com.android.application") version "8.7.3" apply false
    id("com.android.library") version "8.7.3" apply false
    kotlin("android") version "1.9.25" apply false
    id("com.github.jk1.dependency-license-report") version "2.9"
}

// 依赖许可证 allowlist 门禁：策略唯一真源是 .license-policy.yaml 的 permit 列表。
// `gradle licensesCheck` 扫描所有模块的运行时依赖，任何不命中 permit 的许可证都会令构建失败。
val licensePolicyFile = layout.projectDirectory.file(".license-policy.yaml")
val generatedAllowedLicenses = layout.buildDirectory.file("license-policy/allowed-licenses.json")

fun readPermitPatterns(): List<String> {
    val file = licensePolicyFile.asFile
    if (!file.isFile) return emptyList()
    val patterns = mutableListOf<String>()
    var inPermit = false
    file.readLines().forEach { raw ->
        val line = raw.substringBefore("#").trimEnd()
        if (line.isBlank()) return@forEach
        if (!line.startsWith(" ") && !line.trimStart().startsWith("-")) {
            inPermit = line.trim() == "permit:"
            return@forEach
        }
        if (inPermit && line.trimStart().startsWith("-")) {
            val value = line.substringAfter("-").trim().trim('"', '\'')
            if (value.isNotEmpty()) patterns += value
        }
    }
    return patterns
}

val generateAllowedLicenses by tasks.registering {
    inputs.file(licensePolicyFile)
    outputs.file(generatedAllowedLicenses)
    doLast {
        val patterns = readPermitPatterns()
        require(patterns.isNotEmpty()) { "No permit entries found in $licensePolicyFile" }
        val rules = patterns.joinToString(",\n") { pattern ->
            val escaped = pattern.replace("\\", "\\\\").replace("\"", "\\\"")
            "    { \"moduleLicense\": \".*$escaped.*\" }"
        }
        val out = generatedAllowedLicenses.get().asFile
        out.parentFile.mkdirs()
        out.writeText("{\n  \"allowedLicenses\": [\n$rules\n  ]\n}\n")
    }
}

licenseReport {
    outputDir = layout.buildDirectory.dir("reports/dependency-license").get().asFile.absolutePath
    configurations = arrayOf("runtimeClasspath", "releaseRuntimeClasspath")
    renderers = arrayOf(com.github.jk1.license.render.JsonReportRenderer() as com.github.jk1.license.render.ReportRenderer)
    allowedLicensesFile = generatedAllowedLicenses.get().asFile
}

tasks.named("checkLicense") { dependsOn(generateAllowedLicenses) }
tasks.register("licensesCheck") {
    group = "verification"
    description = "Checks that every resolved dependency license is permitted by .license-policy.yaml"
    dependsOn("checkLicense")
}
allprojects {
    dependencyLocking {
        lockAllConfigurations()
    }
}
