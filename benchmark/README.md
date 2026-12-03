# 四路 Benchmark Harness

比较同一组 1 / 10 / 50 页文本与表格文档。每单元包含冷/预热和强制 GC 开/关；每条记录均带状态，失败和未运行不会被转换成成功或零耗时。

## 路径与口径

1. **core**：直接调用 `PdfForge.generate`，写入临时文件并检查 `%PDF` 头。
2. **bridge_e2e**：真实 NanoHTTPD 回环请求、token、Contract 校验、core、MediaStore 输出和字节回读。`transferMs` 是客户端测得的请求体上传耗时；不包含 DOM 提取，也不冒充纯网络 RTT。
3. **printmanager**：`SystemPrintPath` 提供真实 `PrintManager + PrintDocumentAdapter` 入口。系统自动计时需要用户完成系统打印 UI；无人操作时写 `status=not_run`，不会用直接调用 Adapter 冒充 Spooler 路径。
4. **puppeteer**：桌面 Chromium `page.pdf()` 参考线，仅作桌面保真/速度对照，不与端上数据直接作同硬件结论。

Android 的 cold 是新的 instrumentation 进程且不预热；warm 在同一进程先做一次未计量执行。每次矩阵单元由 `run-android.sh` 单独启动。Puppeteer 使用相同定义：cold 为新 Chromium 进程，warm 先跑一次未计量 `page.pdf()`。

`rssPeakKb` 是采样到的 VmRSS 峰值，不是内核提供的精确逐指令峰值。Android 采样当前进程；Puppeteer 采样 Chromium 进程树。输出还记录设备、Android 版本、SDK、应用版本、成功率和错误。

## Android

先启动设备并构建 APK，再运行：

```bash
cd ..
gradle :app:assembleDebug :app:assembleDebugAndroidTest
cd benchmark
bash run-android.sh
```

可用环境变量：`ADB`、`ANDROID_SERIAL`、`GRADLE`、`BENCHMARK_PAGES="1 10 50"`。软件模拟器上应先构建再启动设备，避免编译与 TCG 争用 CPU/内存。已提前构建/安装时，使用 `SKIP_BUILD=1 SKIP_INSTALL=1 bash run-android.sh`。

## Puppeteer

```bash
cd benchmark
npm ci
CHROMIUM_PATH=/usr/bin/chromium npm run puppeteer
```

可用 `BENCHMARK_PAGES=1,10,50` 和 `BENCHMARK_OUTPUT=<目录>` 自定义。脚本要求系统 Chromium，不下载浏览器。

## 独立 PDFBox 检查

设备生成 50 页验收文件后，将其拉回主机：

```bash
cd ..
gradle :benchmark:inspector:run --args="/path/to/fifty-pages.pdf 50"
```

PDFBox 独立检查页数、xref 和 trailer；这与 Android PdfRenderer 的逐页渲染是两条不同验证路径。

## 结果

`results/<运行目录>/results.json` 保留完整元数据；`results.csv` 提供扁平表格。结果解读必须遵循实际设备和条件，尤其是 TCG 软件模拟器不能代表真实手机性能。
