# PDF Blitzkrieg

**把网页视觉布局或可读正文直接变成原生 PDF：绕过系统打印 Spooler，以并行准备、单线程写入和有界内存完成本机生成。**

## v0.1.6 范围

- `:core`：Contract v1、富文本／图片／简单表格布局、固定 preparer 池、有界滑动窗口、唯一 `PdfDocument` writer、GC 强引用注册表。
- `:bridge`：仅 `127.0.0.1` 的 HTTP 桥、token 鉴权、50 MiB 请求限制、5 MiB 单图限制、单活动任务、超时取消与任务查询。
- `:app`：前台服务、MediaStore Downloads／FileProvider 输出、测试 PDF、系统分享、`pdfblitzkrieg://connect` 与旧 `blitzkrieg://generate` 深链；失败、取消和超时会回滚未完成输出。提供明确可见的“清理临时文件”按钮，清理私有缓存与非活动未提交输出，同时保护活动写入和已提交 PDF。
- `userscript/`：Tampermonkey 兼容提取器。默认保留浏览器已排版的 DOM、计算样式和内联资源，生成视觉快照切片，同时按真实文本行框写入可选择文本层；菜单可主动切换为正文重排。兼容旧式 `GM_xmlhttpRequest` 与新式 `GM.xmlHttpRequest`（包括非 `globalThis` 属性的词法绑定）；无 GM 时可回退到标准 `fetch` 和内存存储。
- `benchmark/`：core、桥 E2E、PrintManager 和 Puppeteer 四路 harness，以及独立 PDFBox 检查器。PrintManager 仅存在于独立 benchmark。

默认“原版网页布局”不是把正文重排冒充网页原版，也不是把纯图片页声称为可选择文本。浏览器通过 TreeWalker 和 `Range.getClientRects()` 采集可见文本行框；Android 在不透明视觉图片下方写入真实 `Canvas.drawText()` 文本对象。最终视觉像素由网页快照决定，文本层用于选择、搜索、复制和提取。视觉路径失败时可降级到正文重排，但状态会明确显示警告。

CJK 文本使用随 App 打包、按 SIL OFL 1.1 修改并重命名为 `Blitzkrieg Text` 的字体子集，避免 Skia 将“文”（U+6587）错误反向映射为“⽂”（U+2F42）。缺少正式字体时，CJK 文本层生成会失败，不会静默回退到已知错误映射。

视觉资源优先采用已经成功解码的 `currentSrc`，同时避免 data URL 占位遮蔽真实懒加载地址。相同 URL 在一次快照中共享请求与 token；临时网络错误、超时、HTTP 429／5xx 最多重试一次，4xx 与格式／大小错误不重试。AVIF 只在浏览器中解码并规范化为 JPEG，Contract v1 的图片格式没有放宽。永久失败使用经过真实解码验证的 1×1 PNG 占位，保留布局而不再绘制破图图标或 alt 文本。短页面按正文实际底边测量，避免把视口尾部空白误判为额外内容。

复杂 BiDi、垂直文字、CSS 伪元素、iframe／object／embed、Web Font、跨域资源、fixed／sticky 元素、登录墙和浏览器安全策略仍可能造成文本层或视觉差异。文本提取通过不等于真实 PDF 阅读器中的鼠标／触摸选择已经通过。

## 构建

要求：JDK 17、Gradle 8.9、Android SDK 35、Node.js 20+、Python 3 与 fontTools。

生成的 OTF 不作为文本源码提交。fresh checkout 必须先取得固定上游 Noto TTC 并重建字体；脚本会拒绝哈希不匹配的上游文件，Gradle `preBuild` 会拒绝缺失或哈希不匹配的生成字体。

```bash
# 1. 重建 OFL 字体（输入必须是元数据指定的 Noto Sans CJK SC face index 2）
python3 -m pip install fonttools
python3 core/tools/build_visual_text_font.py \
  /path/to/NotoSansCJK-Regular.ttc \
  core/src/main/assets/blitzkrieg_text.otf \
  --metadata core/tools/visual_text_font_source.json

# 2. 油猴脚本；同时复制到 App raw resource
cd userscript
npm ci
npm run typecheck
npm test
npm run build

# 3. 回到工程根目录，构建 debug APK
cd ..
gradle :app:assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

上游 TTC SHA-256：`b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`。生成 OTF SHA-256：`226f23081eba18a9ed9ba1b2833216234dda0ee5e82fd4c821817b45cdc4805b`。许可随字体打包为 `assets/blitzkrieg_text_OFL.txt`。

## 使用

1. 安装 APK（minSdk 26／Android 8.0+），打开 PDF Blitzkrieg。
2. 点击“生成测试 PDF”，无需浏览器即可验证核心与 Downloads 输出。
3. 在油猴管理器安装 `userscript/dist/Blitzkrieg-Extractor.user.js`，或使用公开分发仓库 README 中经独立回读核验的固定提交安装地址。`@main` CDN 可能命中旧缓存，不作为安装入口。
4. 保持 App 的本地桥已启动；首次在网页点击“生成 PDF”时，脚本会尝试通过深链打开 App 并同步随机令牌，随后自动重连。无 GM 的宿主会尝试 `fetch` 回退，但仍受浏览器 CORS、HTTPS 混合内容和私有网络访问策略约束。
5. 若浏览器拦截深链，手动打开 App 后重试；也可复制访问令牌，通过脚本菜单“设置本地桥令牌”保存。
6. 默认菜单为“使用原版网页布局（默认）”；阅读长文时可主动选择“使用正文重排（文章模式）”。若视觉路径失败并降级，成功状态会带警告。
7. 生成期间再次点击按钮可取消；不支持扩展的浏览器可使用“分享 → PDF Blitzkrieg”。
8. 需要回收空间时，点击 App 主界面的“清理临时文件”。清理在后台执行并显示删除数、释放空间、跳过活动输出及失败数；不会清空整个 `filesDir`、偏好设置或 Downloads 中已提交的 PDF。

**签名注意：** v0.1.6 的 debug 证书 SHA-256 为 `aa1687c22a4629b3d4064c4a129305d204e4e903c8c4ba0cb0805fa18d595540`，与 v0.1.5 的 `a79bcbb32e632b896542fb8033a69375a279f0400b345107beb0c5ff853f56a9` 不同，不能直接覆盖安装。先备份需要保留的应用数据，卸载旧 debug 版后再安装 v0.1.6；不要为绕过签名检查而使用非正式修改包。

输出位置：

- Android 10+：`Downloads / PDF Blitzkrieg`。
- Android 8／9：应用专属 Download 目录；打开文件时由 FileProvider 授权。

### 页面展开与临时文件边界

脚本会等待 DOM 稳定，并在默认 24 轮、12 秒预算内滚动触发懒加载，最后恢复原滚动位置；不会无限点击“加载更多”。动态站点、登录墙或宿主禁止图片读取时仍可能有缺漏，结果会显示警告，不能把有警告的 PDF 当作完整复刻。

Android 10+ 生成期间使用 MediaStore pending 项；只有成功提交才公开正式 PDF。失败、取消、超时和桥停止都会删除未提交项，服务启动及新生成前会清理本应用所有、指定输出目录中超过 10 分钟的 pending 孤儿项。Android 8／9 使用 `.pdf.partial` 部分文件并在成功后改名。自动清理不会选择已提交 PDF 或其他应用的文件。

手动清理由主界面按钮触发，不依赖 10 分钟年龄阈值，而是依据 OutputStore 登记的活动 URI／canonical partial path 跳过正在写入的事务；PDF 生成期间不持有清理锁。其范围仅包括本应用指定输出目录中的 pending／partial、`cacheDir` 与 `externalCacheDir` 内容。缓存递归删除带 canonical root 边界检查，不遍历逃逸根目录的符号链接；不会清空整个 `filesDir` 或删除偏好设置。

## 验证

```bash
gradle :core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest
gradle :core:assembleDebugAndroidTest :app:assembleDebugAndroidTest
# 设备已启动后：
adb install -r -t core/build/outputs/apk/androidTest/debug/core-debug-androidTest.apk
adb shell am instrument -w -r dev.pdfblitzkrieg.core.test/androidx.test.runner.AndroidJUnitRunner
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -r -e class dev.pdfblitzkrieg.BridgeEndToEndTest dev.pdfblitzkrieg.test/androidx.test.runner.AndroidJUnitRunner
adb shell am instrument -w -r -e class dev.pdfblitzkrieg.AppUiTest dev.pdfblitzkrieg.test/androidx.test.runner.AndroidJUnitRunner
```

当前最终 APK 验收：`verifier/runs/125-v016-final-clean-build.log` 与 `128-v016-final-artifact-verification.log`。126 保留验收器误要求日志打印字体哈希的失败，127 保留文件系统瞬态 `BlockingIOError`；均未改写为通过。v0.1.6 浏览器证据见 116／117／118，JVM 日志见 124。v0.1.5 的 103／104 仅作为历史字体与文本层证据，不冒充本版设备回归。Robolectric 的 `PdfDocument` spike 失败保留在 `docs/ADR-001-测试基建.md`，跳过项不算通过。所有验证记录位于 `verifier/runs/`，包括失败、跳过与超时。

v0.1.6 的 App 与 Core 测试 APK 已编译；本环境没有连接设备，x86_64 模拟器因无 KVM 无法启动，ARM64 镜像又被 x86_64 模拟器拒绝，因此清理 instrumentation 与 UI 测试未成功执行。失败日志见 122／123，不能把编译成功当作设备通过。

真实搜狐首页、真实哔哩哔哩、真实 X 浏览器、真实 Android Tampermonkey 和真实 PDF 阅读器鼠标／触摸选择尚未执行，不得由本地 fixture、mock 桥或 `pdftotext` 结果代证。

## 隐私与安全边界

桥只监听回环，不监听局域网；token 使用常量时间比较；不记录请求正文；`sourceUrl` 仅作为元数据保存，不会触发重新抓取；App 无遥测。油猴的 `@connect *` 仅用于读取当前网页引用的跨域图片，本地桥连接单独声明 `localhost` 与 `127.0.0.1`。

详见 `docs/契约与桥接口.md`、`docs/支持矩阵与LNA.md`、`docs/发布检查.md` 和 `benchmark/README.md`。
