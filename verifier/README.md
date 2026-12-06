# Verifier 索引

## 当前版本：v0.2.0／versionCode 8

- `129-v020-userscript-clean-build.log`：类型检查、38／38 单元测试和正式构建成功。
- `structured-browser.json`：真实 Headless Chromium 元素级验收；Contract v2、2 个源页面、8 个矩形、17 个文本和 4 个图片元素；普通图片、SVG 图标及 2 个局部 fallback 均保留独立区域，无旧整页 Image block；隐藏文本排除、DOM 顺序和跨页图片几何通过。
- `v020-workflow.json`：默认结构化 v2、正文重排、显式 v1 整页快照及结构化失败后的警告正文降级；桥为 mock HTTP，不是 Android 设备或真实 Tampermonkey 证明。
- `130-v020-final-clean-build.log`：记录真实命令和 `--no-build-cache` 的最终干净构建；157 个 actionable tasks 全部执行，包含字体哈希校验、JVM 测试、debug APK 与 App／Core 测试 APK。
- `131-v020-final-artifact-verification.log`：APK v2 签名、ZIP 对齐、包信息、四份脚本一致性、内嵌字体／许可、静态安全边界、Chromium 证据和历史证据哈希复核通过；结论仅为 `PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY`。
- `130-*` 其他日志及 `131-v020-final-artifact-verification-command-evidence-missing.*`：保留持久挂载慢速 I/O、构建工具／JDK 组件缺失、离线依赖缺失、测试工作中止、`Block.Layout` 编译遗漏和命令证据不足等失败或中断；均不计为通过。

## 结构化、清理与设备验证边界

- 两个结构化 JVM 测试验证独立有序 DrawOp、直接调用几何校验、圆角矩形、真实 `drawText` 操作历史、同页图片复用与 Bitmap 回收；Robolectric `ShadowCanvas` 只验证操作历史，不等于真实像素光栅化。
- `structuredLayoutWritesSelectableTextAndIndependentImages()` 与 App／Core 测试 APK 已编译，但本版无可用设备或模拟器，故未执行；`acceptance/structured-elements.pdf` 尚未由真实 Android `PdfDocument` 生成。
- `OutputStoreInstrumentedTest` 覆盖 pending 中止删除、自动孤儿清理不碰正式 PDF、活动事务保护、手动私有缓存清理及无关 `filesDir` 文件保留；`AppUiTest` 覆盖“清理临时文件”按钮和实际缓存删除断言，但同样只完成编译。
- v0.1.5 的 `103`／`104` 只作为历史字体、文本提取和像素证据保留，不能冒充 v0.2.0 设备回归。

## 历史 v0.1.6 证据

- `116`：确定性本地 Chromium 封面回归；不是实站验证。
- `117`：旧版视觉文本行框、隐藏文本排除、跨切片唯一和截断警告。
- `118`：旧版默认视觉、主动正文和视觉失败警告降级；桥为 mock HTTP。
- `119`：v0.1.6 类型检查、33／33 单元测试和正式构建。
- `122`／`123`：x86_64 无 KVM 和 ARM64 跨架构启动失败；不算设备测试执行或通过。
- `124`／`125`：旧版 JVM 测试和干净构建成功。
- `126`／`127`：保留旧验收器字体哈希口径失败及文件系统瞬态 `BlockingIOError`，不算验收通过。
- `128`：旧版最终 APK 和本地证据验收通过；当前设备测试明确为 NOT RUN。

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

- core JVM：5 个 suite、22 项，失败 0、错误 0，跳过既有 Robolectric `PdfDocument` spike 1 项；跳过不计为通过。
- bridge JVM：2 个 suite、16 项，失败 0、错误 0、跳过 0。
- App 本地 JVM：`NO-SOURCE`，不虚构测试数。
- userscript：38／38 通过。
- 真实搜狐首页、真实哔哩哔哩、真实 X 浏览器、真实 Android Tampermonkey、真实 PDF 阅读器鼠标／触摸选择均未执行。
- `pdftotext` 只证明文本对象可提取；桌面 Chromium 与 mock 桥不能代证 Android 宿主兼容性。
- PNG／JPG／PDF 设备证据默认不提交远端；保留 JSON／日志中的大小与 SHA-256 供本地复核。旧版本记录继续保留，不构成当前代码回归证明。
