# STATE — PDF-Blitzkrieg v0.4.0-rc.13 接手/交接记录

- 当前分支：`feat/v0.4.0`，head `b25bf6bf44a23357ce57ec7a555a1a2018aac5b1`（2027-01-01，移动端工作区快照提交）；PR #7（`feat/v0.4.0` → `main`）仍 open / 未合并。
- 远端状态：`main` 仍为 v0.3.34 基线 `3146d21`。最新已发布 prerelease 仍为 `v0.4.0-rc.9`（2026-12-31，prerelease id `505858605`，分发仓 `scriptCommit` `eb29ab36…`）。`rc.10`、`rc.11`、`rc.12`、`rc.13` 均为本地候选，**未打 tag、未建 Release、未同步分发仓**。

## 当前候选（rc.13）

- 版本：App `versionName=0.4.0-rc.13` / `versionCode=53`；桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.13`；脚本 `@version 0.4.0-rc.13`；Contract 仅 v4。
- 脚本：`userscript/dist/Blitzkrieg-Extractor.user.js`（= `app/src/main/res/raw/blitzkrieg_extractor_user.js`，逐字节一致）**574,340 B**，SHA-256 `c575ce77a8bbc2ebbcb0551c55c3183cfb79a580d9abb3388191d1fe458be425`，git blob `d9c9bcc9004b73b2b80fb6e45a194782bd605bd7`。
- APK（rc.13 快照记录，移动端工作区构建，未上传）：**20,723,271 B**，SHA-256 `96aa8170…1a837`，debug 证书 `b2e7505f…19d93ea`（与 rc.12、rc.9 均不同；安装需先卸载旧 debug 包）；badging `versionCode='53' versionName='0.4.0-rc.13'`。
- Contract v4 新增可选字段（rc.13）：`Text.fontFamily`（`""`/`serif`/`sans-serif`/`monospace`）、`Text.textDecorationStyle`（`""`/`solid`/`dotted`/`dashed`/`double`）、`Rect.strokeStyle`（同前）。

## rc.11 → rc.13 已完成内容（移动端工作区快照提交）

- `b5b1e04`（rc.11）：Apple iPhone Duo 长页语义保真——grid/flex 静态项 `z-index` 绘制顺序、横向轮播/卡片轨道展开后采集并还原（纯横向不误判页面壳）、readiness 96 轮/25s、自动 `hCap` 上限 50,000px、`normalizeFontGlyphs` 缺字别名折叠；CSS Zen Garden #110 纯绝对定位页高度回退（根滚动器/后代包围盒）与透明 GIF 归一化。
- `ab440f2`：rc.11 绝对定位页高度回归测试；GIF 仅允许浏览器归一化管线。
- `5d3b6e2`（rc.11 版本快照，`versionCode=51`）：全套文件快照；`benchmark-v2.json` 更新为 rc.11。
- `4a3bef1`（rc.12，`versionCode=52`）：内层 `overflow:auto` 滚动面板就地展开 + 拉伸背景壳 + 下移底部装饰（后于 rc.13 被续页方案取代）；`benchmark-v2.json` 更新为 rc.12。
- `b25bf6b`（rc.13，`versionCode=53`）：全局堆叠上下文排序（`.extra1 z-index:2` 女孩腿部恢复）、字体族分类 + dotted/dashed/double 文本装饰与边框 + 真实空格 glyph、字宽按 `matrix[0]=1` 拟合（跟踪/空格拟合，不再压扁字形）、行内边界空格补齐（`ofCSS`/`ByDAVE SHEA` 修复，Requirements 1278 非空格字符精确一致）、`overflow:auto` 续页（第 1 页保留 1316px 初始布局与底部地标，第 2 页在强制分页点下方克隆隐藏 Requirements/footer 并配原尺寸纸张背景）、移动端 393px 视口不再误展开滚动面板。

## 验证与证据边界（如实）

- 测试：rc.13 快照记录 `tsc --noEmit` PASS、TAP **375/375**；本环境（Node 22.24.0，干净克隆 `npm ci`）复跑为 **369 pass / 0 fail / 6 cancelled**（全部在 `v040-round4-fixes.test.mjs`，`ERR_TEST_FAILURE: Promise resolution is still pending but the event loop has already resolved`，单独运行该文件同样复现），待复核。
- JVM：rc.13 快照记录增量 Gradle（`:core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug`）BUILD SUCCESSFUL，Core 135（1 skip ADR-001）/ Bridge 43 / App 6；本仓库无 rc.13 的 clean_build XML/JUnit 留痕。
- QA 预览（rc.13，verifier QA 脚本，A4 595×842、24pt 边距）：CSS Zen Garden #110 共 2 页；第 1 页 993×1316 @ s=0.55086（正文 5.51pt，35 个链接注释），第 2 页 712（10 个链接注释）；45 个注释全部合法 URI、0 字符重叠、嵌入字形 `matrix[0]=1.0`；相对 Chromium 993×1316 视口像素 MAE 3.16（px>32 2.84%）；移动端 393px 预览 790×1316 + 790×712、45 annots、0 overlap。
- **未跑（rc.13）**：完整 `clean_build`、官方 `verify_release`、`benchmark`（rc.13）、安装树门禁、OSV/STR 重扫、真机 `instrumentation`；`G1/G2/G5` 仍 `NOT_RUN`，`protected_117` 仍 `missing=52`。
- benchmark 最新结果文件为 rc.12（`version=0.4.0-rc.12`，`generatedAt=2026-12-31T22:25:48Z`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`，非原始证据包重跑）；无 `verifier/runs` 新编号。
- 活跃 profile `verifier/releases/v0.4.0-rc.1.json` 的 release/script/apk 字段已为 rc.13，但 `paths.buildResult` 仍指向 rc.10 的 `423-v040`、`verifyRelease.result` 仍为 `424-v040` 且无 rc.13 新编号运行——**发布前必须用新编号（≥426）整套重跑并回填 profile 与文档**；固定准出结论仍为“证据不足，暂不能准出/关单”。

## 发布前待办

1. 基于 head `b25bf6b` 跑 benchmark / clean_build / verify_release / 安装树门禁（新编号 ≥426），回填 profile 与 README / SPEC / docs/发布检查 / docs/契约与桥接口 / docs/支持矩阵与LNA / verifier/README 指纹。
2. 复核 `v040-round4-fixes.test.mjs` 在本机 Node 22.24.0 下 6 项 `cancelledByParent`（rc.13 快照记录为 375/375）。
3. 处理快照提交带入仓库的临时产物：`.uploads/`、根目录 `*.pdf` 预览、`Blitzkrieg-Extractor-0.4.0-rc.11/12/13.user.js` 副本（合并 `main` 前决定保留或清理）。
4. 发布 rc.13（或新编号）prerelease 并同步分发仓 `PDF-Blitzkrieg-Userscript`（当前仍为 rc.9 快照 `eb29ab36…`）。
5. 不得 force-push、不改已发布 tag/资产、不在未确认前合并 PR #7。

## 怎么验证

```bash
cd /tmp/pdfb-docs/userscript && npm ci && npm run typecheck && npm test   # 快照记录 375/375；本机 Node 22.24.0 复跑 369 pass / 6 cancelled（见上）
sha256sum /tmp/pdfb-docs/userscript/dist/Blitzkrieg-Extractor.user.js   # c575ce77…f458be425，574340 B
cmp /tmp/pdfb-docs/userscript/dist/Blitzkrieg-Extractor.user.js /tmp/pdfb-docs/app/src/main/res/raw/blitzkrieg_extractor_user.js  # 一致
python3 -c "import json;d=json.load(open('/tmp/pdfb-docs/benchmark/v040/results/benchmark-v2.json'));print(d['version'],d['generatedAt'],d['localChecksSummary'])"
python3 -c "import json;d=json.load(open('/tmp/pdfb-docs/verifier/releases/v0.4.0-rc.1.json'));print(d['release'],d['versionCode'],d['scriptTests'],d['paths']['buildResult'],d['paths']['apk'])"
```
