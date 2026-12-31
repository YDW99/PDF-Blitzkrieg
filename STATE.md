# STATE — PDF-Blitzkrieg v0.4.0-rc.7 接手/交接记录

- 当前分支：`feat/v0.4.0`（本地跟踪 `origin/feat/v0.4.0`；远端已发布 rc.6 为 `d122783`）。
- 当前阶段提交：`3e03fa4`（rc.7 代码/测试/版本同步）；其后文档与流水线留痕提交见 `git log -5`。
- 远端状态：`origin/feat/v0.4.0` 已推送至 `cc26bc201385ccc55bc2a72561bfcba7267c7bad`（远端历史含平台自动备份提交 `46e7693`，非强推）；PR #7 open/unmerged；`main` 仍为 `3146d21`；已按用户确认发布 annotated tag `v0.4.0-rc.7`（tag 对象 `3ec687af6a66e5b6b6da7e9e9f12e493e0af2ad8` -> `cc26bc2`）与 GitHub prerelease `v0.4.0-rc.7`（release id `504810810`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.7`，APK 20,576,554 B SHA `a89be197…656bf03` + 103 B `.sha256` 已回读）；分发仓 `scriptCommit` `eb4780bcc345766d8a98026f9f8903c5ca152eda`（仅脚本 527,038 B SHA `f8b8ca61…4c077`）与 README 提交 `5670014bfcc940bb7ac8219d1d327ef39b3cb5da`（固定指向 S1，Raw/jsDelivr 下载一致）；`rc.1`–`rc.6` 全部未动。
- 已发布历史：`v0.4.0-rc.6` prerelease（id `504718948`，tag 指向 `43b3025`）与分发仓 `scriptCommit` `6b0b9c3…` / README `3153eca…` 均未动；`rc.1`–`rc.6` 全部保留。

## 本轮完成（rc.7：在 rc.6 基础上补强 PDF 保真度）

1. **多层纯线性渐变矢量色带**（`userscript/src/structured.ts` `linearGradientRects` + `parseLinearGradientLayer`）
   - 支持最多 8 层纯 `linear-gradient(...)`；任一 `url()`/radial/repeating 即返回 `null` 走原位图 fallback。
   - 逐层 `background-clip`（border-box / padding-box / content-box）并按边框/内边距内缩图层盒；校验 `backgroundSize`/`backgroundPosition`/`backgroundBlendMode` 仅安全默认值。
   - 纯色 stop 层优化为单个圆角 rect；半透明层保留 `#AARRGGBB`；按 CSS 底→顶顺序输出。修复携程 `travelMap_item_box`（AI行程助手 / 旅游地图）多层渐变卡仍走 666×148 位图 fallback 的问题。
2. **分页候选池保留 keep-span 边界**（`collectPoolCandidates` / `planStructuredSlices`）
   - 将窗口内软 keep-span 边界（≤32 全加；>32 取理想高附近 ±12 与均匀抽样）纳入候选池，避免密集文本行底边把卡片/模块边界挤出 ±12 排序邻域。
3. **测试**：`userscript/test/v040-rc6.test.mjs` 扩至 7 项（多层 clip/纯色优化/alpha/绘制顺序、content-box 内缩、多层 capture 无 fallback 位图、分页 keep-span 边界保留）；TAP **361/361**。
4. **版本同步 `0.4.0-rc.7` / `versionCode=47`**：App `build.gradle.kts`、`MainActivity.kt`、桥 `JobStore.EXPECTED_SCRIPT_VERSION`、`ErrorSanitizer.kt`、`BridgeW17SecurityTest.kt`、脚本 `package.json`/`package-lock.json`/`meta.js`/`main.ts`、`dist`（**527,038 B**, SHA `f8b8ca6155f89fd23e09fbb34ec29fa2bac62d6494e48a4127bd61da4bc4c077`, blob `894f83875914ee9f568b3834e18731fe95fb6878`）/`raw`、benchmark summary version、profile、测试守卫、文档。
5. **真实线上携程回归**：Chrome 1070×844 打开 `https://www.ctrip.com/` 注入 `test/.build/structured-browser.js`：`sourceWidth=1193`、2 页、`finalHeightPx=3043`、`coverage=1`；第 2 页「企业商旅」y=1 与正文 y=61 **同页**；page1 fallback **6→4**、rect **484→613**（AI/旅游卡改矢量）；总 fallback 20→18；多图层 clip 与纯色/alpha 测试全过。

## 流水线真实结果（本容器，新编号，留痕未覆盖）

- `407-v040-run-benchmark-v2`：**失败（环境）**——新容器缺少 Gradle 缓存中的 PDFBox jar，`pdfBatchError=Missing cached jar for org.apache.pdfbox:pdfbox:2.0.31`；留痕保留。
- `408-v040-run-benchmark-v2`：**exit 0**（`version=0.4.0-rc.7`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`，A6 `visualCoverageRatio=0.5657708628005658`，A7 `mad255=0.0`、`worstMADNormalized=0.0`）。
- `409-v040` clean_build：**失败（环境）**——离线缺单测 runtime 依赖（`error_prone_annotation`/`conscrypt-openjdk-uber`/`test-parameter-injector`/`snakeyaml`/`nativeruntime-dist-compat`），`gradleOk=false`；留痕保留。
- `410-v040` clean_build：**localOk=true**，`ws=/tmp/pdfb-v040-clean-ws-rc7-410`，113 输入，总耗时 230,681 ms（clean 10,861 ms + 构建 133,304 ms），TAP 361/361，Core 134(skip1)/Bridge 43/App 6；APK **20,576,554 B** SHA `a89be19785380d6c8601a66e0f1ec4cfe7413dbead2cc4ff207199179656bf03`，**新容器 debug 证书 `f50f4b917c59cc516e641cd3e6c9c495d7df2d0e65996bde8caac4f654967aa7`**（与 rc.1–rc.6 全不同，覆盖旧包需先卸载），badging `versionCode='47' versionName='0.4.0-rc.7'`。
- `411-v040-release-verification-result.json`：`result="FAIL"` exit 1、device `NOT_RUN`；**8/9 PASS**（工具自测 48/48，ran=48），唯一 `protected_117` `changed=0, missing=52`（`baselineFilesVerified=655`），与历史基线一致。
- `412-v040-verify-node-modules-install`：**exit 0**（`checked=true`, `packagesChecked=69`）。
- 安全扫描：因 `package-lock.json` 版本变化重跑 `cve_scan.py`/`security_audit.py`：`cleanRuntime=true`、runtime finding 0；4 条 `ws@8.23.1`（`benchmark/package-lock.json` puppeteer-core 开发依赖，`build-or-test`）公告仍使 `cleanExecutableScopes=false`、STR **15 pass + 5 na + 2 fail**（SD-10/A06）；`metadata-or-internal-tooling` 65 条按策略 B 披露。未扩范围升级 benchmark 依赖。

## 工具链说明（本轮容器重置后重建）

- JDK17：`/tmp/toolchain/jdk17` -> mise `17.0.21.1+2`；Android SDK：`/tmp/toolchain/sdk`（platform 35 + build-tools 35.0.0 + platform-tools）。
- Python venv：`/tmp/v040-venv`（pymupdf/fonttools/pillow/numpy/playwright）；Chrome：`/root/.cache/puppeteer/chrome/linux-160.0.8195.19/chrome-linux64/chrome`。
- Gradle 8.14.9：`/root/.local/share/mise/installs/gradle/8.14/gradle-8.14.9/bin/gradle`；缓存 `/tmp/toolchain/gradle-home` 已预热（在线需 `GRADLE_OPTS` JVM proxy `127.0.0.1:18080`）。
- Robolectric android-all-instrumented 14/15 已预置 `/root/.m2/repository`；内嵌字体 `core/src/main/assets/blitzkrieg_text.otf` 已由系统 Noto CJK 生成且 SHA `c8b30cd0…952f93` 与 metadata 一致（gitignore，不提交）。
- `/workspace/userscript/node_modules` 已 `npm ci`（隐藏锁根版本已同步 `0.4.0-rc.7`）。

## 发布执行记录（已完成，经用户确认）

- 2026-12-31 已执行全部对外动作：推 `feat/v0.4.0`（非强推；基于远端自动备份提交 `46e7693` 快进至 `cc26bc2`，文件树与本地验证树一致）；annotated tag `v0.4.0-rc.7`（对象 `3ec687af…f2ad8`，指向 `cc26bc2`）；GitHub prerelease id `504810810`（URL 见上，资产回读 SHA 一致）；分发仓 `scriptCommit` `eb4780b…`（仅脚本）与 README 提交 `5670014…`（仅 README，固定指向 S1，Raw/jsDelivr 回读一致）；主仓 `main`/PR #7 与 `rc.1`–`rc.6` 全部未动。
- 可选后续：浏览器 E2E `run_fixture.py` / `verify-*.js` 本轮未重跑（历史凭证保留）；STR 0 fail 需另行决定是否升级 benchmark 开发依赖 `ws`（超出范围）。

## 怎么验证

```bash
cd /workspace/userscript && npm run typecheck && npm test   # 361/361
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/410-v040-clean-build-result.json'));print(d['localOk'],d['inputCount'],d['apk'])"
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/411-v040-release-verification-result.json'));print(d['result'],[c['name'] for c in d['checks'] if not c['pass']])"
cat /workspace/verifier/runs/412-v040-verify-node-modules-install.exit   # 0
```
