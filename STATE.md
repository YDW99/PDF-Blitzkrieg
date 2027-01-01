# STATE — PDF-Blitzkrieg v0.4.0-rc.17 接手/交接记录

- 当前分支：`feat/v0.4.0`，代码 head `cc22af8`（PR #7 全量审查修复，2027-01-01；其后为文档/profile 同步提交）；PR #7（`feat/v0.4.0` → `main`）仍 open / 未合并。
- 远端状态：`main` 仍为 v0.3.34 基线 `3146d21`。最新已发布 prerelease 仍为 `v0.4.0-rc.9`（2026-12-31，prerelease id `505858605`，分发仓 `scriptCommit` `eb29ab36…`）。`rc.10`、`rc.11`、`rc.12`、`rc.13` 均为本地候选，**未打 tag、未建 Release、未同步分发仓**。

## 当前候选（rc.17）

- 版本：App `versionName=0.4.0-rc.17` / `versionCode=57`；桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.17`；脚本 `@version 0.4.0-rc.17`；Contract 仅 v4。
- rc.17：修复 GitHub branches 表头错位——`linearizeHorizontalRailsForCapture` 排除 table 结构，避免横向溢出表格被误当轮播重排。真实 Chromium 900px 复验对齐；新增 JS 回归 1 项（TAP 397/397）。
- rc.15（已推送 `7c7e4d3`）：五份 PDF 保真度报告修复——#219 BODY 自身滚动壳展开；#189 复杂背景纯色底层矢量 rect；`liga/clig/dlig/hlig` 连字禁用；空值控件 placeholder 保留；href 内部空格归一化 `%20`（Font Awesome 链接 51→60）。新增 JS 4 项 + Kotlin 1 项回归（TAP 391/391，Core 140）。
- rc.16：rc.15 残余缺陷报告有效方案落地——行带切分修复 #216/#219 跳行；切片规划 `hardCapHeight`（保持 pCap，超预算仍截断）+ Kotlin 恒定 `widthScale`/左缘；缺字 `hasGlyph` 回退、完整 Paint 复制与 advance 校验、实色底 fallback 判空/不重复叠底、`root-scroll` `position:relative` 包含块、`document.fonts.ready` 有界可取消等待；`mailto:`/`tel:` 安全支持及 Kotlin 注入校验、可见 aria-hidden 跑马灯链接、`pointer-events:none` 可见链接、同页锚点忽略 query、零尺寸 `<a id>` 目标。未采纳 §8 F、§6.2/6.3、§6.4 开关、§9.2/9.3、§7.4 native 统计、§9.4 structured 双保险、qc.py 接入（见 README §1.27）。新增 JS 5 项 + Kotlin 2 项回归（TAP 396/396，Core 142/Bridge 43/App 8）。
- 脚本：`userscript/dist/Blitzkrieg-Extractor.user.js`（= `app/src/main/res/raw/blitzkrieg_extractor_user.js`，逐字节一致）**602,684 B**，SHA-256 `91a8ca8cadb0a20b7c87344da3394cb867004da85fc0cf274e3eeb6909c2cb5f`，git blob `34a6dba7c5d01b9ad9b6a6b68eb3643cd5f52c76`。
- APK（rc.17 本机构建，未上传发布）：**20,595,726 B**，SHA-256 `88d883b7cc542e903771a6c270078e7e940d3752f4db615b0ad0011ccca1a8ef`，debug 证书 `f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`（与 rc.16 相同，可从 rc.16 覆盖安装）；badging `versionCode='57' versionName='0.4.0-rc.17'`。
- Contract v4 新增可选字段（rc.13）：`Text.fontFamily`（`""`/`serif`/`sans-serif`/`monospace`）、`Text.textDecorationStyle`（`""`/`solid`/`dotted`/`dashed`/`double`）、`Rect.strokeStyle`（同前）。
- PR #7 全量审查修复 `cc22af8`：9 项（P1-1/P1-2/P2-3..8/P3-9）全部实现，版本保持 `0.4.0-rc.13`；新增 loss code `CONTINUATION_UNSUPPORTED`，跳过超溢面板统一记 `SCROLL_PANEL_OVERFLOW_DROPPED`（6×+400px 续页上限保留为有意边界）；新增 JS 8 项/Kotlin 2 项/App 2 项回归，`app` 新增 test-only Robolectric 4.14.1 依赖并更新 `app/gradle.lockfile`。

## rc.11 → rc.13 已完成内容（移动端工作区快照提交）

- `b5b1e04`（rc.11）：Apple iPhone Duo 长页语义保真——grid/flex 静态项 `z-index` 绘制顺序、横向轮播/卡片轨道展开后采集并还原（纯横向不误判页面壳）、readiness 96 轮/25s、自动 `hCap` 上限 50,000px、`normalizeFontGlyphs` 缺字别名折叠；CSS Zen Garden #110 纯绝对定位页高度回退（根滚动器/后代包围盒）与透明 GIF 归一化。
- `ab440f2`：rc.11 绝对定位页高度回归测试；GIF 仅允许浏览器归一化管线。
- `5d3b6e2`（rc.11 版本快照，`versionCode=51`）：全套文件快照；`benchmark-v2.json` 更新为 rc.11。
- `4a3bef1`（rc.12，`versionCode=52`）：内层 `overflow:auto` 滚动面板就地展开 + 拉伸背景壳 + 下移底部装饰（后于 rc.13 被续页方案取代）；`benchmark-v2.json` 更新为 rc.12。
- `b25bf6b`（rc.13，`versionCode=53`）：全局堆叠上下文排序（`.extra1 z-index:2` 女孩腿部恢复）、字体族分类 + dotted/dashed/double 文本装饰与边框 + 真实空格 glyph、字宽按 `matrix[0]=1` 拟合（跟踪/空格拟合，不再压扁字形）、行内边界空格补齐（`ofCSS`/`ByDAVE SHEA` 修复，Requirements 1278 非空格字符精确一致）、`overflow:auto` 续页（第 1 页保留 1316px 初始布局与底部地标，第 2 页在强制分页点下方克隆隐藏 Requirements/footer 并配原尺寸纸张背景）、移动端 393px 视口不再误展开滚动面板。

## 验证与证据边界（如实）

- 测试（rc.17 最新）：`tsc --noEmit` PASS、TAP **397/397**（0 fail/0 cancelled）；JVM 本机 Gradle BUILD SUCCESSFUL：Core 142（1 skip ADR-001）/Bridge 43/App 8。历史：rc.13 审查修复后 TAP **383/383**（0 fail / 0 skipped / 0 cancelled；旧 `v040-round4-fixes.test.mjs` 6 项 `cancelledByParent` 已因移除计时器 `unref()` 消失）。rc.13 快照记录为 375/375。
- JVM：PR #7 审查修复后本机增量 Gradle（`:core:testDebugUnitTest :app:testDebugUnitTest :bridge:testDebugUnitTest`）BUILD SUCCESSFUL，Core 139（1 skip ADR-001）/ Bridge 43 / App 8（新增 `UrlNormalizationFixtureTest` 2、`TextDecorationDrawTest` +2、`OutputStoreTransactionTest` 2）；无 clean_build XML/JUnit 留痕。
- QA 预览（rc.13，verifier QA 脚本，A4 595×842、24pt 边距）：CSS Zen Garden #110 共 2 页；第 1 页 993×1316 @ s=0.55086（正文 5.51pt，35 个链接注释），第 2 页 712（10 个链接注释）；45 个注释全部合法 URI、0 字符重叠、嵌入字形 `matrix[0]=1.0`；相对 Chromium 993×1316 视口像素 MAE 3.16（px>32 2.84%）；移动端 393px 预览 790×1316 + 790×712、45 annots、0 overlap。
- **未跑（rc.13）**：完整 `clean_build`、官方 `verify_release`、`benchmark`（rc.13）、安装树门禁、OSV/STR 重扫、真机 `instrumentation`；`G1/G2/G5` 仍 `NOT_RUN`，`protected_117` 仍 `missing=52`。
- benchmark 最新结果文件为 rc.12（`version=0.4.0-rc.12`，`generatedAt=2026-12-31T22:25:48Z`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`，非原始证据包重跑）；无 `verifier/runs` 新编号。
- 活跃 profile `verifier/releases/v0.4.0-rc.1.json` 的 release/script/apk 字段已为 rc.13，但 `paths.buildResult` 仍指向 rc.10 的 `423-v040`、`verifyRelease.result` 仍为 `424-v040` 且无 rc.13 新编号运行——**发布前必须用新编号（≥426）整套重跑并回填 profile 与文档**；固定准出结论仍为“证据不足，暂不能准出/关单”。

## 发布前待办

1. 基于审查修复后 head 跑 benchmark / clean_build / verify_release / 安装树门禁 / OSV-STR（新编号 ≥426），回填 profile 的 APK/脚本哈希与 `paths` 及 README / SPEC / docs/发布检查 / verifier/README 指纹；当前 profile 已更新脚本/SHA/测试计数，但 `paths` 仍指向 423/424（rc.10 证据）。
2. ~~复核 `v040-round4-fixes.test.mjs` 6 项 `cancelledByParent`~~（已在 `cc22af8` 修复：删除等待计时器 `unref()`，实测 0 cancelled）。
3. 处理快照提交带入仓库的临时产物：`.uploads/`、根目录 `*.pdf` 预览、`Blitzkrieg-Extractor-0.4.0-rc.11/12/13.user.js` 副本（合并 `main` 前决定保留或清理）。
4. 发布 rc.13（或新编号）prerelease 并同步分发仓 `PDF-Blitzkrieg-Userscript`（当前仍为 rc.9 快照 `eb29ab36…`）。
5. 不得 force-push、不改已发布 tag/资产、不在未确认前合并 PR #7。

## 怎么验证

```bash
cd /tmp/pdfb-docs/userscript && npm ci && npm run typecheck && npm test   # 本机复跑 TAP 383/383（0 cancelled）
sha256sum /tmp/pdfb-docs/userscript/dist/Blitzkrieg-Extractor.user.js   # 1f3fa904…d2a72a3，584633 B
cmp /tmp/pdfb-docs/userscript/dist/Blitzkrieg-Extractor.user.js /tmp/pdfb-docs/app/src/main/res/raw/blitzkrieg_extractor_user.js  # 一致
python3 -c "import json;d=json.load(open('/tmp/pdfb-docs/benchmark/v040/results/benchmark-v2.json'));print(d['version'],d['generatedAt'],d['localChecksSummary'])"
python3 -c "import json;d=json.load(open('/tmp/pdfb-docs/verifier/releases/v0.4.0-rc.1.json'));print(d['release'],d['versionCode'],d['scriptTests'],d['paths']['buildResult'],d['paths']['apk'])"
```
