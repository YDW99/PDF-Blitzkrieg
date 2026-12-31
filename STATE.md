# STATE — PDF-Blitzkrieg v0.4.0-rc.10 接手/交接记录

- 当前分支：`feat/v0.4.0`（本地基于 rc.9 发布记录提交 `dd95f34`；rc.10 尚未推送/发布）。
- 当前阶段代码提交：`dd7bc80`（rc.10 图标字体栅格化 + 表单外观修复 + 回归测试 + 版本同步）；其后流水线/文档回填见 `git log -5`。
- 远端状态：已发布 `rc.1`–`rc.9` tag/资产与分发仓旧 `scriptCommit` 全部未动（最近一次 rc.9：tag `v0.4.0-rc.9` -> `bd55886`，prerelease id `505858605`，`scriptCommit` `eb29ab36…`，README 提交 `0a5cef75…`）；`main` 仍 `3146d21`、PR #7 open/unmerged。

## 本轮完成（响应 rc.9 在已登录 + Edge 翻译场景的 PDF 缺陷）

源 PDF：`/workspace/.uploads/9c41ed56-0fc2-4165-9cbf-e8e8c049c82d_Issues-76a85daa.pdf`（rc.9 生成，1 页 A4，595×842，已登录账号并经 Edge 浏览器翻译）；源站 `https://sonarcloud.io/project/issues?id=YDW99_Regalia&pullRequest=107&s=IMPACT_RANK&issueStatuses=OPEN%2CCONFIRMED`。

1. **可见图标字体文本被 aria-hidden 过滤丢弃**（`userscript/src/structured.ts`）：源站全部图标使用图标字体文本节点（Material Symbols Rounded 的 PUA 码点、Echoes 字体的 `0`/`3`/`4`/`2`/`)` 等字形），且都在 `aria-hidden="true"` span 内；`visibleTextParent` 一律排除 aria-hidden 文本，导致筛选漏斗/箭头、清除过滤 X、排序下拉箭头、排序方向箭头、严重性圆标、刷新图标等全部缺失，标签后只剩空白药丸。新增 `collectTextIconFamilies`（并入 `preloadIconFonts` 扫描）、`isIconTextNode`、`drawTextIcon`，将可见图标字体文本节点按页面字体 2x 栅格化为 `img://text-icon-N` PNG（复用 5 MiB/总量资源预算，不进入文本层）；Echoes 等非 PUA 紧凑字形用“aria-hidden + 小方形 + 字体族不同于正文”识别，已知图标字体族（Material/FontAwesome/icomoon 等）直接识别。
2. **可见 aria-hidden 省略号丢失**：新增 `visibleAriaHiddenPunctuationText`，保留可见 aria-hidden 纯标点/符号文本（如 `...`、`×`、箭头）为可选中文本；普通 aria-hidden 单词/标签仍按原策略排除（既有 v0.3.22/结构化/可靠性/e2e 测试全部保持通过）。
3. **表单控件矩形被自身 overflow 收窄**（`collectLayoutFormFields`）：改用 `visibleAncestorClipBox` 仅与祖先裁切求交，不再被 `<input>` 自身 `overflow: clip` 的内容框裁剪；排序只读输入框契约矩形恢复完整 `{x:979,y:219,width:173,height:36}`（原 PDF widget 退化为 132.6×34.9 内容框）。
4. **Android 表单外观 pt/px 单位混用**（`core/src/main/java/dev/pdfblitzkrieg/core/PdfSemanticPostProcessor.kt`）：`writeTextAppearance` 的 canvas 是 `scale` 倍位图像素，但原代码把 pt 值直接当像素用（`startXPt`/`baselineY` 未乘 `scale`），使 `Priority` 顶部被裁、左侧内边距不足。修正为 `padPx = padPt × scale`、`startXPx` 按位图像素、基线 `height × scale / 2 - (ascent + descent)/2`；新增 Robolectric NATIVE 测试 `compactReadonlySelectAppearanceUsesPixelUnitsAndKeepsTopAndLeftPadClear` 断言顶部/左侧留白与字形完整。
5. **回归测试**：`userscript/test/v040-rc6.test.mjs` 新增 rc.10 2 项（可见 aria-hidden 图标字体栅格化 + Echoes 紧凑字形 + 省略号文本 + 普通 aria-hidden 仍排除；表单字段完整控件框）；TAP **367/367**。`core/.../PdfFormAppearanceTest.kt` 新增 Priority 外观专项测试通过。
6. **版本同步 `0.4.0-rc.10` / `versionCode=50`**：App `build.gradle.kts`/`MainActivity.kt`、桥 `JobStore.EXPECTED_SCRIPT_VERSION`/`ErrorSanitizer.kt`/`BridgeW17SecurityTest.kt`、脚本 `package.json`/`package-lock.json`/`meta.js`/`main.ts`、`dist`（**543,276 B**，SHA `7df1a1b168bd277ed2ade3f08b519a624d3b6ce53e570e4956bb6bf244b35e1b`，blob `cf699db38842aaa9d9187de1f6915d13a89fb098`）/`raw`、benchmark summary、profile、测试守卫、文档。
7. **真实源站与模拟翻译验证**：SonarCloud Issues 1280×900 实采 `sourceWidth=1280`、`sourceHeight=1411`，产出 **23** 个 `img://text-icon-*` PNG（alpha 非空、字形正确）、**3** 个 `...` 文本、`formFields` 矩形 `{x:979,y:219,width:173,height:36}`；将 43 个文本节点替换为中文并包入 `<font>` 模拟 Edge 翻译后复采仍为 23 个图标、3 个省略号、14 处中文命中与完整 173×36 表单框；warnings 3 条、losses `OPAQUE_REGION:1`/`LINK_SKIPPED:1` 不变。

## 流水线真实结果（新编号 `422`–`425`，留痕未覆盖）

- `422-v040-run-benchmark-v2`：**exit 0**（`version=0.4.0-rc.10`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`，A6 `visualCoverageRatio=0.5657708628005658`，A7 `mad255=0.0`/`worstMADNormalized=0.0`）。
- `423-v040` clean_build：**localOk=true**，`ws=/tmp/pdfb-v040-clean-ws-rc10-423`，113 输入双向一致，总耗时 414,928 ms（clean 32,651 ms + 构建 218,924 ms），TAP 367/367，Core **135**(skip1)/Bridge 43/App 6；脚本 **543,276 B** SHA `7df1a1b168bd277ed2ade3f08b519a624d3b6ce53e570e4956bb6bf244b35e1b`；APK **20,579,846 B** SHA `1cbf47bb0ae49ffef641febee3d113dbe8d0626a7b86b2720bb11c5c857e3a13`；证书 **`86ad86e4fbd571a22c9834a39f8d62c114464a6a337798ddf6974aaa9227412b`**（与 rc.9 相同，可从 rc.9 直接覆盖；与 rc.1–rc.8 不同需先卸载）；badging `versionCode='50' versionName='0.4.0-rc.10'`。
- `424-v040-release-verification-result.json`：`result="FAIL"` exit 1、device `NOT_RUN`；**8/9 PASS**（工具自测 48/48，TAP 367/367，唯一 `protected_117` `changed=0, missing=52`，`baselineFilesVerified=655`）。
- `425-v040-verify-node-modules-install`：**exit 0**（`checked=true`, `packagesChecked=69`）。
- 安全扫描：因 `userscript/package-lock.json` 版本变化重跑 OSV/STR：`cleanRuntime=true`/runtime finding 0；4 条 `ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）公告仍使 `cleanExecutableScopes=false`、STR **15 pass + 5 na + 2 fail**（SD-10/A06）；metadata 残余 65 条披露；`npmLockFileSha256.userscript/package-lock.json = e5061292edc7e2746d7707ccd3006708948fbbfd4d1dc1e3745ec34e7d8293c9`。
- 浏览器 E2E `run_fixture.py` / `verify-*.js` 本轮未重跑（历史凭证保留）；G1/G2/G5/instrumentation 仍 `NOT_RUN`。

## 工具链说明

- JDK17：`/tmp/toolchain/jdk17` -> mise `17.0.21.1+2`；SDK `/tmp/toolchain/sdk`；Python venv `/tmp/v040-venv`；Gradle 8.14.9 缓存 `/tmp/toolchain/gradle-home`；Robolectric 14/15 jar 在 `/root/.m2/repository`；字体 `core/src/main/assets/blitzkrieg_text.otf` 仍为 `c8b30cd0…952f93`；`userscript/node_modules` 隐藏锁版本 rc.10。

## 发布执行记录

- rc.10 尚未推送/打 tag/建 Release/同步分发仓；待用户确认后执行并回填：分支推送范围、annotated tag 对象与目标 commit、prerelease id/URL、APK 与油猴脚本资产回读、分发仓 `scriptCommit` 与 README 提交、Raw/jsDelivr 回读结果。

## 怎么验证

```bash
cd /workspace/userscript && npm run typecheck && npm test   # 367/367
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/423-v040-clean-build-result.json'));print(d['localOk'],d['inputCount'],d['apk'])"
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/424-v040-release-verification-result.json'));print(d['result'],[c['name'] for c in d['checks'] if not c['pass']])"
cat /workspace/verifier/runs/425-v040-verify-node-modules-install.exit   # 0
```
