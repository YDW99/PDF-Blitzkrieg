# PDF Blitzkrieg v0.3.1 问题 PDF 根因修复验收标准（v3）

创建时间：2026-12-25（Asia/Shanghai）

本标准只裁决本轮“GitHub 仓库页 PDF 错误”修复与发布闭环。它不覆盖、也不改写 v1/v2 历史验收结论；真机 Android `PdfDocument`、真实 PDF 阅读器点击/选择、真实 X 浏览器/Tampermonkey 和 Edge 性能对照若无设备证据，必须保持 `NOT_RUN`。

## 一、输入 PDF 中已定位的根因（必须逐项有回归证据）

1. **UTF-8 编码损坏（中文变 U+FFFD 菱形问号）**：v0.3.0 脚本发送 `Content-Type: application/json`，NanoHTTPD 2.3.1 `ContentType.getEncoding()` 缺省返回 `US-ASCII`，`parseBody` 以 US-ASCII 解码 UTF-8 字节并把每个非 ASCII 字节替换成 `U+FFFD`；`U+FFFD`（0xFFFD）又不在 `needsDeduplicatedCjk` 的 `0xFF00..0xFFEF` 范围内，最终用 Roboto 画出菱形问号。
2. **无障碍隐藏文本压页**：`.sr-only` 等 1×1 + `clip`/`clip-path` 隐藏元素未被 `visibleTextParent` 排除；`Range.getClientRects()` 返回未裁剪文字框，按默认大字号画在页眉/列表/按钮上。
3. **SVG 图标丢失与透明小图**：视觉可见的装饰性 SVG 带 `aria-hidden="true"`，被可见性过滤和 `cloneVisual` 双重跳过；局部克隆根节点保留原页面 position/left/top/transform 偏移；全透明 PNG 未检测即进入 PDF。
4. **分页几何不一致与半页空白/切字**：每个切片用自己的 `slice.height` 重算 `scale`，导致跨页缩放与左右留白漂移；分页最短边界允许到 0.55 页且回退边界可切穿文本行；文本高度被截断改变基线。
5. **文本横向拉伸与碎块重叠**：`StructuredTextOp` 用 `textScaleX` 强行匹配 Range 宽度并触发 Skia Type3 碎字体；`textNodeLines` 以 client rect 个数做单调二分（混排字体时非单调）并 trim 掉行间空格。
6. **链接热点噪声与重叠**：sr-only/隐藏锚点、`pointer-events:none` 链接、1px 噪声片段及同一目标重复片段未充分过滤。

## 二、可执行验收门槛

- **G1 桥编码门禁**：新增 JVM socket 级测试证明在 `Content-Type: application/json`（无 charset）下中文/emoji 契约原文无损进入 `Contract`；分包发送中文仍无损；非法 UTF-8 字节返回 400 且不入队；超 50 MiB 声明长度返回 413。`jsonRequest` 发送 `application/json; charset=utf-8`。
- **G2 脚本单元门禁**：`npm run typecheck` 和 `npm test` 退出码 0；新增测试覆盖 sr-only/clip 排除、`aria-hidden` SVG 保留、局部克隆根坐标归零、同链接重复片段去重、统一缩放几何、分页高度不超过理想页高且连续覆盖。
- **G3 真实 Chromium 捕获门禁**：用 Python Playwright 驱动 `/usr/bin/chromium`，对包含 GitHub 风格 `.sr-only` 标题、带 `aria-hidden="true"` 的内联 SVG 图标、中文 README 段落、跨页链接和表格的 fixture 运行打包后的浏览器采集代码；断言：无 sr-only 文案进入文本元素、SVG 图标作为独立非空图片元素存在、中文文本原样保留且无 U+FFFD、所有页 `sourceWidth` 与切片高度满足统一缩放比例、无元素违反契约边界。
- **G4 原生绘制与几何门禁**：Core Robolectric/JVM 测试证明不同 `sourceHeight` 的切片得到完全相同的 `scale` 与 `left`，`StructuredTextOp` 的 `textScaleX == 1f`，文本绘制不创建整页 Bitmap，链接坐标与可见元素使用同一变换。
- **G5 干净构建与产物门禁**：在本地 `/tmp` 隔离源码副本和本地 SDK 下执行 `clean`、字体哈希校验、Core/Bridge JVM 测试、`:app:assembleDebug`、Core/App AndroidTest APK 编译；`--no-build-cache` 且真实退出码 0。产物为 `versionCode=10`、`versionName=0.3.1`，APK 通过 `zipalign -c` 与 `apksigner verify`，内嵌脚本、dist 脚本、交付脚本三者 SHA-256 一致，OTF 与许可证存在。
- **G6 GitHub 同步与交付门禁**：
  - 私有仓 `YDW99/PDF-Blitzkrieg` 只顺序推送本次实际修改的小文本文件；在固定新 main 提交上用独立回读核对远端 blob `sha` 和 `size` 与本地 `git hash-object`/字节数一致。
  - 不改动 117（远端仍为 blob `9176905431945f86e9d444d4e7d5d293671e90ec`、size 158687）、dependabot 分支、`verifier/sync-payload`；不上传 APK、OTF、`local.properties` 或凭据。
  - 公开仓 `YDW99/PDF-Blitzkrieg-Userscript` 只含脚本和 README；脚本先提交，README 后更新为该固定提交的安装链接并回读核验。
  - `/mnt/agents/output/` 下交付新 debug APK 和 `.user.js` 文件并持久化到 artifact 库，校验本地文件哈希与构建产物一致。

## 三、留痕规则

每次运行验收器或关键门禁命令，都把 UTC 时间、实际命令、真实退出码和关键输出追加到 `verifier/runs/<run>.log` 与同名 `.exit`（含失败轮次）。验收器版本通过 `verifier/v3/` 独立目录保存，`verifier/README.md` 只追加索引。
