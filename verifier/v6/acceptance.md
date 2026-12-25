# PDF Blitzkrieg v0.3.3 超链接完整复刻修复验收标准（v6）

创建时间：2026-12-26（Asia/Shanghai）

本标准裁决本轮“B站首页 PDF 排版正常但缺失原网页超链接”的修复。不覆盖 v1–v5 目录。真机 PDF 阅读器内点击链接仍待用户实测（沙箱无真机 PDF 阅读器，记 NOT_RUN）。

## 一、根因与证据

对用户上传的 `哔哩哔哩---つロ-干杯--bilibili-dc27f6ba.pdf` 用 PyMuPDF 解析：15 页共 129 个链接注释，其中 10 个为高度 0.05–0.37pt 的跨页碎片（无法点击）。在沙箱真实 Chromium 加载线上 `https://m.bilibili.com/` 实测：

1. DOM 中 51 个 `<a href>` 仅 12 个链接进入契约；逐个诊断发现 **41 个 `<a>` 被 `visibleTextParent=false` 过滤**。根因是 `visibleTextParent` 遍历所有祖先并检查 `fontSize === 0`：B站 icon 锚点 `a.logo`、`a.search` 自身设 `font-size:0`（子内容是 `<img>`/`<svg>`），分区列表 `ul.v-switcher__header__tabs__list` 设 `font-size:0` 消除行内间隙（子 `<a>` 实际字号 33.6px），导致 logo、搜索、可见分区 Tab 的图形与超链接整棵被跳过（对应 PDF 第 1 页顶部大片空白）。
2. 链接片段未按祖先 `overflow` 裁剪，横向滚动容器外的不可见 Tab 或未完全可见元素的热区可能超出真实可点击区域。
3. `layoutStructuredLinks` 跨页切片保留 <1px 边界碎屑且不合并同一链接在同一页的重叠片段；原生 `PdfLinkPostProcessor` 未做最终尺寸与重复过滤。

非 `<a href>` 的 JS 按钮（如 `<button class="v5-button m-fixed-openapp">App内打开</button>`）在 DOM 中无 HTTP 链接目标，不凭空编造 URI，不在超链接复刻范围。

## 二、可执行门槛

- **V6-G1 红灯**：修复前用户脚本新增 3 项测试失败（94 项中 3 fail），Android 原生碎片/重复过滤测试失败（`expected:<2> but was:<5>`），留痕 `verifier/runs/328`、`329`。
- **V6-G2 绿灯与脚本头安全**：`npm run typecheck` 退出码 0，`npm test` ≥94/94；G3 真实 Chromium 夹具全过且含 `font-size:0` 图标锚点产出 URI 链接断言；四路工作流 `status=passed` 且 `userscriptVersion="0.3.2"`。交付脚本以 `// ==UserScript==` 开头、含 `@version 0.3.2`（防截断回归）。
- **V6-G3 真实 B站全链路**：线上 `m.bilibili.com` 滚动加载后采集的契约含 logo、search、分区 Tab 链接与 ≥50 个独立 URI；将其链接数据送入真实原生 `PdfLinkPostProcessor.process` 生成 PDF 后由 PyMuPDF 解析：链接数 > 0，<3pt 碎片为 0，无 >10% 面积的异链重叠。
- **V6-G4 干净构建与产物**：App `versionCode=12`、`versionName="0.3.3"`（`AppUiTest` 同步），脚本 `0.3.2`；全新 `/tmp` 工作区 `--no-build-cache clean` + JVM 测试 + `:app:assembleDebug` + Core/App `assembleDebugAndroidTest` 成功；zipalign/apksigner/CRC 通过；APK 内嵌脚本、dist 脚本与交付脚本 SHA-256 一致；产物库 APK 与脚本下载逐字节一致。debug 证书与 v0.3.1/v0.3.2 相同，可覆盖安装保留设置。
