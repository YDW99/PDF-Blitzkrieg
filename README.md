# PDF Blitzkrieg

**把网页正文直接变成原生 PDF：绕过系统打印 Spooler，以并行准备、单线程写入和有界内存完成本机生成。**

## v0.1 范围

- `:core`：Contract v1、富文本/图片/简单表格布局、固定 preparer 池、有界滑动窗口、唯一 `PdfDocument` writer、GC 强引用注册表。
- `:bridge`：仅 `127.0.0.1` 的 HTTP 桥、token 鉴权、50 MiB 请求限制、5 MiB 单图限制、同步/异步任务查询。
- `:app`：前台服务、MediaStore Downloads / FileProvider 输出、测试 PDF、系统分享与 `blitzkrieg://generate` 深链。
- `userscript/`：Tampermonkey 兼容提取器；桥和跨域图片均经 `GM_xmlhttpRequest`，不使用页面 `fetch` 直连本地端口。
- `benchmark/`：core、桥 E2E、PrintManager 和 Puppeteer 四路 harness，以及独立 PDFBox 检查器。

阶段 5 的 WebView 长图切片保留为 v0.2 可选路径。其分页、字体和样式保真必须另行人工视觉验收，不属于本版交付。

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
3. 启动本地桥，复制访问令牌。
4. 在油猴管理器安装 `userscript/dist/Blitzkrieg-Extractor.user.js`，通过脚本菜单设置令牌。
5. 打开网页并点击右下角“生成 PDF”。不支持扩展的浏览器可使用“分享 → PDF Blitzkrieg”。

输出位置：

- Android 10+：`Downloads / PDF Blitzkrieg`。
- Android 8/9：应用专属 Download 目录；打开文件时由 FileProvider 授权。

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
