> **版本说明（v0.3.34，2026-12-28）**：当前版本为 App `0.3.34`（versionCode 43）与油猴脚本 `0.3.34`。本文档正文主体写于 v0.3.5，作为架构与流程基线保留；v0.3.6–v0.3.34 的增量与修复清单以根目录 `README.md` 的「v0.3.34 范围与当前改进」为准。文中如出现 `0.3.5` 版本号、旧哈希、旧版 verifier release profile 或旧签名证书 `e1758d37…`，均属 v0.3.5 历史记录，不适用于当前版本（v0.3.6–v0.3.34 debug 证书 `f4454d9c…92ba`；v0.3.15／0.3.16／0.3.17／0.3.18／0.3.19／0.3.34 APK 均已在构建环境生成并验签）。

# 四路 Benchmark Harness（含严格矩阵验收与独立 PDF 审计）

基准比较同一组 1 / 10 / 50 页中性“标题 + 段落 + 表格”文档（`workloadProfile.id = neutral-text-table-v1`）。各路径使用相同的标题模板、正文段落（257 字符）与表格行列，metadata 记录源文本 `page1ContentSha256`；Android PdfForge 字体排版与桌面 Chromium 排版引擎本身不同，因此源负载一致不代表字节相同。每条记录均带 `status` 与 `success`（`success == (status == "passed")`），失败和未运行不会被转换成成功或零耗时。

## 路径与计时口径（`timingScope`）

`durationMs` 只包含 **PDF 转换/渲染核心段**，并保留原名向后兼容；多轮采样时 `durationMs` 为样本 `p50Ms`，原始每样本值在 `samplesDurationMs`，另有 `p50Ms`/`p95Ms`/`minMs`/`maxMs` 汇总。服务启停、夹具/契约构造（`setupMs`）、落盘写文件（`writeMs`）、回读与页数校验（`readbackMs`）、关页/清理都不计入 `durationMs`，另计入 `totalMs` 及各分段字段。

1. **core**：纯计时 `PdfForge.generate` 到内存流；之后单独计 `writeMs` 写临时 PDF，并用 Android `PdfRenderer` 独立解析校验页数。
2. **bridge_e2e**：真实 NanoHTTPD 回环 HTTP 请求 + token + `Contract` 校验 + core + MediaStore 输出。`durationMs` 取桥完成结果中服务端 `PdfForge` 的 `durationMs`；客户端请求+轮询墙钟耗时单独记为 `bridgeRoundTripMs`，上传客户端写流耗时为 `transferMs`，回读与 `PdfRenderer` 校验在 `durationMs` 外。终态统一判断大写 `"COMPLETE"` / `"FAILED"` / `"CANCELLED"`，并断言桥返回 `pages == benchmarkPages`。
3. **printmanager**（能力声明，不进入默认矩阵笛卡尔积）：`run-android.sh` 每次运行只写一份 `printmanager-capability.json`（`status="not_run"`，含原因），不再为 `temperature × gc` 重启 12 次空进程。系统 `PrintManager` Spooler / 打印确认 UI 与 Edge“另存为 PDF”都需要人工确认，本 harness **不把合成 Adapter 当成系统 Spooler 或 Edge 实测**。
   - 显式 `BENCHMARK_PATHS=print_adapter` 可测量真实 `PrintDocumentAdapter.onLayout` / `onWrite` 路径：调用与 `Adapter` 共用的 `pageGeometry` 排版尺寸计算和 `writePages` PDF 渲染写流逻辑（框架 `LayoutResultCallback`/`WriteResultCallback` 构造器为包私有，不反射绕过），只有真实写流成功且 `PdfRenderer` 校验页数通过才记 `passed`，记录明确标注 `syntheticPrintAdapter=true`、`printSpoolerIncluded=false`、`edgeEquivalent=false`（修好了 `onLayout` `changed`/纸张宽高和 `onWrite` PFD/取消/后台线程语义）。
4. **puppeteer**：桌面 Chromium `page.pdf({...})` 参考线（不传 `path` 先拿 buffer 再停表，写盘单独记 `writeMs`），仅作桌面保真/速度对照，不与端上数据直接作同硬件结论。

## 冷/热、GC 与 RSS 口径

- Android 的 cold 是新 instrumentation 进程（首个样本前无预热）；warm 在同一进程先做一次未计量执行。样本数由 `-e benchmarkSamples`（或 `BENCH_SAMPLES` / `--samples`）指定，默认 `3`。同一格子的 N 个样本在该格进程内顺序执行，`coldDefinition` 已如实记录这一口径。
- **GC 统一位置**：两边都在夹具/DOM 准备好之后、计时器与 RSS 采样窗口开始之前执行强制 GC，并记录 `gcTimingScope` 与 `gcDurationMs`。Android 用 `System.gc()`；Puppeteer 用 CDP `HeapProfiler.collectGarbage`（不依赖未暴露的 `window.gc`），记录 `gcMechanism`、`gcAvailable` 与 `forcedGcEffective`，GC 失败则该格 `failed` 而非假装已执行。
- **RSS 采样**：Android 在专用后台线程每 25 ms 直接解析 `/proc/self/status` 的 `VmRSS:` 行（无每轮正则分配、不阻塞主线程），结束 `close()` 不再额外采样结束点 RSS；记录 `rssBaselineKb`、`rssPeakKb`、`rssPeakDeltaKb` 与实际采样次数/错误次数，读取失败写 `null` 不写 `0`。Puppeteer 的 `/proc` 进程树遍历移到独立 `worker_threads` Worker，不阻塞 CDP 主线程；非 Linux 平台 `rssPeakKb=null` 且 `rssStatus="not_supported"`，不会因 `/proc` 不存在把整格判失败。
- **矩阵顺序与指纹**：默认用可配置 seed（`BENCH_SEED` / `--seed`，默认 42）做确定性 Fisher-Yates 打散减少热漂移与频率混杂，输出 `matrix-plan.json` 并记录 `matrixSeed` / `matrixIndex`。metadata 记录机型/Build 指纹、模拟器标识、SDK、APK SHA-256 摘要构建的 `buildFingerprint`、CPU governor、thermal 状态、源码负载哈希等。

## 产物验证与主机独立 PDFBox 检查（`PdfInspect`）

- 设备内每个成功格都通过 `PdfRenderer` 打开真实页面并核对页数，不只看 `%PDF` 前 4 字节。
- 每个格子首个样本的 PDF 以 `<cellId>.pdf` 保留在 benchmark 输出目录供主机复核（其余未抽样重复样本校验后删除）；桥 MediaStore 产物在回读复制后删除，不长期残留用户目录。
- `run-android.sh` 在 `adb pull` 后自动构建 `:benchmark:inspector:installDist`，对每份拉取的 PDF 调用 `dev.pdfblitzkrieg.benchmark.PdfInspect`，把结构化审计结果写到 `<cellId>.pdfinspect.json`（原子临时文件改名），`merge_results.py` 自动合并进对应记录的 `record.pdfInspect`。`PdfInspect` 严格核对原始 `startxref` 偏移指向 xref 表或 xref stream、`%%EOF`、PDFBox xref 非空、trailer `/Root` 与页面对象可解析，输出真实计算的布尔 `"xref"`/`"trailer"`、`"valid"`、页数和 `Files.size` 大小；任何失败或页数不符退出码非零。
- 手工单文件检查命令（与 `:benchmark:inspector` `mainClass = dev.pdfblitzkrieg.benchmark.PdfInspect` 完全一致）：

```bash
gradle :benchmark:inspector:run --args="/path/to/file.pdf 50"
# 或使用构建好的发行版 classpath 一次并发处理多份：
gradle :benchmark:inspector:installDist
```

## Android 运行

先启动设备并构建 APK，再运行（`GRADLE`、`ADB` 默认依次从环境变量、`ANDROID_HOME`/`ANDROID_SDK_ROOT`、PATH 解析，不再写死 `/opt/...`）。脚本默认构建 `:app:assembleDebug` 与独立测试模块 `:benchmark:runner:assembleDebug`，安装 `app-debug.apk` 和 `benchmark/runner/build/outputs/apk/debug/runner-debug.apk`，并执行组件 `dev.pdfblitzkrieg.benchmark.runner/androidx.test.runner.AndroidJUnitRunner`（目标包 `dev.pdfblitzkrieg`，类 `dev.pdfblitzkrieg.benchmark.BenchmarkInstrumentedTest#benchmarkSingleRun`，可用 `BENCHMARK_RUNNER_APK` / `BENCHMARK_INSTRUMENTATION` 覆盖）：

```bash
cd benchmark
bash run-android.sh
```

常用参数/环境变量：
- `--serial SERIAL` 或 `ANDROID_SERIAL`：指定单机（非空才传给 `adb -s` 并导出）；`ANDROID_SERIALS="s1,s2"` 或设备序列循环时逐机顺序运行到各自唯一目录。
- `--pages` / `BENCHMARK_PAGES`：支持逗号或空格分隔（如 `1,10,50` 或 `"1 10 50"`），统一规范化为正整数列表，拒绝 `0`、负数、`NaN`、空段、重复后去重并严格核对期望矩阵。`BENCHMARK_PATHS` 默认 `core,bridge_e2e`（可加 `print_adapter`）。
- `--samples` / `BENCH_SAMPLES`：每格采样次数（默认 3）；`--seed` / `BENCH_SEED`：矩阵打散种子（默认 42）。
- 默认结果目录为 `benchmark/results/<UTC时间戳>-<PID>-android.XXXXXX`（`mktemp -d` 唯一目录，绝不覆盖历史目录）；也可设 `BENCHMARK_RESULTS_ROOT` 或显式 `BENCHMARK_OUTPUT`（要求空 `device-records`）。`BENCHMARK_VALIDATE_ONLY=1` 可只验证工具路径与参数解析。
- `SKIP_BUILD=1 SKIP_INSTALL=1` 跳过 APK 构建/安装；`SKIP_INSPECTOR_BUILD=1` 跳过 inspector 的 `installDist`（需已有可用构建产物）。

### 严格失败与退出码（BUG-05）

脚本去掉 `|| true`：每格用 `timeout --kill-after=30s 900s` 包裹，单格 `am instrument` 非零退出或输出含 `FAILURES`/`INSTRUMENTATION_FAILED` 会累计 `had_failure=1` 并继续跑完其余格子以保留诊断记录；构建/安装/pull/PdfInspect/merge 任何一步失败也会累计。最后始终写出 `results.json`/`results.csv`（原子落盘）与 `run-summary.json`，若存在缺失格、多余格、重复格、`failed` 记录、参数/schema 错误或 `had_failure`，脚本**最终退出非零**。`not_run` 单列统计，不混入 passed。

`merge_results.py` 也可单独运行：

```bash
python3 benchmark/merge_results.py <source-dir> <out-dir> --pages 1,10,50 --paths core,bridge_e2e
python3 benchmark/merge_results.py <source-dir> <out-dir> --allow-incomplete   # 仅供探索性分析
npm run merge -- <source-dir> <out-dir>                                         # package.json script 需用 -- 传参
```

合并器只读取符合 `{metadata: dict, record: dict}` 且带时间戳/版本/schema 标记、必需字段合法的 UTF-8 JSON，忽略自身的 `results.json`、manifest、诊断报告等非记录 `.json`（打印 warning 明细），校验 `pages` 为正整数、`status` 与 `success` 一致、期望矩阵键无缺失/多余/重复；即使传了 `--allow-incomplete`，`pages<=0` 或 `status`/`success` 矛盾等 schema 硬错误也仍失败。输出保留 `appVersion` 与构建指纹、分位数，CSV 布尔统一小写 `true`/`false`。

## Puppeteer

```bash
cd benchmark
npm ci
CHROMIUM_PATH=/usr/bin/chromium npm run puppeteer -- --pages=1,10,50 --samples=3 --seed=42
```

也可使用 `BENCHMARK_PAGES`、`BENCH_SAMPLES`/`BENCHMARK_SAMPLES`、`BENCHMARK_OUTPUT`。`--pages=0`、负数、非整数或含空段参数会在启动浏览器前立即以退出码 2 拒绝。每格完成立即原子写入 `cell-records/record-NNNN.json` 并同步刷新 `results.json`/`results.csv`（进程中断也不会丢已完成格）；浏览器 `close()` 有 15s 超时并强杀兜底，SIGINT/SIGTERM 有信号清理处理。只要存在 `failed` 格脚本退出非零。
