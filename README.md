# PDF Blitzkrieg

把网页「打印」成结构化 PDF 的本地工具：**油猴脚本负责浏览器端采集，Android App 负责本地排版生成**。
脚本把网页拆解为有顺序的文本行、图片/图标/伪元素盒、链接热区与装饰，交给本机 Android 桥接服务；
App 用重建的 `Blitzkrieg Text` OTF 逐字排版写入 PDF，全程不依赖云服务。

- 当前候选版本（预发布，**未合并 `main`**）：**App `0.4.0-rc.1`（versionCode 44） / 油猴脚本 `@version 0.4.0-rc.1` / Contract 仅 v4（`supportedVersions=[4]`）**；远端 `main` 当前仍是 v0.3.34 基线（`3146d21`）。
- 源码仓库（公开，本仓库）：`YDW99/PDF-Blitzkrieg`
- 公开分发仓库（脚本 + 固定提交链接）：`YDW99/PDF-Blitzkrieg-Userscript`
- 许可证：代码 **MPL-2.0**，文档 **CC-BY-4.0**（见下文「许可证与合规」）

---

## 当前候选：v0.4.0-rc.1 预发布范围、实测证据与固定结论

> **发布形态与固定结论**
> - 交付方式（需经用户确认后执行）：主仓推送特性分支（本地 `trae/agent-OUulaU`）并开 PR 到 `main`（**不合并 `main`**），在最终提交打 `v0.4.0-rc.1` tag 并建 GitHub **prerelease**（附 debug APK 与 `.sha256`，APK **不进 git**）；分发仓 `YDW99/PDF-Blitzkrieg-Userscript` 直接更新 `main`，严格两次提交（先推正式脚本拿固定 `scriptCommit = S1` 并回读核对哈希，再推 README 指向 `S1` 的固定安装链接）。
> - **固定准出结论：证据不足，暂不能准出/关单。** `G1`（v0.3.34 目标真机 PDF 基线）`NOT_RUN`、`G5`（跨阅读器真机矩阵）`NOT_RUN`、Android 真机 `instrumentation` `NOT_RUN`、`G2`（原始 17 线上样本重跑）`NOT_RUN`（原始证据包不在本机，本地样本全部为 **非原始证据包重跑**）。完整规格见根目录 `SPEC.md`。

### 1. Contract v4 与 Q1–Q8 落地摘要

- **只做 Contract v4（Q6）**：`ContractParser.SUPPORTED_VERSIONS = setOf(4)`；桥 `/v1/health` 返回 `contractVersions:[4]`；脚本 `bridge.ts` 只把含 4 的桥视为健康；`JobStore.EXPECTED_SCRIPT_VERSION = "0.4.0-rc.1"`。整数版本 `1/2/3` 返回 **HTTP 415**（`UNSUPPORTED_CONTRACT_VERSION`、`upgradeRequired=true`、提示升级 App 与脚本），非整数/缺失/字符串/小数版本返回 **400**，无任何 v1/v2/v3 兼容解析分支。
- **模式选择（Q1/Q2/Q8）**：只读 `detectCaptureRisks`（不调用 `getContext`）检测 10 类风险特征 → 弹窗展示语义/视觉完备代价 → 用户自选并写 `meta.risk`；无提示环境 fail-closed（`MODE_PROMPT_REQUIRED`）；选语义必须展示限制（`limitationsPresented=true`）并落 `MODE_SEMANTIC_LIMIT` 账本；语义采集失败默认 fail-closed 不静默降级 article。视觉完备只走受信任栅格面（`TrustedRasterProvider`），无受信任面抛 `TRUSTED_SURFACE_UNAVAILABLE`，**绝不用 SVG 克隆冒充 `U_ref`**。
- **包络与可见态（Q3/Q4）**：默认 `document` 包络（懒加载回顶、`H_cap=20000px`/`pCap=200` 截断并写 `CONTENT_TRUNCATED` 与 `coverageRatio`、动画冻结、sticky 流内、fixed 一份入账；无限页若在采集期间仍在增长也判截断绝不谎报 `complete`），菜单另设 `viewport-sequence`；默认 `visible` 自然可见态（不模拟 hover/click，关闭的 `<details>` 记 `INTERACTION_LIMIT_DOC`），菜单另设 `expand-all`（仅静态展开 `<details>` 并恢复 DOM）。
- **PDF 交互（Q5）与显示列表 v2（W14/W15）**：文本可选可搜（含视觉栅格下 `underlayText`）、http(s) 链接与内部锚点 GoTo 可点、`h1..h6` 标题生成 PDF 书签大纲；显示列表 v2 增加组 `opacity`、`letterSpacing`、`textTransform`、`writingMode`、统一绘制顺序（`.stack` rect/text 层叠一致）。AcroForm 实现 `text`/`checkbox`/`dropdown` 子集（无 `/AA`、无 JS 动作）；密码值绝不导出，radio 组/按钮等记 `UNSUPPORTED_INTERACTION`（带 bbox）。
- **颜色与广色域（Q7）**：锁定 sRGB（`colorSpace != "srgb"` 在 Kotlin 契约层直接拒绝）；广色域记 `WIDE_GAMUT_L2`（M9）L2 账本，ICC/广色域捕获在真机+阅读器验证前不开放。
- **W17 安全基线（P0）**：本地桥默认关闭（`manuallyStopped=true`），仅回环 + token 常量时间比较；Origin 分级 CORS（去掉 `*`；扩展 Origin 精确回显与受限 PNA，普通网页 Origin 无 ACAO/PNA 且预检 403，`null` 预检 403，非法 Origin 403）；方法/路径/ID 白名单；`ErrorSanitizer` 固定错误文案（不泄漏 `error.message`/路径）；`AuditRecordStore` 本地脱敏轮转审计；`PathSafety` 目录/文件名防护；Gradle `lockAllConfigurations()` 全模块锁文件 + OSV 实测治理。

### 2. 本机实测结果（全部真实执行，非编造）

| 验收层 | 实测结果 | 证据位置 |
|---|---|---|
| TS 类型检查 / 单测 / 构建 | `tsc --noEmit` 0 错误；`npm test`（显式 `--test-reporter=tap`）**255/255 通过，0 fail，0 skipped**；`dist` == `raw` == 干净构建脚本 == APK 内嵌脚本（六方字节一致） | `verifier/runs/359-v040-userscript-*.log`、报告 `script_node_tap_tests` |
| 油猴正式脚本 | **417,077 B**，SHA-256 **`d0167b91aee9e911a4048e001525ba0c907396175941af0bbee4e910dc2ba10d`**，Git blob `a037bb6f9920481a9d9b15555c45a06e20c55fef` | `verify_release.py` `script_header_and_six_way_bytes`（PASS） |
| JVM / Robolectric（严格依赖锁，debug 与 release） | Core **115**（0 失败、0 错误、跳过 1：仅 ADR-001 白名单 `RobolectricPdfSpikeTest#pdfDocumentBytesRoundTripThroughIndependentPdfBox`）；Bridge **32/32**；App **4/4**；7 个实时导出 Chrome 契约 parity + 1 个迁移 ctrip fixture 全过 Kotlin `ContractParser` | 干净构建 `359-v040` XML 清单、`junit_xml_exact_and_skips`（PASS） |
| 官方干净隔离构建 `clean_build.py` | **localOk=true**：全新 `/tmp/pdfb-v040-clean-ws-359`，单独 `gradle clean` 后 `--no-build-cache --offline` 执行 7 个任务 `BUILD SUCCESSFUL`，104 个构建输入双向 manifest `repo == ws == inputManifest` | `verifier/runs/359-v040-clean-build-result.json` 与 `359-v040-*.log`/`.exit` |
| 干净构建 debug APK（**不进 git**） | **20,540,078 B**，SHA-256 **`0d417159ae56de0df03651a15f92148380a321ffdf21853355619514d11387ee`**；`apksigner verify` 通过，签名证书 SHA-256 **`b75d14c0a8e774f032f3449f5ccf9c588eb2224ac58ce1f98a6b2e65e00921d7`**（本容器新生成的 Android Debug 密钥库；与旧机 `f4454d9c…` 不同，换密钥安装需先卸载旧包） | `apk_archive_and_hash`、`apk_signature_badging_manifest`（均 PASS） |
| 官方 `verify_release.py` | **8/9 检查 PASS**（干净来源、APK 哈希、脚本六方一致、JUnit 精确计数与 skip 白名单、TAP 255/255、签名/badging/manifest、字体审计、18 项工具自测全部 PASS）；唯一失败项 `protected_117_and_historical_files_untouched` 报 `changed=0, missing=52`（详见下方说明），`deviceInstrumentation="NOT_RUN"`，整体如实输出 `result="FAIL"`（exit 1） | `verifier/runs/360-v040-release-verification-result.json`（profile：`verifier/releases/v0.4.0-rc.1.json`） |
| W2 受信任栅格面 CDP spike | **桌面 Chrome 160 CDP 入口 `W2_GO`**（10/10 检查通过；懒加载 0/10→10/10、固定栏带在 `captureBeyondViewport` 下 1 次 vs 朴素拼接 4 次）；仅承诺桌面 CDP `Page.captureScreenshot` 宿主面，Android WebView/MediaProjection/已打包扩展/真实 EME DRM 均 `NOT_RUN` | `benchmark/v040/results/w2-cdp-spike.json` |
| 浏览器回归与 Chromium E2E | `run_fixture.py` **27/27 PASS（exit 0，run 凭证 `361-v040`）**：3 个 SVG 图标全部捕获且 PNG 非空、CSS ellipsis、`<use>` viewBox/currentColor/外链图标、跨 16384px 分块像素对齐等全过；4 个 `userscript/scripts/verify-*.js`（visual/structured/covers/workflow）**4/4 passed**（桌面 Chrome 160，workflow 覆盖 mock 桥 401/202→COMPLETE/URI+GoTo/视觉完备受信任面与无受信任面 fail-closed/409 BUSY） | `verifier/runs/361-v040-run-fixture.log`（及 `.exit`）、`benchmark/v040/results/browser-verifiers-v040.json` |
| benchmark-v2（重建样本与探针） | **一键命令 exit 0**：样本 **9/9**、负面集 **4/4**、模式/受信任面检查 **4/4** 全过；`probe-color` sRGB **6/6**（`#FF0000`/`#00BF54`/`#FF0000`/`#800080`/组透明度 0.45 rect+text/`#80FF0000`）且 `.stack` 顺序一致；B1 双提取器文字召回 1.0、U+FFFD=0；A1–A4 视觉 PDF 双光栅器 E_vis 最差 MAD=0.0；A5 冻结哈希一致；A6 `CONTENT_TRUNCATED`（覆盖率 ≈0.5658，`h-cap`），36 页最大 560pt；A7 切分 `[12500,7500]`px、强制切 100% 入账、最大 MediaBox 12500pt ≤13999.5pt、拼接 PDF 回渲染对比独立实时视口参考帧序列 **MAD=0.0、Δ>8=0.0** | `benchmark/v040/results/benchmark-v2.json`、`benchmark-v2.md`、`probe-color.json` |
| 安全与供应链 | STR 22 条：**17 pass + 5 na + 0 fail**（`noFailCompliant=true`）；OSV 复扫 **`cleanRuntime=true`、`cleanExecutableScopes=true`**（65 条残余全在 `metadata-or-internal-tooling`，已如实披露）；`licensesCheck` PASS；REUSE `reuse lint` 通过（SPDX/许可零缺失） | `benchmark/v040/results/security-audit.json`、`cve-scan.json` |

### 3. 关于官方验证器 `missing=52` 的精确事实（不改冻结工具、不伪造文件）

- `verifier/releases/evidence-baseline.json` 列出 **655** 个历史路径。逐一与 `git ls-files` 取交集实测：**603 项是 git 跟踪的历史文件**，本机磁盘上全部存在且 **603/603 大小与 SHA-256 与基线完全一致（`changed=0`）**；`117-v016-portal-contract.json` 哈希与无末尾换行检查也通过。
- 其余 **52 项从未进入 git 历史**（在 `git rev-list --all --objects` 中命中数为 **0**，`git ls-files` 不含它们）：15 个是被 `.gitignore` 忽略的 `benchmark/results/**/*.pdf`，37 个是早期 `verifier/runs/` 截图/PDF/日志。它们是原作者机器上的本地产物，历史 `351` 的 `baselineMissing=0` 是在仍保留那些本地产物的机器上跑出的；在任何 fresh git clone 中这 52 个文件都不存在（`missing=52`）。
- 我们**没有修改** `verifier/tool/verify_release.py` 或 `evidence-baseline.json`（`verifier/` 下已跟踪文件 `git diff` 为 **0**，`v1..v6`、`verify_artifact.py`、历史 `v0.3.*.json` 全部原样），也**不伪造**这 52 个文件的假字节。因此官方 `verify_release.py` 原样跑会在该项如实输出 `FAIL`（`result="FAIL"`）。发布说明、PR 与 Release 正文均如实写明这一点，连同 `G1/G5/instrumentation NOT_RUN` 一并指向 **“证据不足，暂不能准出/关单”**。
- 运行留痕演进（全部新编号追加，旧记录不覆盖）：首个容器内的干净构建与验收凭证 `352-v040`–`358-v040` 全部原样保留；随后验证环境沙箱整体重建为全新容器，本地未推送提交通过平台备份分支完整恢复（SHA `869de33` 一致），并在新容器内从零重装 SDK 35/依赖与字体重建后**完整重跑全部验证**：干净构建 `359-v040`、官方 `verify_release.py` `360-v040`、浏览器 E2E `361-v040`（及 W2 spike、benchmark-v2、OSV/STR/REUSE 全部在新容器实测通过）。**`v0.4.0-rc.1.json` 与 Release 上传 APK 均绑定新容器 `359`/`360`/`361` 产物**（证书为本容器新生成的 `b75d14c0…`）。

### 4. 与 v0.3.34 的关系

- 下方“一、v0.3.34 当前交付与哈希”及后续 v0.3.x 段落为**历史基线记录**（描述远端 `main` 上的 v0.3.34 状态，其中“当前”指历史批次），保留原文供审计；v0.4.0-rc.1 在特性分支上以 Contract v4 **取代** v1/v2/v3 默认与解析兼容，不再沿用旧兼容行为。
- 分发仓固定提交脚本 `scriptCommit`（`S1`）：**`64a5a67dfe4d3b0694df6940833560c70a0ef2d2`**（已推送到分发仓 `main` Commit 1，并经认证 REST API 回读该 commit 的脚本 blob 核验：417,077 B、SHA-256 与上表正式脚本完全一致）。固定安装地址（均钉死同一提交、非浮动分支）：
  - jsDelivr 优先：`https://cdn.jsdelivr.net/gh/YDW99/PDF-Blitzkrieg-Userscript@64a5a67dfe4d3b0694df6940833560c70a0ef2d2/Blitzkrieg-Extractor.user.js`
  - GitHub Raw 备用：`https://raw.githubusercontent.com/YDW99/PDF-Blitzkrieg-Userscript/64a5a67dfe4d3b0694df6940833560c70a0ef2d2/Blitzkrieg-Extractor.user.js`
  - 安装要求：必须与 App `>= 0.4.0-rc.1`（Contract v4）搭配使用（App 侧不支持 v1/v2/v3）；`scriptCommit` 在 Commit 2 README 中也同步指向该值。

---

## 一、v0.3.34 当前交付与哈希

| 交付物 | 大小 | SHA-256 | 说明 |
|---|---:|---|---|
| `Blitzkrieg-Extractor-v0.3.34.user.js` | 328,619 B | `f00d5b9248e8a81b5488496ca266ba9950a33a554316ec95ac9bdad14af68345` | **开源合规构建**：在 v0.3.34 原构建上仅新增 `@license MPL-2.0` 与 SPDX 注释行（见下） |
| `PDF-Blitzkrieg-v0.3.34-debug.apk` | 22,607,677 B | `a1abded8bf7077726b309ca043869e8b9a6cab33ec2ee160185e15c94f94f7bf` | debug 构建，内嵌脚本与上表 script 逐字节一致；证书 `f4454d9c…92ba` |
| 原 v0.3.34 交付脚本（未加许可头） | 328,530 B | `2f367e10635b9a92ca14b82d6cb127448b67e6c559399b870944b3c7ca6a8858` | 首轮同步到两仓的 v0.3.34 原样字节 |
| 原 v0.3.34 交付 APK（未加许可头） | 22,607,673 B | `6b70eb8dc3565d66fb96e8a611caee3b5790ba69819e085e1ecb90412bbd0521` | 与上表逻辑完全一致，仅脚本多两行注释 |

- 内嵌字体：`assets/blitzkrieg_text.otf` 13,253,900 B，SHA-256 `c8b30cd0cb45d723cbfc9937871d13e9f0bbdcbcde064c679791042331952f93`（自 v0.3.8 起未变）。
- debug 证书 SHA-256：`f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`（v0.3.6–v0.3.34 同一证书，可互相覆盖安装；从 v0.3.5 及更早升级需先卸载）。
- 开源合规构建说明：`userscript/src/meta.js` 增加 `// @license MPL-2.0`，脚本头增加两行 SPDX/版权注释；未改任何逻辑，重跑 `typecheck`、`build-test.mjs`、`node --test` 仍 **234/234 通过**，`app/src/main/res/raw/blitzkrieg_extractor_user.js` 与 `dist/Blitzkrieg-Extractor.user.js` 逐字节一致；APK 已用同一工作区离线重建并核验签名/内嵌脚本/字体。
- 验证状态：本地验证 `npm run typecheck` 通过、`build-test.mjs && node --test test/*.test.mjs` **234/234**、`gradle --offline -q assembleDebug` 成功、`aapt2`/`apksigner`/内嵌哈希核对通过；Kotlin 单测自 v0.3.17 起未重跑（v0.3.16 时 96/99，含 2 个预存失败），设备/instrumentation/真实宿主/性能基准均为 `NOT_RUN`。

## 二、版本演进（v0.3.21–v0.3.34）

v0.3.21–v0.3.34 均为纯油猴脚本修复（Android 端只同步版本号），由真机样本/错误截图驱动：定位根因 → 改 `userscript/src/*.ts` → 新增 `test/v03xx-fixes.test.mjs` → 全量测试 → `npm run build` → Gradle 构建 debug APK → 核对后交付。

| 版本 | versionCode | 核心修复 |
|---|---:|---|
| v0.3.21 | 30 | 空片合并守卫（<min(44px, 8% 理想页高) 并入上一片）；水合门禁（`countUnhydratedPlaceholders`、8s 预算、可见告警）；图标字体只加载私用区实际用到的字体族，2.5s 预算失败则 GM/fetch 自取 woff2，探针画布验证真实出像素 |
| v0.3.22 | 31 | `aria-hidden` 全局陷阱：≥85% 可见文字落在真实渲染的大尺寸 `aria-hidden` 容器时，本次采集忽略其文本/链接过滤并告警（修复正文全丢）；局部装饰/轮播非活动项仍排除 |
| v0.3.23 | 32 | lichess 棋盘 `cg-board::before` 绝对定位背景图记为 `fit:cover` 图像；行文本几何去首尾空白与 `baseText` 对齐；`[data-icon]::before/::after` 行内图标按字形宽度贴行首/行尾 |
| v0.3.24 | 33 | 动态条目整块保留；卡片软保护（短卡原子、>42% 页高高卡可无安全断点内部切页）；隐藏页眉（`translateY(-100%)`）临时恢复并采集后还原 |
| v0.3.25 | 34 | 隐藏页眉恢复时同时 `transition:none !important` 停用过场（修复页眉未回到视口）；无独立测试文件，断言并入 `v0324-fixes.test.mjs` P3 |
| v0.3.26 | 35 | 纯色 absolute/fixed 伪元素盒（汉堡三横杠）按矢量矩形记录；Leg7 页脚整块保留 |
| v0.3.27 | 36 | Leg8「更多」链接簇与主播行整块；Leg6 动态行向上覆盖负边距图标/卡片 padding；Leg9 大方形棋盘卡片升级原子块 + 有限弹性页 |
| v0.3.28 | 37 | 链接型页脚识别；末页/弹性页允许超理想高度 ≤14% 并整页等比缩放；行盒安全边距上下扩 2px |
| v0.3.29 | 38 | 分页前瞻模拟（≤+14% 延伸仅在减少页数/避免切卡时采用）；原子/短卡最后保护（宁可提前收尾留白） |
| v0.3.30 | 39 | 元素自身 `overflow:hidden` 只裁剪后代、不再裁剪自身 border/background（激活标签橙色下划线恢复） |
| v0.3.31 | 40 | 无文字图标按钮按单行 60px 行盒垂直居中；绝对定位纯色伪元素计入四边 margin 与底部锚定（汉堡横杠间距恢复） |
| v0.3.32 | 41 | 固定高度内部滚动组件（高度 < 视口 60%）不再当整页滚动壳展开，文本按祖先 overflow 裁剪；flex 容器裸文本节点计入布局并应用 `position:relative` 偏移 |
| v0.3.33 | 42 | `cleanLinkDescription` 清洗 `<0x09/0x0B–0x1F/0x7F`（含 CR `0x0D`），与 Android `Contract.kt validateLayout` 对齐（修复 "Invalid structured link"） |
| v0.3.34 | 43 | `visibleAriaHiddenTickerText`：仅保留小型定位轮播项内被裁切的可见 aria-hidden 文本（搜狐天气/公告）；`findDuplicateFixedOverlays`：顶部小型 fixed 克隆且正文存在完全相同内容时整棵跳过并告警（忽略重复吸顶栏） |

更早版本（v0.3.4–v0.3.20）：逐字绝对定位、删除线/下划线原生绘制、伪元素 iconfont 栅格化、链接热区/绘制 z 序/shadow DOM 媒体/滚动动画/CSS `d:` 图标/圆角底与 alpha 等；细节见 `docs/`、`verifier/releases/` 与历史提交。

## 三、架构与目录

| 路径 | 说明 |
|---|---|
| `core/` | Kotlin 核心：契约解析/校验、页面排版（`PagePreparer`/`StructuredPagePreparer`）、`PdfForge`/`PdfWriter`、链接后处理、内嵌字体 `core/src/main/assets/blitzkrieg_text.otf` 与第三方声明 |
| `bridge/` | 本机 HTTP 桥（NanoHTTPD）：鉴权、`ContractValidator`、`JobStore`（`EXPECTED_SCRIPT_VERSION` 与脚本版本对齐）、输出 Provider |
| `app/` | Android 应用（minSdk 26 / targetSdk 35）：前台服务、分享入口、配对策略、Token 存储、APK 同步版本号 |
| `userscript/` | 油猴脚本 TypeScript 源码（`src/`）、构建/校验脚本（`scripts/`）、测试（`test/`，32 个 `*.test.mjs`）、`dist/` 构建产物 |
| `benchmark/` | 基准工具：`inspector`（Java 依赖报告/检查）、`runner`（`com.android.test` 仪器基准）、`puppeteer` 采集脚本、历史结果 |
| `verifier/` | 发布验收：`tool/verify_release.py`（活跃）、冻结的 `v1..v6`、`releases/v0.3.*.json` 记录、`runs/` 历史证据 |
| `docs/` | 契约与桥接口、支持矩阵与 LNA、发布检查、ADR（含 `ADR-002-开源许可与CLA策略.md`） |
| `.github/workflows/license-compliance.yml` | CI 合规门禁：`gradle licensesCheck` + `reuse lint` |

## 四、构建与测试

环境：JDK 17、Android SDK（platform 35 / build-tools 35.0.0）、Gradle 8.11.1、Node 22。

```bash
# 油猴脚本（userscript/）
npm ci
npm run typecheck
node scripts/build-test.mjs          # 生成只跑测试的产物
node --test test/*.test.mjs          # 234/234
npm run build                        # 写 dist/ 与 app/src/main/res/raw/（必须逐字节一致）

# Android（仓库根目录，首次构建需联网解析依赖）
gradle :core:testDebugUnitTest
gradle assembleDebug
gradle licensesCheck                 # .license-policy.yaml 依赖许可证 allowlist 门禁
```

CI 环境缺少 Android SDK 缓存时由 `gradle/actions/setup-gradle` 提供 Gradle；本地离线时使用 `gradle --offline`。

## 五、许可证与合规

- 代码：**Mozilla Public License 2.0**（`LICENSE`、`LICENSES/MPL-2.0.txt`）。修改本项目源文件再分发时，这些文件需继续以 MPL-2.0 开放。
- 文档（`docs/**`、本 README、`CONTRIBUTING.md`）：**CC-BY-4.0**（`LICENSES/CC-BY-4.0.txt`）。
- 贡献：采用 DCO（`git commit -s`），当前**不要求 CLA**；贡献即按 MPL-2.0 授权。详见 `CONTRIBUTING.md`。
- 依赖清单：`NOTICE`；第三方组件完整声明见 `core/src/main/assets/third_party_notices.txt` 与内嵌字体 OFL 文本 `assets/blitzkrieg_text_OFL.txt`。
- 合规文件：`LICENSE`、`LICENSES/`、`NOTICE`、`REUSE.toml`（REUSE 3.3 标注）、`.license-policy.yaml`（permit: Apache / MIT / BSD / MPL / ISC / CC-BY / Bouncy Castle）、`CONTRIBUTING.md`、`docs/ADR-002-开源许可与CLA策略.md`。
- 门禁：每个源码文件带 SPDX 头（`// SPDX-License-Identifier: MPL-2.0`）；油猴元数据 `@license MPL-2.0`；CI 执行 `gradle licensesCheck`（扫描 31 个生产运行时依赖，全部命中 allowlist）与 `reuse lint`。

## 六、同步状态

| 仓库 | 可见性 | v0.3.34 状态 |
|---|---|---|
| `YDW99/PDF-Blitzkrieg`（本仓库） | 公开 | `main` 已同步 v0.3.21–v0.3.34 全部源码/测试/文档/verifier 记录，并完成 MPL-2.0 开源合规落地 |
| `YDW99/PDF-Blitzkrieg-Userscript` | 公开 | 已推送 v0.3.34 脚本（固定提交链接、哈希与安装方式见其 README） |

## 七、诚实边界与已知限制

- Kotlin JVM 单测自 v0.3.17 起未重跑；v0.3.16 基线为 96/99（2 个预存失败：`PagePreparerEdgeTest.linkFragmentsAndDestinationsAreClippedToVisibleContentTransform`、`StructuredPagePreparerTest.uniformScaleIsIndependentOfSliceHeight`）。
- Android 设备/instrumentation、真实阅读器文本选择/链接点击、原生打印能力矩阵、benchmark 真实 Edge 同条件性能对比均为 `NOT_RUN`。
- `core/tools/` 字体构建脚本依赖上游 Noto/Source Han 字体；OTF 为二进制可复现产物。
- 历史验收证据冻结在 `verifier/v1..v6` 与 `verifier/runs/`；新验收逻辑只改 `verifier/tool/`。