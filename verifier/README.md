# Verifier 索引

## 当前版本：v0.1.5／versionCode 6

- `076-v015-browser-visual.json`：本地 Chromium 视觉文本行框；3 页、48 runs、中英文换行、隐藏文本排除、跨切片唯一、2,000 runs 截断及警告。
- `077-v015-workflow.json`：正式脚本默认视觉、主动正文和视觉失败警告降级；桥为 mock HTTP，不是 Android 设备证明。
- `089-v0.1.5-independent-text-verification.log`：保留“文”被提取成“⽂”的失败证据，未用 Unicode 归一化掩盖。
- `090`–`097`：系统字体、Noto CJK 与去别名子集探针；只用于定位根因，不冒充正式 AssetManager 实现。
- `098`–`102`：正式打包字体的编译、JVM 和脚本回归；保留 Maven 429、错误测试命令与依赖缺失记录。
- `103-v0.1.5-bundled-font-instrumentation.log`：Android 10／API 29 上两项正式实现 instrumentation 均执行通过。
- `104-v0.1.5-bundled-font-independent-verification.json`：独立中文／英文提取、行序、PDF 哈希、设备与主机像素对拍；真实阅读器选择明确为 `NOT RUN`。
- `105`–`107`：脚本干净构建的失败与最终通过记录。
- `108-v0.1.5-clean-build.log`：早期 v0.1.5 干净构建；之后新增构建期字体哈希校验，不能代替最终构建。
- `109-v0.1.5-artifact-verification.log`：保留验收器错误要求旧 debug 证书导致的失败。
- `110-v0.1.5-artifact-verification.log`：早期 APK 严格验收通过，但不是新增构建校验后的最终证明。
- `111`–`113`：最终构建的 shell 环境、JAVA_HOME 和 Kotlin DSL 编译失败记录；没有把这些尝试算作构建通过。
- `114-v0.1.5-final-clean-build.log`：最新源码的最终干净构建成功；包含 `core:verifyVisualTextFont`、core／bridge JVM 测试、App 与测试 APK。
- `115-v0.1.5-final-artifact-verification.log`：最终交付 APK 的签名、ZIP 对齐、包信息、四份脚本一致性、内嵌字体／许可、静态安全边界和既有证据哈希复核通过。

## 大型文本证据的无损保留

- `084-v0.1.5-emulator-restart.log` 原始大小为 6,251,422 字节，原始 SHA-256 为 `45b5ecb798528dab39aad0c074003a4063b7b676ddbae9c27e7599131a44d7ec`。
- 远端保留 `084-v0.1.5-emulator-restart.log.gz.b64` 及同名 `.json` 清单：原始日志经确定性 `gzip.compress(data, compresslevel=9, mtime=0)` 压缩，再以 100 列 Base64 文本保存。该文本不是原始日志，也不代表截断版。
- 还原时移除 Base64 文本空白并解码，再执行 gzip 解压；必须同时断言原始大小和 SHA-256。清单还记录 gzip 大小、SHA-256 与编码文件 SHA-256。上传前已在本地完成逐字节往返校验，远端同步后必须再次独立回读并重复该校验。
- `.gitignore` 只忽略原始大日志路径，编码文本与清单均纳入版本控制。

## 执行口径

- core JVM：16 项，失败 0，跳过既有 Robolectric `PdfDocument` spike 1 项；跳过不计为通过。
- bridge JVM：15 项，失败 0，跳过 0。
- App 本地 JVM：`NO-SOURCE`，不虚构测试数。
- userscript：最终干净构建记录为 27／27 通过。
- 真实搜狐首页、真实哔哩哔哩、真实 X 浏览器、真实 Android Tampermonkey、真实 PDF 阅读器鼠标／触摸选择均未执行。
- `pdftotext` 只证明文本对象可提取；桌面 Chromium 与 mock 桥不能代证 Android 宿主兼容性。
- PNG／JPG／PDF 设备证据默认不提交远端；保留 JSON／日志中的大小与 SHA-256 供本地复核。旧版本记录继续保留，不构成当前代码回归证明。
