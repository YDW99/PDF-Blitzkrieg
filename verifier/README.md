# Verifier 索引

## 当前版本：v0.3.0／versionCode 9

当前发布候选只声明本地闭环通过，最终验收口径为 `PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY`。

### 验收标准与工具

- `v2/acceptance.md`：v0.3.0 发布恢复验收标准。覆盖现场恢复、完整 Temurin JDK、Platform 35 逐文件一致、最终干净构建、APK／脚本一致、文档与 NOT_RUN 边界、公私仓顺序同步及验证留痕。
- `v2/preflight.py`：只读环境预检。检查固定官方 Platform 35 形态（14,000 项、11,163 文件、2,837 目录、0 符号链接）、全量 SHA-256、四个关键文件固定官方哈希、完整 JDK、Build Tools 与 `local.properties`。
- `v2/parallel_tree.py`、`v2/repair_platform35.sh`：有界、可续跑的并行内容同步与替换工具。先在暂存树复制和全量比较，通过后才重命名，并保留回滚备份；不保留所有者、权限或时间戳作为 SDK 内容验收条件。
- `v2/source_fingerprint.py`：对显式源码输入计算确定性 SHA-256 指纹，用于证明构建前后及隔离构建副本与原始工作区一致。
- `v2/final_build.sh`：最终干净构建入口。要求 187 与 219 成功，在本地隔离工作区和本地 SDK 覆盖层执行 clean、字体校验、JVM 测试、App 与测试 APK 任务，再拷回 XML 和 APK 供验收。
- `v2/logged_run.py`：通用验证执行器，记录 UTC 起止时间、真实 argv、退出码和 `.exit`；超时会终止子进程组并记 124。
- `verify_artifact.py`：严格产物验收器。检查 187／169／219 的退出码、整行唯一标记、源码新鲜度和指纹，测试 XML 与隔离构建原文件字节一致，以及 APK／脚本／字体／签名／静态边界和 NOT_RUN 输出。

### 当前有效证据

- `214-v030-reference-package-xml-completion-full-verify-rerun.log`：官方 `platform-35_r02.zip`（64,273,788 字节，SHA-256 `0988cacad01b38a18a47bac14a0695f246bc76c1b06c0eeb8eb0dc825ab0c8e0`）CRC 通过；归档 11,162 文件与参考树全部哈希匹配；完整 `package.xml` 补齐后参考树为 14,000 项。`OFFICIAL_REFERENCE_COMPLETE=PASS`。
- `221-v030-platform35-resumable-repair.log`／`.exit`／`.diff`：持久 Platform 35 暂存同步与全量比较通过、带备份替换成功、退出码 0。当前成功标记为 `STAGING_COMPARISON=PASS`、`REPLACEMENT=PASS`、`POST_REPLACEMENT_REQUIRED_FILES=PASS`、`REPAIR_COMPLETE=PASS`。
- `187-v030-environment-preflight.log`／`.exit`：Temurin JDK `17.0.21.1` 的 java、javac、jlink、jmod 正常；Platform 35 两端均 14,000 项，结构差异 0，11,163 个文件哈希全执行且内容差异 0，固定哈希检查通过，`RESULT=PASS`，退出码 0。
- `219-v030-userscript-current-source-rebuild.log`／`.exit`：当前源码 `npm ci`、类型检查、85／85 测试、正式构建通过；构建前后源码指纹一致且非空；交付哈希与大小固定匹配。最终脚本 111,373 字节，SHA-256 `5f97420adb895831e53b0a135cc4f8001be9a1330343f37a517988bc133ac21b`。
- `structured-browser.json`：本地 Headless Chromium 的 Contract v3 结构化证据；独立 rect／text／image、普通图片、SVG 图标和局部 fallback，跨页图片同一 ref 和源几何，隐藏文本排除、DOM 顺序，无默认整页截图。
- `v030-workflow.json`：默认结构化 v3、正文、显式 v1 整页快照与失败警告降级；四种模式共享打印选项，包含 URI／GoTo 链接和内部目标检查。桥为 mock HTTP，不是 Android 设备或真实 Tampermonkey 证明。
- `169-v030-final-clean-build.log`／`.exit`：最终干净构建成功，`BUILD SUCCESSFUL in 10m 16s`，157 个 actionable tasks（154 执行、3 个全新空构建目录上的 clean 任务 UP-TO-DATE）。命令含 `--no-build-cache --no-daemon` 和进程内 Kotlin 编译。源码与脚本指纹前后不变。
- `170-v030-final-artifact-verification.log`／`.exit`：严格验收通过，退出码 0。APK 22,508,533 字节，SHA-256 `38dc4354c16e4c82a4b77ac2ae2795c78e8db8ec340c71d21b3a818d7f9ded7c`；v2 签名、zipalign、包信息、ZIP CRC、OTF／OFL、四份脚本一致和静态安全边界通过。
- `241-v030-release-evidence-summary.json` 及同名 `.log`／`.exit`：从最终交付文件和日志独立重算的发布汇总与断言。

### 当前测试与编译统计

- Core JVM：8 个 suite、54 项，失败 0、错误 0、跳过 1。跳过项是既有 `RobolectricPdfSpikeTest`，不算通过。验收器要求的 13 个核心几何、页范围与链接测试均出现在 XML 中。
- Bridge JVM：2 个 suite、16 项，失败 0、错误 0、跳过 0。
- App 本地 JVM：`NO-SOURCE`，suites／tests 为 0，不计作通过项。
- 用户脚本：85／85 通过。
- 测试 XML 验收不仅读取项目根目录拷贝，还与 `/tmp/blitzkrieg-v030-workspace` 中的本次隔离构建原 XML 做逐字节比较，防止 FUSE 目录列表瞬态导致旧文件被误用。
- `app-debug.apk`、`core-debug-androidTest.apk` 和 `app-debug-androidTest.apk` 均已构建；debug APK 的 v2 签名、zipalign 和包信息验证通过。

### 失败与中断记录索引

以下均不是成功证据，文件名或日志明确保留原始状态：

- Platform 35 早期：`184`（参考 14,000 对持久 6,109 项，缺失 7,893 项，因结构差异跳过哈希）、`185`（cp EAGAIN／超时与异常 0 记录）、`186`（人为停止 143）、`190`／`193`／`195`（终止记录）、`196`（人工停止，无正式 `.exit`）、`204`（沙盒重启前复制至 5,500 文件，未替换正式目标）。
- 参考源恢复：`207`（`SDKMANAGER_EXIT=124`，不作为安装成功）；`209`（把 `package.xml` 和 ZIP 目录项的模型算错）、`210`（脚本误读已关闭 ZIP）、`211`（发现参考 `package.xml` 截断）、`213`（脚本多余 `file/..` 断言失败）均保留。最终参考完整性以 214 为准。
- 停止与包装器治理：`201`（SIGTERM 未使旧循环退出）、`202`（强制停止 0）、`217`（包装器把空指纹当相等并误写 0，218 明确拒绝采用）、`237`（主动终止卡在 FUSE `android.jar` 的旧构建并归档部分日志）。通用执行器 225／226／227 自测了正常退出和超时 124。
- 构建失败归档：`169-v030-final-clean-build-failed-aapt2-attempt1.log`（AAPT2 link 超时）、`169-v030-final-clean-build-failed-self-check-attempt2.log`（互斥检查误匹配父命令）、`169-v030-final-clean-build-failed-platform-tools-attempt3.log`（platform-tools 自动下载解压损坏）、`169-v030-final-clean-build-aborted-fuse-android-jar-attempt4.log`（AAPT2 读取 FUSE `android.jar` 卡死后主动终止）。235／236 证明持久 platform-tools 37.0.3 安装及 `adb version` 成功。
- 最终验收失败归档：`170-v030-final-artifact-verification-failed-marker-attempt1.log`（验收器 `sdk.dir=` 常数漏写）与 `170-v030-final-artifact-verification-failed-xml-listing-attempt2.log`（瞬态 0 XML 列表）。标准 `170` 当前文件只属于最后一次成功。

### 设备、真实宿主与性能边界

- v0.3.0 的设备 instrumentation 只完成源码和测试 APK 编译：`structuredLayoutWritesSelectableTextAndIndependentImages()`、几何／页范围／链接、清理和 UI 测试均未执行。`V030_STRUCTURED_AND_CLEANUP_DEVICE_EXECUTION=NOT_RUN`。
- x86_64 模拟器因无硬件加速失败见 122，ARM64 跨架构拒绝见 123；这些失败不算设备执行。
- 真机、真实 Tampermonkey／X 浏览器、真实搜狐／哔哩哔哩、真实 PDF 阅读器选择／URI／GoTo 均为 `NOT_RUN`。搜狐本环境为 `NOT_RUN_LIMIT_PAGE`。
- Android Edge 与系统打印同条件性能对比、设备性能对比均为 `NOT_RUN`。不能把合成 PrintManager、桌面 Puppeteer、Chromium、JVM 或 mock 桥结果写成真实 Edge 或“性能领先”。
- 已知低优先级未处理：URI embedded credentials、description 控制字符。
- v0.1.5 的 103／104 历史像素与提取证据哈希复核通过，但 `HISTORICAL_FONT_EVIDENCE` 明确不是 v0.3.0 设备回归；真实阅读器选择仍是 `NOT_RUN`。

## 历史 v0.2.0 证据

v0.2.0 的当前文档已归档到发布检查重写前的历史版本；旧证据为：

- `129-v020-userscript-clean-build.log`：v0.2.0 类型检查、38／38 测试和构建。
- `130-v020-final-clean-build.log`：v0.2.0 干净构建，157 个任务。
- `131-v020-final-artifact-verification.log`：v0.2.0 APK 验收。`130-*` 中另有 v0.2.0 的慢 I/O、工具缺失、依赖缺失、测试中止、`Block.Layout` 编译遗漏和命令证据不足记录，不计为通过。
- v0.2.0 的设备测试同样未执行；不能作为 v0.3.0 当前版本通过依据。

## 历史 v0.1.6 证据

- `116`：确定性本地 Chromium 封面回归；不是实站验证。
- `117`：旧版视觉文本行框、隐藏文本排除、跨切片唯一和截断警告。本地完整原文件为 158,687 字节，SHA-256 `0c8c0239b388bafe9f17bb7766dc7a1a7308ee935fe16c86671835a73898923e`，Git blob `9176905431945f86e9d444d4e7d5d293671e90ec`，无末尾换行。
- `118`：旧版默认视觉、主动正文和视觉失败警告降级；桥为 mock HTTP。
- `119`：v0.1.6 类型检查、33／33 单元测试和正式构建。
- `124`／`125`：旧版 JVM 测试和干净构建成功。
- `126`／`127`：保留旧验收器字体哈希口径失败及文件系统瞬态 `BlockingIOError`，不算验收通过。
- `128`：旧版最终 APK 和本地证据验收通过；当时设备测试为 NOT RUN。

## 历史 v0.1.5 证据

- `076`／`077`：旧版本地视觉与工作流。
- `089`：保留“文”被提取成“⽂”的失败证据，未用 Unicode 归一化掩盖。
- `090`–`097`：字体根因探针，不冒充正式 AssetManager 实现。
- `098`–`102`：正式打包字体的编译、JVM 和脚本回归；保留失败记录。
- `103-v0.1.5-bundled-font-instrumentation.log`：旧版 Android 10／API 29 两项 instrumentation 通过。
- `104-v0.1.5-bundled-font-independent-verification.json`：旧版独立提取、PDF 哈希和像素对拍；真实阅读器选择为 `NOT RUN`。
- `105`–`115`：旧版构建、验收与失败记录；最终旧版结果以 114／115 为准。

## 大型文本证据的无损保留

- `084-v0.1.5-emulator-restart.log` 原始大小为 6,251,422 字节，原始 SHA-256 为 `45b5ecb798528dab39aad0c074003a4063b7b676ddbae9c27e7599131a44d7ec`。
- 远端保留 `084-v0.1.5-emulator-restart.log.gz.b64` 及同名 `.json` 清单：原始日志经确定性 `gzip.compress(data, compresslevel=9, mtime=0)` 压缩，再以 100 列 Base64 文本保存。
- 还原时移除 Base64 文本空白并解码，再执行 gzip 解压；必须同时断言原始大小和 SHA-256。清单还记录 gzip 大小、SHA-256 与编码文件 SHA-256。
- `.gitignore` 只忽略原始大日志路径，编码文本与清单均纳入版本控制。

## 执行口径

- 验收证据只接受当前指定 run 的真实 `.exit` 与日志共同支持的结果；被后续实例污染的共享退出文件、仅有部分日志或被标记为 rejected 的记录一律不用。
- `PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY` 不是设备通过证明。编译、Robolectric 操作历史、桌面 PDFBox、桌面 Chromium、mock 桥和单元测试均不能替代真机、Edge、Tampermonkey 或真实阅读器。
- `pdftotext` 只证明特定文本对象可提取。PNG／JPG／PDF 设备证据默认不提交远端；保留 JSON／日志中的大小与 SHA-256 供本地复核。旧版本记录继续保留，不构成当前代码回归证明。
