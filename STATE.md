# STATE — PDF-Blitzkrieg v0.4.0-rc.8 接手/交接记录

- 当前分支：`feat/v0.4.0`（本地跟踪 `origin/feat/v0.4.0`；远端已发布 rc.7 提交链至 `63d50e6`）。
- 当前阶段提交：`7d85d3b`（rc.8 修复 + 测试 + 版本同步）；其后流水线/文档见 `git log -5`。
- 远端状态：已推 `feat/v0.4.0` 至 `9bbf69d`（PR #7 open/unmerged，`main` 仍 `3146d21`）；已发布 annotated tag `v0.4.0-rc.8`（对象 `d77260fec28b7f1b046dbb738e65cac466cdf7ee` -> `9bbf69d9b6a358b212f5f8be61c357ddd65fad1c`）与 GitHub prerelease `v0.4.0-rc.8`（id `504897025`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.8`，APK 20,577,198 B SHA `c6e1bfe1…1ee1598d` + 103 B `.sha256` 已回读）；分发仓 `scriptCommit` `169b8131fb07c66ba4e06183a2fd31c01af12d30` 与 README 提交 `be08330977f12f7cec167b5759ce07e8d8ffb90a`（Raw/jsDelivr 下载一致）；`rc.1`–`rc.7` 全部未动。

## 本轮完成（响应 SonarQube Cloud 实采 PDF 缺陷）

源 PDF：`/workspace/.uploads/3a67ba57-..._在线代码审查即服务工具-SonarQube-Cloud-原SonarCloud-Sonar-2057877a.pdf`（14 页，A4）与源站 `https://www.sonarsource.com/zh/products/sonarqube/cloud/`（匹配视口 **670×844**，14 页、scrollHeight 14266）。

1. **全矩形 `clip-path` 误判 complex**（`userscript/src/structured.ts`）：新增 `clipPathIsFullRect`，仅把顶点覆盖四角的 `polygon(...)`（支持 `0px`/`0%`/`100%`、重复点）与 `inset(0)` 视为无裁剪；真实部分裁剪仍走 complex fallback。此前源站动画残留 `clip-path: polygon(0px 0px, 100% 0px, 100% 100%, ...)` 让按钮进入 fallback，纯深色位图又被 W4/M4 近黑校验拒绝，导致「浏览计划 / 申请试用 / 联系销售部 / 注册」等深色按钮背景丢失、白字白底。
2. **关闭 `<details>` 内容泄漏**（`userscript/src/visual.ts`）：新增 `hiddenInsideClosedDetails`，沿祖先识别关闭的 `<details>`，仅允许其 `<summary>` 子树可见。此前 Chrome 用 `::details-content { grid-template-rows: 0fr; overflow-clip }` 隐藏内容，DOM 子节点计算样式仍可见，导致 11 个关闭 FAQ 答案全部导出并与展开项重叠；修复后只保留展开项，折叠 `<details>` 警告保留。
3. **2px 细元素被丢弃**（`structured.ts` `elementVisibleBox`）：最小尺寸阈值 2.5px→0.5px，恢复 2px 高汉堡菜单三条线及细分隔线。
4. **回归测试**：`userscript/test/v040-rc6.test.mjs` 扩至 10 项（`clipPathIsFullRect` 全矩形/部分 clip 判定 + 深色按钮 capture 无 fallback；关闭/展开 `<details>` 可见性；2px 细条保留）；TAP **364/364**。
5. **版本同步 `0.4.0-rc.8` / `versionCode=48`**：App `build.gradle.kts`、`MainActivity.kt`、桥 `JobStore.EXPECTED_SCRIPT_VERSION`、`ErrorSanitizer.kt`、`BridgeW17SecurityTest.kt`、脚本 `package.json`/`package-lock.json`/`meta.js`/`main.ts`、`dist`（**529,616 B**, SHA `006dfbcbd80f8b7e1daae4c24a3e96cccc577ba11970177f84a28405465c4311`, blob `59ea77d75de29c9451a48dcaf7767af5ddc0cba3`）/`raw`、benchmark summary version、profile、测试守卫、文档。
6. **真实源站复采（670px）验证**：14 页结构保持；`#0A0A0A`「浏览计划」按钮 rect 394×48 恢复；关闭 FAQ 答案文本不再出现在契约；汉堡 3 条 16×2 rect 出现；`FALLBACK_BLANK_REJECTED` 类问题消除（warnings 7 条，loss 仅 LINK_SKIPPED 32 / OPAQUE_REGION 3(1×1 iframe) / FORCED_SPLIT 2 / INTERACTION_LIMIT_DOC 1 / PAGE_BUDGET_REACHED 1 / PROTECTED_SPAN_CUT 1）。

## 流水线真实结果（新编号 `413`–`416`，留痕未覆盖）

- `413-v040-run-benchmark-v2`：**exit 0**（`version=0.4.0-rc.8`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`，A6 `visualCoverageRatio=0.5657708628005658`，A7 `mad255=0.0`/`worstMADNormalized=0.0`）。
- `414-v040` clean_build：**localOk=true**，`ws=/tmp/pdfb-v040-clean-ws-rc8-414`，113 输入，总耗时 246,075 ms（clean 11,306 ms + 构建 118,586 ms），TAP 364/364，Core 134(skip1)/Bridge 43/App 6；APK **20,577,198 B** SHA `c6e1bfe16ef5ed301454574e86d8c10dd96d0e1d2c6804efbb5170371ee1598d`，**新容器证书 `9036804b427723d06c4958d74c36ac56da0b38e91adb25212fabe3e2c586ac3c`**（与 rc.1–rc.7 全不同，覆盖旧包需先卸载），badging `versionCode='48' versionName='0.4.0-rc.8'`。
- `415-v040-release-verification-result.json`：`result="FAIL"` exit 1、device `NOT_RUN`；**8/9 PASS**（工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`，`baselineFilesVerified=655`）。
- `416-v040-verify-node-modules-install`：**exit 0**（`checked=true`, `packagesChecked=69`）。
- 安全扫描：因 package-lock 版本变化重跑 OSV/STR：`cleanRuntime=true`/runtime finding 0；4 条 `ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）公告仍使 `cleanExecutableScopes=false`、STR **15 pass + 5 na + 2 fail**（SD-10/A06）；metadata 残余 65 条披露。

## 工具链说明（本轮容器重建后）

- JDK17：`/tmp/toolchain/jdk17` -> mise `17.0.21.1+2`；SDK `/tmp/toolchain/sdk`（platform 35/build-tools 35.0.0/platform-tools）；Python venv `/tmp/v040-venv`（pymupdf/fonttools/pillow/numpy/playwright）；`/tmp/sonar-venv`（pymupdf/playwright，用于源站诊断）。
- Gradle 8.14.9 缓存 `/tmp/toolchain/gradle-home` 已预热（在线需 `GRADLE_OPTS` JVM proxy `127.0.0.1:18080`）；Robolectric 14/15 android-all jar 在 `/root/.m2/repository` 预置；字体 `core/src/main/assets/blitzkrieg_text.otf` 已生成 `c8b30cd0…952f93`（gitignore，不入库）；`/workspace/userscript/node_modules` 已 `npm ci`（隐藏锁版本 rc.8）。

## 发布执行记录（已完成）

- 2026-12-31 已按约定发布 rc.8：分支快进推送 `63d50e6..9bbf69d`；annotated tag `v0.4.0-rc.8` 指向 `9bbf69d`；draft release 上传资产并 API 下载回读后发布 prerelease id `504897025`（URL 见上）；分发仓脚本提交 `169b813`（仅脚本 529,616 B SHA `006dfbcb…65c4311`）与 README 提交 `be08330`（仅 README，固定指向 S1，S1/S2 脚本 blob 不变，Raw/jsDelivr 回读一致）；主仓文档/STATE 已回填；`rc.1`–`rc.7`/`main`/PR #7 保持未动。

## 后续可选

- 浏览器 E2E `run_fixture.py` / `verify-*.js` 本轮未重跑（历史凭证保留）；STR 0 fail 需另决定是否升级 benchmark 开发依赖 `ws`。

## 怎么验证

```bash
cd /workspace/userscript && npm run typecheck && npm test   # 364/364
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/414-v040-clean-build-result.json'));print(d['localOk'],d['inputCount'],d['apk'])"
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/415-v040-release-verification-result.json'));print(d['result'],[c['name'] for c in d['checks'] if not c['pass']])"
cat /workspace/verifier/runs/416-v040-verify-node-modules-install.exit   # 0
```
