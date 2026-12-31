# STATE — PDF-Blitzkrieg v0.4.0-rc.9 接手/交接记录

- 当前分支：`feat/v0.4.0`（已推送至 `origin/feat/v0.4.0`，远端 HEAD `bd558866d2f62ddbee974fd2ea79a31007eb5be1`，基于平台自动提交 `4e71e7b`）。
- 当前阶段代码提交：`23570e4`（rc.9 嵌套 SPA 壳展开修复 + 回归测试 + 版本同步）；发布绑定提交 `bd55886`（流水线留痕+文档+profile，tag `v0.4.0-rc.9` 指向该提交）；其后发布记录回填见 `git log -5`。
- 远端状态：已推 `feat/v0.4.0` 至 `bd558866d2f62ddbee974fd2ea79a31007eb5be1`（PR #7 open/unmerged，`main` 仍 `3146d21`）；已发布 annotated tag `v0.4.0-rc.9`（对象 `84a259f93642036697628f58da92b98a93d1d7f2` -> `bd558866d2f62ddbee974fd2ea79a31007eb5be1`）与 GitHub prerelease `v0.4.0-rc.9`（id `505858605`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.9`，APK 20,577,598 B SHA `4497deef…e80922b` + 103 B `.sha256` 已回读；另附 `Blitzkrieg-Extractor.user.js`（531,954 B，SHA-256 `04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`）与同名 95 B `.sha256` 已补传）；分发仓 `scriptCommit` `eb29ab36065996fd8fadfafdc51e1979024ada40` 与 README 提交 `0a5cef75a20c3819b1115794475132f194b63f87`（Raw/jsDelivr 一致）；`rc.1`–`rc.8` 全部未动。

## 本轮完成（响应 SonarCloud Issues 实采 PDF 缺陷）

源 PDF：`/workspace/.uploads/7098ba35-d376-4824-9ce3-2cfdcf693392_Issues-1b87c044.pdf`（rc.8 生成，1 页 A4，内容 bounds x57..283pt）；源站 `https://sonarcloud.io/project/issues?id=YDW99_Regalia&pullRequest=107&s=IMPACT_RANK&issueStatuses=OPEN%2CCONFIRMED`。

1. **根因定位**：源站为固定高度 SPA。内层纵向滚动壳 `.e1f865c940`（1280×726，scrollHeight 1084）展开后，外层 `.css-10500p3`（1280×843，`overflow: auto hidden`）与更外层 `.css-168zuon`（623×900，`overflow: auto hidden`，`scrollLeft=86`）仍将内容裁到左上角；语义采集只输出 623px 窄条，右侧元数据列（`es2015`/`L6696`/`5min effort`/`11 hours ago` 等）缺失、PDF 大片空白。
2. **修复（`userscript/src/visual.ts`）**：`isPageScrollContainer` 同时识别纵向或横向大范围页面滚动壳（`scrollHeight/scrollWidth` 超出 `client*` +40 且 ≥1.08×，保留大尺寸/高度 ≥0.6 viewport/非 fixed 限制）；`expandScrollContainers` 构建 `shellSet`，将页面滚动壳与其“大型裁切祖先壳”（`overflow` 非 visible、宽高均 ≥160 且 ≥0.5 viewport）一并 pin 宽度到完整 scroll extent、放宽高度/overflow，展开期间将各壳 `scrollLeft`/`scrollTop` 复位 0，`restore()` 还原属性/宽度/滚动偏移；`capturePageWidth` 继续 union 全部已钉壳。
3. **回归测试**：`userscript/test/v040-crop-width-rc5.test.mjs` 新增「nested SPA app-shell clipping ancestors expand, widen and reset shifted scrollLeft」（jsdom，623×900 模拟三条嵌套壳：pin 宽 1280、outer.scrollLeft 展开期 0、`capturePageWidth=1280`、restore 后恢复 86 且属性移除）；版本守卫同步 `0.4.0-rc.9`/`versionCode=49`。TAP **365/365**。
4. **版本同步 `0.4.0-rc.9` / `versionCode=49`**：App `build.gradle.kts`/`MainActivity.kt`、桥 `JobStore.EXPECTED_SCRIPT_VERSION`/`ErrorSanitizer.kt`/`BridgeW17SecurityTest.kt`、脚本 `package.json`/`package-lock.json`/`meta.js`/`main.ts`、`dist`（**531,954 B**，SHA `04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`，blob `1fc9a23ed4a96c19e21bc3094f3efa36dab30a39`）/`raw`、benchmark summary、profile、测试守卫、文档。
5. **真实源站复采（623×900，zh-CN，BYPASS_CSP）**：`sourceWidth=1280`、1 页、`pageHeights=[1258]`；文本/图形 bbox 到 x1247/1280、y1232/1258；5 条 issue 标题（2×`codePointAt`、1×`replaceAll`、2×`Cognitive Complexity`）与右侧元数据（`es2015`、`L6696`、`5min effort`、`11 hours ago`）全部进入契约；warnings 3 条（悬浮遮挡省略/1 链接跳过/1 嵌入跳过），losses `OPAQUE_REGION:1`、`LINK_SKIPPED:1`。

## 流水线真实结果（新编号 `417`–`421`，留痕未覆盖）

- `417-v040-run-benchmark-v2`：**exit 0**（`version=0.4.0-rc.9`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`，A6 `visualCoverageRatio=0.5657708628005658`，A7 `mad255=0.0`/`worstMADNormalized=0.0`）。
- `418-v040-userscript-*`：工具通道轮询中断，仅留下 typecheck/test/build 步骤日志（3 步 exit 0），无 `418-v040-clean-build-result.json`、无工作区；留痕保留。
- `419-v040` clean_build：**localOk=true**，`ws=/tmp/pdfb-v040-clean-ws-rc9-419`，113 输入双向一致，总耗时 403,589 ms（clean 23,267 ms + 构建 216,679 ms），TAP 365/365，Core 134(skip1)/Bridge 43/App 6；脚本 **531,954 B** SHA `04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`；APK **20,577,598 B** SHA `4497deef47daa7518bab74973b5f562bd1e60a94ee9b9be6b69c8e366e80922b`，**新容器证书 `86ad86e4fbd571a22c9834a39f8d62c114464a6a337798ddf6974aaa9227412b`**（与 rc.1–rc.8 全不同，覆盖旧包需先卸载），badging `versionCode='49' versionName='0.4.0-rc.9'`。
- `420-v040-release-verification-result.json`：`result="FAIL"` exit 1、device `NOT_RUN`；**8/9 PASS**（工具自测 48/48，TAP 365/365，唯一 `protected_117` `changed=0, missing=52`，`baselineFilesVerified=655`）。
- `421-v040-verify-node-modules-install`：**exit 0**（`checked=true`, `packagesChecked=69`）。
- 安全扫描：因 `userscript/package-lock.json` 版本变化重跑 OSV/STR：`cleanRuntime=true`/runtime finding 0；4 条 `ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）公告仍使 `cleanExecutableScopes=false`、STR **15 pass + 5 na + 2 fail**（SD-10/A06）；metadata 残余 65 条披露；`npmLockFileSha256.userscript/package-lock.json = 8c6d27b49d6f780211d0053d8e6b87ed8a5117765b9aac48bf0a45471e4cffd0`。

## 工具链说明（本轮容器再次重置后重建）

- JDK17：`/tmp/toolchain/jdk17` -> mise `17.0.21.1+2`；SDK `/tmp/toolchain/sdk`（cmdline-tools + platform 35/build-tools 35.0.0/platform-tools）；Python venv `/tmp/v040-venv`（pymupdf/fonttools/pillow/numpy/playwright）。
- Gradle 8.14.9（mise）依赖缓存 `/tmp/toolchain/gradle-home` 已重新在线预热（需 `GRADLE_OPTS` JVM proxy `127.0.0.1:18080`）；Robolectric 14/15 `android-all-instrumented` jar + pom 已重新预置到 `/root/.m2/repository`；字体 `core/src/main/assets/blitzkrieg_text.otf` 仍为 `c8b30cd0…952f93`（gitignore，不入库）；`/workspace/userscript/node_modules` 仍在（隐藏锁版本 rc.9）。

## 发布执行记录

- 2026-12-31 已按用户确认发布 rc.9：`feat/v0.4.0` 非强推快进推送 `4e71e7b..bd55886`；annotated tag `v0.4.0-rc.9`（对象 `84a259f93642036697628f58da92b98a93d1d7f2`）指向 `bd558866d2f62ddbee974fd2ea79a31007eb5be1`；draft release 上传资产并 API 下载回读后发布 prerelease id `505858605`（`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.9`，公开链接回读 APK 20,577,598 B SHA `4497deef…e80922b` 与 103 B `.sha256` 一致；另附 `Blitzkrieg-Extractor.user.js`（531,954 B，SHA-256 `04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`）与同名 95 B `.sha256` 公开回读一致）；分发仓脚本提交 `eb29ab3`（仅脚本 531,954 B SHA `04bd8686…7ed1f73`，blob `1fc9a23e…`）与 README 提交 `0a5cef7`（仅 README，固定指向 S1；S1/S2 脚本 blob 不变，Raw/jsDelivr HTTP 200 且 SHA 一致）；主仓发布记录回填后推送；`rc.1`–`rc.8`/`main`/PR #7 保持未动。

## 后续可选

- 浏览器 E2E `run_fixture.py` / `verify-*.js` 本轮未重跑（历史凭证保留）；STR 0 fail 需另决定是否升级 benchmark 开发依赖 `ws`。

## 怎么验证

```bash
cd /workspace/userscript && npm run typecheck && npm test   # 365/365
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/419-v040-clean-build-result.json'));print(d['localOk'],d['inputCount'],d['apk'])"
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/420-v040-release-verification-result.json'));print(d['result'],[c['name'] for c in d['checks'] if not c['pass']])"
cat /workspace/verifier/runs/421-v040-verify-node-modules-install.exit   # 0
```
