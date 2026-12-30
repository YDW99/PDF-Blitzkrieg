# benchmark-v2 汇总（v0.4.0-rc.1）

- **证据来源说明**：非原始证据包重跑（按 v4 文字描述重建；原始 v0.4.0-plan 证据目录不在本机）
- 浏览器与入口：Chrome/160.0.8195.19，纯 CDP WebSocket 双会话驱动；视觉模式通过 `TrustedRasterProvider` 由原生 CDP `Page.captureScreenshot` 提供帧。
- **W2 受信任栅格面门禁裁决**：`W2_GO`
- **本地重建集与探针检查**：`9/9` 样本通过，`4/4` 负面集通过，模式/受信任面检查 `4/4` 通过。
- **固定准出结论**：**证据不足，暂不能准出/关单**（G1 `NOT_RUN`、G5 `NOT_RUN`、Android 设备 instrumentation `NOT_RUN`、G2 原始 17 样本未重跑；桌面结果不冒充真机/跨阅读器证据）。

| 样本 | coverageClass | loss 条目 / 总 count | loss code（mechanism） | attestation（scope/status） | 核心实测指标摘要 | 本地检查 |
|---|---|---|---|---|---|---|
| probe-color | U_sem | 1 / 1 | WIDE_GAMUT_L2(M9) | contract-geometry/PARTIAL | sRGBProbePassCount=6；stackConsistent=True；textBboxCrossings=0 | PASS |
| B1-semantic-reconstructed | U_sem | 3 / 3 | FORCED_SPLIT(M6)、UNSUPPORTED_INTERACTION(M3) | contract-geometry/PARTIAL | domTextNodeExactRecallInContract=1；linkCoverage=1.0 | PASS |
| A1-adv-isolated | U_sem | 3 / 3 | OPAQUE_REGION(M1) | contract-geometry/PARTIAL | PDF页=2, maxMediaBoxH=583.0pt, E_vis(PyMuPDF/PDFBox)=True/True, 最差MADnorm=0.0 | PASS |
| A2-adv-modern-css | U_sem | 2 / 2 | PAGE_BUDGET_REACHED(M5)、WIDE_GAMUT_L2(M9) | contract-geometry/PARTIAL | PDF页=2, maxMediaBoxH=563.0pt, E_vis(PyMuPDF/PDFBox)=True/True, 最差MADnorm=0.0 | PASS |
| A3-adv-webgl | U_sem | 2 / 2 | OPAQUE_TEXT(M1)、PAGE_BUDGET_REACHED(M5) | contract-geometry/PARTIAL | PDF页=2, maxMediaBoxH=583.0pt, E_vis(PyMuPDF/PDFBox)=True/True, 最差MADnorm=0.0 | PASS |
| A4-adv-taint | U_sem | 2 / 2 | IMAGE_RESOURCE_SKIPPED(M4)、OPAQUE_TEXT(M1) | contract-geometry/PARTIAL | PDF页=2, maxMediaBoxH=583.0pt, E_vis(PyMuPDF/PDFBox)=True/True, 最差MADnorm=0.0 | PASS |
| A5-adv-chaos | U_sem | 0 / 0 | — | contract-geometry/PASS | frozenHashesEqual=True | PASS |
| A6-adv-infinite | U_ref | 1 / 1 | CONTENT_TRUNCATED(M5) | reference-raster/NOT_RUN | visualCoverageRatio=0.5843641761504206 | PASS |
| A7-adv-tall-largePage | U_ref | 2 / 2 | CONTENT_TRUNCATED(M5)、FORCED_SPLIT(M6) | reference-raster/NOT_RUN | sliceHeightsPx=[12500, 7500]；forcedSplitLossEntries=1；expectedInteriorCuts=1；strategy=large-page 12500pt target with FORCED_SPLIT ledger (1 CSS px = 1 pt harness page | PASS |

## 负面集（各 ≥1）

| 负面项 | 类型 | 检查 | 通过 |
|---|---|---|---|
| NEG-1-simulated-protected-plane | simulated-protected-plane (NOT real EME DRM) | overlayObscuresTextInPixelsAndLowVarianceDetected=OK、contractValid=OK、explicitlyLabelledSimulationNotRealDrm=OK | PASS |
| NEG-2-cross-origin-iframe-unreadable | cross-origin-iframe semantic boundary | crossFrameLedgeredWithBbox=OK、crossFrameTextNotFabricated=OK、Q1PromptTriggeredForRisk=OK、contractValid=OK | PASS |
| NEG-3-infinite-scroll-truncation | infinite-scroll budget & truncation ledger | CONTENT_TRUNCATED100Pct=OK | PASS |
| NEG-4-dangerous-urls-and-over-Hcap | URL scheme allowlist + link ledger + H_cap budget | allUnsafeLinksLedgeredPerItemWithBbox=OK、safeLinkRetained=OK、zeroDangerousUrisInContractLinks=OK、contentOverHCapLedgered=OK、contractValid=OK | PASS |

## G1–G6 门禁与准出说明

- G1（v0.3.34 目标真机 PDF）：`NOT_RUN`（无目标设备）。
- G2（原始 17 样本）：`NOT_RUN`（原始证据目录不在本机，重建集不等同原始样本重跑）。
- G5（跨阅读器真机矩阵）：`NOT_RUN`（报告内 `crossRasterizerWorstMADNormalized` 仅为桌面 PyMuPDF 与 PDFBox 两个光栅器的同 PDF 对照，不冒充跨阅读器矩阵）。
- 设备 instrumentation：编译通过（`assembleDebugAndroidTest`），真机执行 `NOT_RUN`；唯一 JVM 跳过为 ADR-001 白名单 `RobolectricPdfSpikeTest`。
- **结论：证据不足，暂不能准出/关单**。
