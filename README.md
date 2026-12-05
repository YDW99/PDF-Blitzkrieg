# PDF Blitzkrieg

**把网页视觉布局或可读正文直接变成原生 PDF：绕过系统打印 Spooler，以并行准备、单线程写入和有界内存完成本机生成。**

## v0.1 范围

- `:core`：Contract v1、富文本/图片/简单表格布局、固定 preparer 池、有界滑动窗口、唯一 `PdfDocument` writer、GC 强引用注册表。
- `:bridge`：仅 `127.0.0.1` 的 HTTP 桥、token 鉴权、50 MiB 请求限制、5 MiB 单图限制、单活动任务、超时取消与任务查询。
- `:app`：前台服务、MediaStore Downloads / FileProvider 输出、测试 PDF、系统分享、`pdfblitzkrieg://connect` 与旧 `blitzkrieg://generate` 深链；失败、取消和超时会回滚未完成输出。
- `userscript/`：Tampermonkey 兼容提取器，默认把浏览器已排版的 DOM、计算样式和内联资源渲染为视觉快照切片，保留栏目、卡片、图片、文字样式和相对位置；菜单可主动切换为正文重排。兼容旧式 `GM_xmlhttpRequest` 与新式 `GM.xmlHttpRequest`（包括非 `globalThis` 属性的词法绑定）；无 GM 时可回退到标准 `fetch` 和内存存储。包含有界页面展开、常见懒加载正文/图片提取、4 路资源并发和桥自动重连。
- `benchmark/`：core、桥 E2E、PrintManager 和 Puppeteer 四路 harness，以及独立 PDFBox 检查器。

v0.1.4 默认使用浏览器内 SVG `<foreignObject>` 视觉快照，不再把正文重排冒充网页原版。每页切片按 A4 内容区比例规划，并优先在完整卡片、列表项或容器边界分页；切片作为 Contract v1 图片块交给 Android，App 不重抓网页。视觉路径失败时可降级到正文重排，但状态会明确显示警告，且该结果不保留网页原版布局。复杂 iframe、跨域资源、Web Font、fixed/sticky 元素及浏览器安全策略仍可能影响保真；本地 fixture 验收不等于真实搜狐或真实 X 浏览器验收。

## 构建

要求：JDK 17、Gradle 8.9、Android SDK 35、Node.js 20+。

```bash
# 油猴脚本；同时复制到 App raw resource
cd userscript
npm ci
npm run typecheck
npm test
npm run build

# 回到工程根目录，构建 debug APK
cd ..
gradle :app:assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

## 使用

1. 安装 APK（minSdk 26 / Android 8.0+），打开 PDF Blitzkrieg。
2. 点击“生成测试 PDF”，无需浏览器即可验证核心与 Downloads 输出。
3. 在油猴管理器安装 `userscript/dist/Blitzkrieg-Extractor.user.js`，或打开经逐字节核验的 v0.1.4 固定提交安装地址：https://cdn.jsdelivr.net/gh/YDW99/PDF-Blitzkrieg-Userscript@69b9fe0532e2d7b1b27191d39670082d4b8a4b6f/Blitzkrieg-Extractor.user.js 。`@main` CDN 地址可能继续命中旧缓存，不作为本次安装入口。
4. 保持 App 的本地桥已启动；首次在网页点击“生成 PDF”时，脚本会尝试通过深链打开 App 并同步随机令牌，随后自动重连。无 GM 的宿主会尝试 `fetch` 回退，但仍受浏览器 CORS、HTTPS 混合内容和私有网络访问策略约束，不能据此保证所有浏览器可用。
5. 若浏览器拦截深链，手动打开 App 后重试；也可复制访问令牌，通过脚本菜单“设置本地桥令牌”保存。
6. 默认菜单为“使用原版网页布局（默认）”；阅读长文时可主动选择“使用正文重排（文章模式）”。若视觉路径失败并降级，成功状态会带警告，不能将该 PDF 视为原版布局。
7. 生成期间再次点击按钮可取消；不支持扩展的浏览器可使用“分享 → PDF Blitzkrieg”。

输出位置：

- Android 10+：`Downloads / PDF Blitzkrieg`。
- Android 8/9：应用专属 Download 目录；打开文件时由 FileProvider 授权。

### 页面展开与临时文件边界

脚本会等待 DOM 稳定，并在默认 24 轮、12 秒预算内滚动触发懒加载，最后恢复原滚动位置；不会无限点击“加载更多”。动态站点、登录墙或宿主禁止图片读取时仍可能有缺漏，结果会显示警告，不能把有警告的 PDF 当作完整复刻。

Android 10+ 生成期间使用 MediaStore pending 项；只有成功提交才公开正式 PDF。失败、取消、超时和桥停止都会删除未提交项，服务启动及新生成前会清理本应用所有、指定输出目录中超过 10 分钟的 pending 孤儿项。Android 8/9 使用 `.pdf.partial` 部分文件并在成功后改名。清理不会选择已提交 PDF 或其他应用的文件。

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

Robolectric 的 `PdfDocument` spike 失败保留在 `docs/ADR-001-测试基建.md`，不能算作通过；真实平台字节由 L3 裁决。所有验证记录位于 `verifier/runs/`，包括失败、跳过与超时。

## 隐私与安全边界

桥只监听回环，不监听局域网；token 使用常量时间比较；不记录请求正文；`sourceUrl` 仅作为元数据保存，不会触发重新抓取；App 无遥测。油猴的 `@connect *` 仅用于读取当前网页引用的跨域图片，本地桥连接单独声明 `localhost` 与 `127.0.0.1`。

详见 `docs/契约与桥接口.md`、`docs/支持矩阵与LNA.md`、`docs/发布检查.md` 和 `benchmark/README.md`。
