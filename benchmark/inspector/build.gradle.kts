// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
plugins { java; application }
java { toolchain { languageVersion.set(JavaLanguageVersion.of(17)) } }
dependencies { implementation("org.apache.pdfbox:pdfbox:2.0.31") }
application { mainClass.set("dev.pdfblitzkrieg.benchmark.PdfInspect") }
