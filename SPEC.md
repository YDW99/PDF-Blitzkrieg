<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- Copyright (c) 2026 YDW99 -->

# PDF Blitzkrieg v0.4.0-rc.18 可验证规格（SPEC）

适用版本：App `versionName=0.4.0-rc.18`（`versionCode=58`）、油猴脚本 `0.4.0-rc.18`、本地桥期望脚本版本 `0.4.0-rc.18`（四处版本字段同步一致）、**Contract 仅 v4（`supportedVersions=[4]`，v0.4.0-rc.13 新增可选 `fontFamily`/`textDecorationStyle`/`strokeStyle`，rc.16 起安全支持 `mailto:`/`tel:` 链接 action）**。

> **权威优先级与证据边界（必读）**
> 1. 决策优先级：用户本轮直接指令与追加规则 > 《执行进度恢复指南（精简版）》§8 Q1–Q8 拍板 > 《规划 v4》正文。恢复指南与 v4 §8.3 冲突处一律按恢复指南执行（本文 §8 给出逐项覆盖对照）。
> 2. **重建样本声明**：原始 v0.4.0-plan 证据目录（原始 17 个线上采集 JSON、原型 PDF 等）不在本机。本版 `benchmark/v040/` 下的 A1–A7、颜色/层叠探针 `probe-color.html`、分页 bbox 探针与负面集均为**按 v4 文字描述重建**（**非原始证据包重跑**）。报告与 JSON 均带 `"evidenceBasis"` 标记。
> 3. **设备与阅读器边界**：本机无 Android 真机/模拟器（`adb devices` 为空），Robolectric 的 `android.graphics.pdf.PdfDocument` 不能 `startPage`（ADR-001 白名单 `RobolectricPdfSpikeTest` 保留 `@Ignore`）。因此 **G1（v0.3.34 目标真机 PDF 基线）`NOT_RUN`、G5（跨阅读器真机矩阵）`NOT_RUN`、Android 真机 instrumentation `NOT_RUN`**；桌面 Chrome 160 CDP 与桌面 PyMuPDF/PDFBox 回渲染证据**绝不冒充**真机或跨阅读器证据。
> 4. **固定准出结论**：**证据不足，暂不能准出/关单**。`v0.4.0-rc.1` 仅作内部灰度 prerelease 与证据收集载体。

---

## 1. 全集 \(U\)、快照包络 \(\mathcal E\) 与四子集

### 1.1 执行实例与全集

一次网页执行实例 \(P=(D,S,E,\tau)\)：\(D\) 文档与资源图、\(S\) 运行时状态、\(E\) 环境、\(\tau\) 交互历史。渲染函数 \(R(P,t)\) 输出某时刻的帧（合成像素、可访问 DOM/文本、命中链接）。全集 \(U=\{R(P,t)\}\)。对 \(U\) 整体不存在同时满足全部 `E_*` 的单一构造；只能在声明的子集 \(U_X\subseteq U\) 与包络 \(\mathcal E\) 内定义“原样”。

### 1.2 快照包络 \(\mathcal E\)（数学元组与 JSON 字段映射）

\[
\mathcal E = (t_0,\ W\times H,\ \mathrm{DPR},\ \text{滚动策略},\ \text{懒加载遍历},\ \text{动画/过渡策略},\ \text{固定/吸顶策略},\ H_{cap},\ P_{cap},\ \text{停止原因},\ \text{是否冻结})
\]

实现中 `meta.envelope`（Kotlin `SnapshotEnvelope`）与 `meta.createdAt`、切片 `sourceWidth`/`sourceHeight` 共同承载包络；**解析后的契约永远具有非空 `meta.envelope`**（缺省解析补默认值）。精确字段与校验规则（见 `core/.../ContractV4.kt`）：

| JSON 字段 | 类型 / 默认值 | 允许值与硬校验 |
|---|---|---|
| `strategy` | string，`"document"` | `"document"` \| `"viewport-sequence"`（Q3 另设入口） |
| `interactionState` | string，`"visible"` | `"visible"` \| `"expand-all"`（Q4 另设入口） |
| `colorSpace` | string，`"srgb"` | **仅允许 `"srgb"`**；`display-p3`/`icc` 等一律抛 `ContractException` 拒绝 |
| `scrollLazyLoad` | bool，`true` | `strategy="document"` 时必须为 `true`（实际执行滚动懒加载遍历） |
| `lazyReturnToTop` | bool，`true` | `strategy="document"` 时必须为 `true`（遍历后回到顶部） |
| `animationFreeze` | bool，`true` | 动画/过渡冻结策略标记（视觉完备采集注入 `animation-play-state:paused` 并在完成后移除） |
| `stickyMode` | string，`"in-flow"`（document）/ `"viewport"`（viewport-sequence） | `"in-flow"` \| `"viewport"`；`strategy="document"` 必须 `"in-flow"` |
| `fixedMode` | string，`"once-ledger"`（document）/ `"per-viewport"`（viewport-sequence） | `"once-ledger"` \| `"per-viewport"` |
| `hCap` | number，`20000` | 有限浮点，`64 ≤ hCap ≤ 1_000_000`（默认 \(H_{cap}=20000\) CSS px） |
| `pCap` | int，`200` | `1 ≤ pCap ≤ Limits.MAX_PAGES(500)`，采集默认 \(P_{cap}=200\) 页 |
| `finalHeightPx` | number，`0` | 有限数，`0 ≤ finalHeightPx ≤ 2_000_000`，实际捕获的最终源像素高度 |
| `coverageRatio` | number，`1` | `0 ≤ coverageRatio ≤ 1`；语义模式为 \( \min(1,\ \text{finalHeightPx}/\text{文档源高}) \)，视觉完备模式分母取 `totalObservedDocHeight`（采集前与帧采集结束后重测文档高度 `finalDocHeight` 的较大者，防止无限页在采集期间继续追加却谎报覆盖率 1） |
| `stopReason` | string，`"complete"` | `"complete"` \| `"h-cap"` \| `"p-cap"` \| `"viewport-end"` \| `"budget"` \| `"user"` |
| `frozen` | bool，`true` | 声明冻结态标记；非确定页允许不同 `snapshotId`，但必须带包络 |
| `snapshotId` | string，默认构造 `"default"` | 正则 `^[A-Za-z0-9_-]{1,128}$`；由 TS `fingerprintText`（4 路 FNV-1a 32-bit 拼成 32 位十六进制串）生成确定性 ID |

数学元组其余维度的落点：\(t_0\) 记录于 `meta.createdAt`（ISO-8601 采集时间）；\(W\times H\) 与 DPR 在采集入口作用于 `width`/`innerWidth` 与 CDP 截图帧像素比（`sourceWidth` 记录 CSS 源宽，`raster-capture.ts` 以 `frame.width / frame.viewportWidth` 实测像素比切像素）。数学元组与字段映射在此显式声明，不虚称 JSON 中有未实现的字段名。

### 1.3 四个覆盖子集与 `coverageClass` 硬交叉规则

Kotlin `ContractV4Schema.COVERAGE_CLASSES = {"U_sem", "U_ref", "U_ref_sem", "U_cur"}`。v4 的 \(U_{none}\)（DRM 保护平面内部语义、跨域/closed shadow 内部语义、实时/交互过程、无限全量、绝对最终态）不是可声明的 `coverageClass`，只能 **refuse（显式拒绝）或“降级/视觉外观 + `OPAQUE_REGION`/`UNSUPPORTED_INTERACTION`/`CONTENT_TRUNCATED` 显式账本”**。

| 子集 | 定义与可达判据 | `meta` 组合要求（原生校验器强制） |
|---|---|---|
| `U_ref` | 包络内有受信任合成器帧且无 DRM 保护平面的区域；只承诺对**声明参考光栅器/DPI** 的 S1–S3 `E_vis` | 必须同时满足：`captureMode="visual-complete"`、`trustedSurface` 非空且在白名单内、`envelope.snapshotId != "default"`。违反任一条件 `ContractParser.parse` 直接拒绝 |
| `U_sem` | 可访问同源 DOM/open shadow、可读资源；承诺 `E_text`/`E_link`/`E_layout` + 账本，**不承诺像素等价** | 默认语义模式（`structured`）：`captureMode="semantic"`, `coverageClass="U_sem"`。语义模式允许附带 opaque 区域栅格兜底或 underlay/ledger，但不因此改标 `U_ref` |
| `U_ref_sem` | 受信任栅格闭包与可访问语义叠加的交集区域 | 同 `U_ref` 的受信任面与包络门槛，另需语义层字段与账本 |
| `U_cur` | 仅页面内 JS（Tampermonkey + 本地桥），无受信任截图面，只能拿可克隆 origin-clean 内容 | 严格小于 `U_ref`。旧 SVG/foreignObject 整页克隆（`visual.ts`）显式标 `captureMode="visual-clone"`, `coverageClass="U_cur"`；校验器**禁止 `visual-clone` 标 `U_ref`/`U_ref_sem`**，且解析器默认 `coverageClass="U_sem"`（不再因 `layout="visual"` 自动给 `U_ref`） |

`meta.trustedSurface` 允许值（`TRUSTED_SURFACES`）：`""`（默认空）、`"chrome-cdp"`、`"extension-captureVisibleTab"`、`"android-webview"`、`"media-projection"`、`"host-injected"`。任何其他值拒绝。

---

## 2. 等价判据、单位口径与阈值（运行前固定）

### 2.1 像素指标精确公式与 MAD 单位口径

对宽 \(W\)、高 \(H\)、通道数 \(C=3\)（RGB，忽略 alpha 前先 alpha 合成到白底 `#FFFFFF`，见 harness 实现）的对齐图像对 \(A,B\)：

1. **MAD（0–255 尺度）**：
   \[
   \mathrm{MAD}_{255} = \frac{1}{W\cdot H\cdot C}\sum_{p,c} |A_{p,c}-B_{p,c}|
   \]
2. **MAD（[0,1] 归一化尺度）**：\(\mathrm{MAD}_{norm} = \mathrm{MAD}_{255}/255\)。
   - **单位等价关系**：阈值 `MAD ≤ 1/255`（在 [0,1] 尺度，即 `0.003921568627...`）与 `MAD255 ≤ 1.0`（在 [0,255] 尺度）**数学严格等价**。v4 不同段落写 `MAD≤1/255`、`MAD≤1` 与 `MAD=0.0000` 时，本文统一采用 `madNormalized ≤ 1/255`（等价 `mad255 ≤ 1.0`）。v4 历史 `MAD=0.0000` 是保留 4 位小数的展示值；本规格报告 JSON 同时输出 `madNormalized` 与 `mad255`（不四舍五入掩盖小数）。无损 PNG 像素闭包在 1:1 像素映射下 `mad255 ≈ 0`（或仅存在光栅器亚像素差异的极小值），同时满足两种口径。
3. **Δ>8 像素占比（像素级，主判定）**：
   \[
   r_{\Delta>8} = \frac{\#\{\,p \mid \max_{c\in\{R,G,B\}} |A_{p,c}-B_{p,c}| > 8\,\}}{W\cdot H}
   \]
   阈值 `deltaGt8Ratio ≤ 0.001`（即 `≤ 0.1%` 像素）。差值 `> 8` 为严格大于（差值恰等于 8 不计入）。报告同时附 `pixelDiffMean255` 便于核查。
4. **参考光栅器与参考帧序列 `F` 对齐**：独立参考帧序列 `F` 由 Python 在产品采集完全结束并恢复 DOM 后，独立驱动真实滚动视口逐屏执行 CDP `Page.captureScreenshot`（`captureBeyondViewport=False`，`clip` 取当前视口内的客户区 `[scrollX, scrollY, clientWidth, clientHeight]`，文档坐标、无原生滚动条轨道）重拍并按切片源窗口独立拼接。不用单次超大 `captureBeyondViewport=True` `clip` 做长页参考，因为实测（`adv-tall` 12500px）Chromium 合成器在超大超视口表面上会漏画 composited 绝对定位标签子层（与真实视口 MAD=2.10、Δ>8=3.24%；而产品逐视口拼接切片与真实滚动视口 MAD=0.0000）。PDF 页 MediaBox 宽/高取切片像素整数尺寸（`dpi=72` 使 PDFBox `PDFRenderer` 与 PyMuPDF `get_pixmap(dpi=72)` 回渲染输出像素与切片像素 1:1 对齐，避免重采样混淆编码误差与采样误差）。

### 2.2 `E_*` 判据与适用范围

| 判据 | 可执行定义与阈值 | 适用边界 |
|---|---|---|
| `E_vis` | `scope=reference-raster` 的外部回渲染：`madNormalized ≤ 1/255` 且 `deltaGt8Ratio ≤ 0.001`；空白/近黑 fallback 被接受数 = 0 | **仅对声明的参考光栅器/DPI 成立**；不等于跨阅读器一致（M13/G5）。JPEG q85 有损档必须实测并如实报告是否达标，且契约 `losses` 带 `LOSSY_ENCODING` |
| `E_text` | 可访问 DOM 可见文本节点召回 `textNodeRecall ≥ 0.995`（或把未召回区域逐项标 `OPAQUE_TEXT`/`OPAQUE_REGION`/`UNSUPPORTED_TEXT`）；PDF 提取文本 `U+FFFD` 计数 = 0 | 只承诺可访问 DOM/open shadow 文本；跨域 iframe、closed shadow、Canvas/WebGL 内文字标 `OPAQUE_*`，绝不冒称可搜 |
| `E_link` | 可见安全可访问 `<a href>` 映射链接覆盖 `linkCoverage ≥ 0.99` **或逐条账本**（`LINK_SKIPPED` 带 `bbox/count/reason/mechanism=M12`）；sliver（宽 <2pt 或高 <3pt）与越界注解 = 0；内部锚点为 GoTo | 可访问 DOM 链接；Canvas 绘制热区不可恢复语义链接（外观在栅格保留） |
| `E_layout` | 常规切片统一仿射缩放 \(s = W_{content,pt}/W_{source,px}\)（INV-4，**禁止逐片任意 `min(w,h)` 压扁**；仅外部传入 `sourceHeight*s > contentHeight` 的超高切片按 `contentHeight/sourceHeight` 整体等比缩小防裁底，生产端切片规划保证 `slice.height*s <= contentHeight`）；placed text 跨切片 bbox 数 `textBboxCrossings = 0`（与 `linesCut` 受保护区间告警分开统计）；空白页 = 0；强制切 100% `FORCED_SPLIT` | 单页 PDF 高 `≤ 13999.5pt < 14400pt` 硬顶（PDF 物理上限 14400pt） |
| `E_asset` | 图片/图标/资源或 1:1 保留，或写入 `losses`（如 `IMAGE_RESOURCE_SKIPPED`）；无黑块当成功 | 图片加载失败不再只给聚合 warning，契约 `losses` 同步记账 |
| `E_ledger` | **0 静默**：每个未达等价的可见区域要么被捕获、要么有显式 `losses` 条目（`code/count/mechanism/reason` + region bbox 或白名单文档级 code），要么整次拒绝 fail-closed | **任何模式硬性要求**；空 `losses` 时也必须 `meta.envelope` 完整且 `attestation` 不伪造像素 PASS |

### 2.3 E / R / I 可消除性定义

- **E（可消除）**：在声明子集与包络内存在确定性变换使该失真在测量分辨率/阈值内为 0（例如：静默 iframe 不告警、截断不报、层叠 rect/text 顺序不一致、统一仿射缩放、整数步进、sRGB 精确解析）。
- **R（可降低/缓解）**：不能对全集消除，但能在声明子集/包络内降到阈值内（例如：语义模式字体替代字宽、局部装饰栅格、组透明度的近似替代表达）。
- **I（原理不可避免）**：结构性边界无法消除，只能用包络/参考查看器声明或 `L2` 账本界定（例如：跨域/closed shadow 内部语义隔离、DRM 保护平面黑除、无最终态页面的选帧、跨查看器渲染差异）。

### 2.4 v4 §5.4 阈值总表（本版目标/验收口径）

| 机制 | 指标 | v0.4.0 目标/阈值 | 本机证据状态说明 |
|---|---|---|---|
| M0 | 冻结态两次采集哈希一致 | 冻结样本 100%；动态页允许不同 `snapshotId` 但必带包络 | TS 单测 + A5 重建实测（契约内容指纹 `computeContentFingerprint`） |
| M1 | 语义不可达区域静默丢失数 | **0**；全部进 `OPAQUE_REGION`/`OPAQUE_TEXT`/`CAPTURE_*` 账本 | A1/负面集重建实测账本与 DOM 盒对账 |
| M2 | 动态/无限页截断告警 | **100%**；`adv-infinite` 必带 `CONTENT_TRUNCATED` + 覆盖率 | A6 重建实测 |
| M3 | 绘制状态进契约或账本比例 | 探针字段覆盖 **100%**（opacity/z-order/text 样式或显式栅格+账本）；`U_sem` 节点召回 ≥99.5%（对账时） | `probe-color`、A2 与 jsdom/Robolectric 测试 |
| M4 | 被接受的空白/黑图 fallback 数 | **0** | 像素 alpha/方差检测（判据见 §5.4）；A3/A4 实测 |
| M5 | 预算/截断记账率、单页上限 | 100% 入账；单页 `≤13999.5pt`（硬顶 <14400pt） | A6/A7 实测 + PDF 页盒审计 |
| M6 | 文本 bbox 跨切片、误切、空白页、强制切账本 | 文本 bbox 跨切片 **0**；空白页 **0**；强制切 100% `FORCED_SPLIT` | 分页探针 + A7 切片账本 |
| M7 | 层叠一致率、仿射缩放误差 | `.stack` rect/text 顺序一致 **100%**（或整区栅格+账本）；仿射映射误差 ≤0.01px | `probe-color` `.stack` 实测 |
| M8 | 字宽代理偏差、整数步进 | 语义代理指标仅作参考或逐段 `FONT_SUBSTITUTED` 账本；不拿字宽冒充像素等价 | 桌面 PDFBox harness 用 OTF/Skia 边界声明；真机 PDF 字宽 G1 `NOT_RUN` |
| M9 | sRGB 探针、元素 alpha、组 opacity/blend、广色域 | sRGB 探针 **6/6**（6 项定义见 §6.3 末表）；元素 alpha 保留；组 opacity/blend 有 `opacity` 图形状态或栅格+账本 **100%**；广色域标 L2 | `probe-color` Chrome 160 实测 |
| M10 | 视觉回渲染 MAD、Δ>8 | `U_ref`：`madNormalized ≤ 1/255`、`Δ>8 ≤ 0.001`；空白接受 **0** | 桌面 Chrome CDP + PyMuPDF/PDFBox 双光栅器实测（非真机） |
| M11 | 文本提取 U+FFFD、竖排/不可读文字 | 替换字符 **0**；竖排/栅格内文字显式 `UNSUPPORTED_TEXT`/`OPAQUE_TEXT` | PDF 文本审计（harness 文字层） |
| M12 | 链接覆盖、sliver、逐条账本 | ≥99% 或逐条 `LINK_SKIPPED` 账本；sliver/越界 **0** | `collectStructuredLinks.skippedItems` + PDF 注解审计 |
| M13 | 参考查看器 vs 跨查看器 | 只对齐参考渲染器；跨查看器抽检记录差异 | 本机跑 PyMuPDF 与 PDFBox `PDFRenderer` 两个桌面光栅器交叉记录；**跨阅读器真机矩阵 G5 `NOT_RUN`** |

---

## 3. 架构不变量 I1–I8 与保真不变量 INV-1..8

架构不变量 **I1–I8**（v4 §4.3 保留，按 §4.2 澄清范围）：I1 栅格闭包（限定 S1–S3 像素保持）；I2 枚举+账本完备（“元素”升级为含 opacity/层叠/文本样式的显示列表条目或账本）；I3 Fail-closed/空白检测；I4 快照包络不可省；I5 自验证 Attestation；I6 分页与物理上限；I7 模式选择不是二选一（按用户 Q1 拍板：**双入口并存 + 自动检测提示 + 用户自选**，不由系统替用户二选一）；I8 不可达即声明（`OPAQUE_REGION`）。

保真不变量 **INV-1..8** 与 INV↔I 映射（沿用 v4 附录 B）：

| 不变量 | 规则 | 对应 I / 代码强制点 |
|---|---|---|
| INV-1 参照固定 | 输出必带包络 ℰ；同一冻结态两次采集契约内容指纹/像素一致；不同时刻不同 `snapshotId` 不叫 bug | I4（`meta.envelope` 必填校验、`computeContentFingerprint` 确定性序列化哈希、A5 测试） |
| INV-2 观察完整 | 声明可访问域内每个可见文本/链接/媒体/区域被观察或进账本，禁止静默丢失 | I2/I8（iframe `closest` bug 修复、`OPAQUE_*` 账本、`LINK_SKIPPED` 逐条 bbox） |
| INV-3 编码保真 | 无损默认；受控有损参数必须声明并计入 `E_vis`；不达标不标 PASS | I1/I5（默认 `imageFormat:"png"`；q85 写 `LOSSY_ENCODING` 账本并实测 MAD；`validateAttestation` 阈值硬门禁） |
| INV-4 几何统一 | CSS px→pt 单一仿射 scale；切页边界由声明策略决定 | I6（`PreparedPage.structuredTransform` 对满足 `sourceHeight*(contentWidth/sourceWidth) <= contentHeight` 的常规切片固定 `scale = contentWidth/sourceWidth`，移除逐片任意压扁；历史/外部超高 `Block.Layout` 兜底按 `minOf(contentWidth/sourceWidth, contentHeight/sourceHeight)` 整体等比缩小放入，不静默裁底，绘制与链接/表单/书签共用同一仿射变换；生产端切片规划保证 `slice.height * scale <= contentHeight`） |
| INV-5 文字可追溯 | 文本保留 `letterSpacing`/`textTransform`/`writingMode`/`opacity` 或记降级标记，不一边替代一边宣称字形一致 | I2/I8（`LayoutElement.Text` v4 字段 + 边界校验 + `UNSUPPORTED_TEXT` 账本） |
| INV-6 绘制状态整体性 | 组 opacity/blend/复杂效果作为 `opacity` 或局部栅格+账本，不拆成不透明裸色块 | I1/I2（`record()` 统一组 opacity 字段；`mix-blend-mode` 局部装饰栅格 + `BLEND_RASTERIZED` bbox 账本） |
| INV-7 边界可审计 | 截断/强制切/空白降级/跨域/DRM 带 `code/bbox/count/reason/mechanism` | I2/I5/I6（`LossEntry` 校验、`DOCUMENT_SCOPE_LOSS_CODES` 白名单外强制 bbox、reason 单行防日志注入） |
| INV-8 查看器声明 | “原样”指标相对声明参考光栅器/DPI；跨查看器只承诺容差与抽检矩阵 | I5/T8（`attestation.scope` 区分 `contract-geometry` 与 `reference-raster`，G5 `NOT_RUN`） |

---

## 4. M0–M13 机制码与 F1–F8 / T1–T9 映射

机制码沿用 v4 §3.2（代码 `LossEntry.mechanism` 校验正则 `^M([0-9]|1[0-3])$`）：

| 机制码 | 名称（因） | 典型 `losses.code` 示例 |
|---|---|---|
| M0 | 参照与快照不确定 | `SNAPSHOT_NON_DETERMINISTIC`（文档级） |
| M1 | 访问与隔离边界（跨域 iframe、closed shadow、污染 Canvas、CORS、DRM） | `OPAQUE_REGION`、`OPAQUE_TEXT`、`MODE_SEMANTIC_LIMIT` |
| M2 | 时序与动态状态（水合、懒加载、轮播、动画、无限滚动状态） | `INTERACTION_LIMIT_DOC`（可见态策略）、滚动/冻结策略说明 |
| M3 | 观察模型的选择性投影（未建模字段/交互逻辑） | `MODE_FALLBACK_EXPLICIT`、`UNSUPPORTED_INTERACTION` |
| M4 | 像素获取与合成器私有状态（WebGL drawing buffer、克隆空白、图片失败） | `FALLBACK_BLANK_REJECTED`、`IMAGE_RESOURCE_SKIPPED` |
| M5 | 预算与截断（H_cap、P_cap、元素/图标/44MiB/页数预算） | `CONTENT_TRUNCATED`、`PAGE_BUDGET_REACHED` |
| M6 | 连续流→离散页（切点、强制切、受保护区间） | `FORCED_SPLIT`、`PROTECTED_SPAN_CUT`、`TEXT_BBOX_CROSSING` |
| M7 | 几何与层叠合成（fixed/sticky 策略、几何映射） | `ENVELOPE_POLICY_APPLIED`（fixed 转文档内只留一份） |
| M8 | 字体与字形再现（字重/字距/大小写 text-transform） | `UNSUPPORTED_TEXT`（不支持 text-transform 或字距超限截断） |
| M9 | 颜色、透明、混合与色彩管理（sRGB/广色域/blend） | `WIDE_GAMUT_L2`、`BLEND_RASTERIZED` |
| M10 | 矢量/栅格与复杂绘制（栅格/有损编码） | `LOSSY_ENCODING` |
| M11 | 文本语义、定位与提取（竖排/复杂脚本/栅格内文字） | `UNSUPPORTED_TEXT`（竖排 writing-mode 横向近似） |
| M12 | 链接/注释（URI 清洗、链接片段与目标跳过） | `LINK_SKIPPED`（带 bbox）、`PAGE_BUDGET_REACHED`（链接预算截断，文档级） |
| M13 | 查看器呈现（跨查看器差异，记录于 `attestation.notes` / 报告而非伪造已修复） | 外部渲染审计报告记录 |

F1–F8 分诊标签（`LossEntry.category` 可空，取值 `F1..F8`）：`F1` 访问隔离（M1）、`F2` 合成器私有/GPU（M4）、`F3` 非终止/非确定（M0、M2）、`F4` 无界/物理上限（M5、M6）、`F5` CSS 白名单（M3、M7、M9、M10）、`F6` 字体/文本语义（M8、M11）、`F7` 阅读器差异（M13）、`F8` 账本/静默丢失（跨 M1–M6、M12）。T1–T9 映射（沿用 v4）：T1/T2→M0/M2；T3→M1；T4→M3/M10；T5→M2/M10；T6→M6/M5；T7→M8/M11；T8→M13；T9→M5/M10。

---

## 5. Contract v4 与 Schema

### 5.1 版本与 JSON 类型硬规则（Q6）

- `ContractParser.SUPPORTED_VERSIONS = setOf(4)`，`SUPPORTED_VERSIONS` 只含 4。
- 顶层 `contract` 必须为 `"pdf-blitzkrieg/page-content"`。`version` **缺失、null、字符串（如 `"4"`/`"2"`）、浮点（`4.5`）、布尔** 均抛 `ContractException`（HTTP **400**），**绝不**当成版本不支持 415。
- 整数版本 `1`、`2`、`3` 及任何其他非 4 整数抛 `UnsupportedContractVersion`（HTTP **415**，body `code="UNSUPPORTED_CONTRACT_VERSION"`、`supportedVersions=[4]`、`upgradeRequired=true`），消息同时含英文 `upgrade` 与中文“请升级 App 与油猴脚本至 v0.4.0 及以上以支持 Contract v4”。直接调用 `validateContract`/`validateContractLinks`/`validateBlock` 同样先查版本。
- **不写任何 v1/v2/v3 兼容解析分支或“旧版兼容通过”测试**；原旧版专属测试已迁移为“v4 正例 + 旧整数版本拒绝并提示升级 + 非整数类型 400”。
- 所有结构化 JSON 字段严格类型：字符串字段非字符串抛 `ContractException`（不隐式 `toString`），布尔字段非布尔抛错，数值字段非有限或越界抛错；解析器捕获 `org.json.JSONException` 统一包装为 `ContractException`。

### 5.2 `meta` 与顶层扩展字段

| 字段 | 默认与规则 |
|---|---|
| `meta.title` | 去空白后非空则截到 300 字符，空则 `"Untitled"` |
| `meta.sourceUrl` | 仅允许 `""` 或干净 `http://`/`https://` URL：绝对地址、host 非空、**无 `userInfo`**、端口合法、长度 ≤8192、无空格/C0 控制字符/DEL。`file:`、`javascript:`、`content:`、`intent:`、`about:`、`data:`、`ftp:` 均拒绝；TS 生产侧用 `safeSourceUrl` 对非 http(s) 来源主动省略为 `""` 并给 warning |
| `meta.layout` | 自由短标签，生产值为 `"structured"`、`"visual-complete"`、`"article"`、兼容内部克隆 `"visual"` |
| `meta.captureMode` | `CAPTURE_MODES = {"semantic", "visual-complete", "article", "visual-clone"}`，默认 `"semantic"`（`layout="article"` 默认 `"article"`） |
| `meta.coverageClass` | `{"U_sem","U_ref","U_ref_sem","U_cur"}`，默认 `"U_sem"` |
| `meta.trustedSurface` | 见 §1.3；`U_ref`/`U_ref_sem`/`visual-complete` 硬交叉校验 |
| `meta.risk`（`ModeRiskRecord`） | 字段：`riskFeatures: string[]`（≤64 项、无重复、每项 `^[a-z0-9-]{1,64}$`）、`promptShown: bool`（默认 false）、`selectedMode` ∈ `{"semantic","visual-complete","article"}`、`choiceSource` ∈ `{"user","explicit-menu","default-no-risk","benchmark-explicit"}`、`limitationsPresented: bool`、`semanticLimitCodes: string[]`（≤50 项，每项符合 loss code 格式）。**反静默硬规则**：`riskFeatures` 非空时必须 `promptShown=true`、`choiceSource != "default-no-risk"`；若 `selectedMode=="semantic"` 还必须 `limitationsPresented=true`。即“检测到风险未提示”“把风险默认静默给语义”“选语义却没展示限制”三种契约**在 App 原生校验层直接拒绝**，不只靠脚本自觉 |
| `pages` | 长度 `1..Limits.MAX_PAGES(500)`；页内 `blocks` 与全局块预算遵循 `Limits` |
| `resources` | `{ "img://...": { "mime": "image/png"\|"image/jpeg"\|"image/webp", "data": "<base64>" } }`；解码前 `precheckBase64ImageSize` 精确预检 **≤ 5 MiB**（超 1 字节即 `ImageLimitException` → HTTP 413，不先分配大 byte 数组） |

### 5.3 显示列表 v2 元素与块扩展字段

`Block.Layout`（`type="layout"`）字段：`sourceWidth`、`sourceHeight`（源 CSS px，正有限）、`elements[]`（有序绘制列表）、`links[]`、`destinations[]`、v4 新增 **`headings[]`** 与 **`formFields[]`**（每个 `Block.Layout` 以及同一 `PageContent` 下所有 `Block.Layout` 跨块累计的 `headings` 总数、`formFields` 总数均各有每页 `200` 上限，全局另有 `2_000` 预算上限；超页级累计上限抛 `ContractException`）。

`LayoutElement` v4 新增字段（解析与 `validateLayout` 双侧一致）：

| 元素 | v4 字段 | 校验与渲染语义 |
|---|---|---|
| `Text` | `opacity`（默认 `1`）、`letterSpacing`（默认 `0`）、`textTransform`（默认 `""`）、`writingMode`（默认 `"horizontal-tb"`）、`underlayText`（默认 `false`）；rc.13 新增可选 `fontFamily`（默认 `""`，允许 `""`/`serif`/`sans-serif`/`monospace`，空=默认 sans）、`textDecorationStyle`（默认 `""`，允许 `""`/`solid`/`dotted`/`dashed`/`double`，空=solid） | `opacity` 有限且 `0≤opacity≤1`，与 `color` 的 `#AARRGGBB` 元素 alpha 相乘（`paint.alpha = Color.alpha(color) * opacity`），互不回读 `getColor` 高 8 位也不重复乘 rgba；`letterSpacing` 单位源 CSS px，`\|letterSpacing\| ≤ 100`，App `Paint.letterSpacing = letterSpacing / fontSize`（em）并在 `exactGlyphAdvances` 测量 advance 时加 `letterSpacing*textSize` 显式跟踪（测量用 Paint 显式重建字段，不依赖 `Paint(paint)` 拷贝构造器在阴影框架下丢字段）；`textTransform ∈ {"", "none", "uppercase", "lowercase", "capitalize"}`（采集端已应用到输出 `text`）；`writingMode ∈ {"horizontal-tb","vertical-rl","vertical-lr"}`（`vertical-*` 同时写 `UNSUPPORTED_TEXT` bbox 账本声明横向近似）；`underlayText=true` 在 `PagePreparer` 中**先于栅格 Image 绘制**（文字在 PDF 内容流中可搜索提取，像素被不透明 PNG 覆盖保持纯栅格） |
| `Image` | `opacity`（默认 `1`）；`role` 新增 `"raster"` | `role ∈ {"image","icon","fallback","raster"}`，`fit ∈ {"fill","cover","contain"}`；`opacity ∈ [0,1]` 乘到位图绘制 paint alpha；`role="raster"` 表示受信任整页栅格切片帧 |
| `Rect` | `opacity`（默认 `1`）；rc.13 新增可选 `strokeStyle`（默认 `""`，允许 `""`/`solid`/`dotted`/`dashed`/`double`，空=solid） | `opacity ∈ [0,1]`，fill/stroke paint alpha 均乘 `element.opacity` |

`LayoutHeading`：`{ "level": 1..6, "text": "<非空单行 ≤300 字符，无控制字符/CR/LF>", "y": "<0 ≤ y ≤ sourceHeight>" }`。App 端 `PagePreparer` 把块标题/布局标题映射到 `PreparedOutline`（与可见元素同一 `structuredTransform`），经 `PdfSemanticPostProcessor` 用 `PDDocumentOutline` 栈式层级（level 栈找父节点）+ `PDPageFitWidthDestination` 写 PDF 书签并设置 `PageMode=UseOutlines`。书签标题截断到 300 码元时统一走代理对安全截断 `truncateUtf16Safe`（若第 300 个码元是高代理项且后接低代理项则回退一个码元，绝不切断 emoji 等代理对导致 PDFBox 编码出孤立代理项与 `Outline entry mismatch`）。默认调用路径（`GenerationOptions.linkContext` 为 `null`）进入标题/链接/表单后处理时会自动解析内部上下文并在私有临时工作目录执行后处理、完成后清理，不再因缺 `linkContext` 在渲染后才抛错。

`LayoutFormField`：`{ "name": "^[A-Za-z0-9_.:-]{1,128}$", "fieldType": "text"|"checkbox"|"radio"|"dropdown", "value": string(≤2000，无 C0/DEL), "options"?: string[](≤200 项，每项非空≤500字符且无 <0x20 控制字符与 DEL 0x7f), "rect": SourceRect(通过 validateSourceRect 落在切片内且宽高>0), "label"?: string(≤500 单行可空) }`。交叉校验：`checkbox.value ∈ {"true","false"}`；`radio.options` 非空且全为 `^[A-Za-z0-9_.-]{1,64}$` token、**不得包含 PDF 保留外观状态名 `"Off"`** 且 `value ∈ options`；`dropdown` 在 `options` 非空时 `value ∈ options`，且 **`options` 为空列表时 `value` 必须为空**（非空 `value` 配空 `options` 抛 `ContractException`，生产端 `collectLayoutFormFields` 对无 `<option>` 却带非空值的 select 改记 `UNSUPPORTED_INTERACTION` 而不产出非法 dropdown，避免无 `/Opt` 却有 `/V` 的非法 PDF 字段；多选 `select[multiple]` 同样不导出单值 dropdown，归入 `UNSUPPORTED_INTERACTION` 并保留视觉外观）。`options` 含 `0x7f`（DEL）同样拒绝。PDF 后处理写 AcroForm `partialName` 前先做安全字符映射（非 ASCII/Unicode 字母数字及 `_` 的字符如 `.`、`:`、`#` 统一映射为 `_`，防止 `.` 触发 PDF 字段层级拆分或被 pdfbox-android 拒绝），再追加 `__2` 去重并代理对安全截断到 ≤120 码元。

`links` 与 `destinations`：沿用严格几何与目标闭包校验（全局/单页 link、fragment、destination 预算在 `Limits`）；URI action 仅 `http`/`https`、绝对 host、无 `userInfo`、长度 ≤8192、无空白与控制字符（非法百分号由 TS `toNativeUri` 百分号编码），`goto` 的 `destinationId` 匹配 `^[A-Za-z0-9._:-]{1,128}$` 且目标必须存在且全局唯一。

### 5.4 损失账本 `LossEntry`（`losses[]`）JSON 规则

结构：`{ code, count, bbox?, mechanism, reason, severity?, sliceIndex?, category? }`。

- `code`：正则 `^[A-Z][A-Z0-9_]{2,63}$`。
- `mechanism`：正则 `^M([0-9]|1[0-3])$`（M0–M13）。
- `count`：整数 `1..10_000_000`；单契约总 `count` 和 `≤ 50_000_000`。`losses.length ≤ Limits.MAX_LOSS_ENTRIES = 10_000`（TS `finalizeLosses` 超限时把超出部分聚合进一条 `PAGE_BUDGET_REACHED` 文档级条目，**总丢失计数守恒**）。
- `reason`：必填非空单行字符串，长度 `≤ 500`，**拒绝 `\n`/`\r` 与 C0/DEL 控制字符**（日志注入防护；Tab 允许但不含换行）；TS `makeLoss`/`cleanSingleLine` 生成时主动清洗换行与控制字符。
- `severity`：`info` | `warn`（默认）| `degraded` | `opaque` | `refused`；`category` 可空，非空须 `F1..F8`；`sliceIndex` 可空，非空 `≥0`。
- `bbox`：`{ x, y, width, height }`，有限、`width > 0`、`height > 0`、各值 `|v| ≤ 2_000_000`。`bbox` 为空的**唯一条件**是 `code` 属于文档级白名单 `DOCUMENT_SCOPE_LOSS_CODES`：
  `CONTENT_TRUNCATED`, `SNAPSHOT_NON_DETERMINISTIC`, `MODE_SEMANTIC_LIMIT`, `WIDE_GAMUT_L2`, `MODE_FALLBACK_EXPLICIT`, `BUDGET_IMAGE_BYTES`, `ENVELOPE_POLICY_APPLIED`, `INTERACTION_LIMIT_DOC`, `MODE_CAPTURE_FAILED`, `PAGE_BUDGET_REACHED`, `LOSSY_ENCODING`, `IMAGE_RESOURCE_SKIPPED`。
  所有区域级 code（`OPAQUE_REGION`、`OPAQUE_TEXT`、`UNSUPPORTED_TEXT`、`UNSUPPORTED_INTERACTION`、`FALLBACK_BLANK_REJECTED`、`LINK_SKIPPED`、`BLEND_RASTERIZED`、`FORCED_SPLIT`、`PROTECTED_SPAN_CUT`、`TEXT_BBOX_CROSSING`、`BLANK_PAGE`）**必须带 bbox**。
- 本版采集侧实际产生的区域级 code 与机制对应：
  - `OPAQUE_REGION`（M1，severity `opaque`）：跨域/嵌入 `IFRAME/OBJECT/EMBED` 区域、疑似 closed shadow 自定义元素。
  - `OPAQUE_TEXT`（M1，`opaque`）：`CANVAS` 内部文字像素不可由 DOM 枚举（不冒称可搜）。
  - `FALLBACK_BLANK_REJECTED`（M4，`degraded`）：局部 fallback 解码后像素判为空白/近黑而**被拒绝接受**（同时从输出图元与资源中移除，`failedRefs` 过滤）。判据提前固定为 `meanAlpha < 6`（近全透明空白）或 `(meanLuma < 12 and stdLuma < 12)`（近黑低方差；**亮度先把 RGBA alpha 合成到白底 `#FFFFFF` 再算**，否则透明底黑图标 RGB 全为 0 会被误判成零方差黑帧——该真实缺陷由 `run_fixture.py` 抓出并已修复、补单测）；解码能力不可用的极简测试环境不臆造像素判定（返回未检出）。
  - `BLEND_RASTERIZED`（M9，`degraded`）：`mix-blend-mode != normal` 的装饰层改走局部装饰栅格并记账。
  - `UNSUPPORTED_TEXT`（M8/M11，`warn`）：不支持的 `text-transform`、超界 `letter-spacing` 截断、`vertical-*` 竖排横向近似（均保留可选文本并显式记账）。
  - `UNSUPPORTED_INTERACTION`（M3，`warn`）：密码（不导出值）、radio 单选组、文件选择、按钮/提交、range/color/date 等未纳入 AcroForm 子集的控件，以及被祖先 `overflow` 裁剪后完全不可见的表单控件（不导出字段、也不进入栅格文字遮蔽候选或残留静态控件文字；部分可见只导出可见交集矩形，`#160`），均带正宽高的控件 bbox（详见 §7 成本评估）。
  - `LINK_SKIPPED`（M12，`warn`）：前 2000 条（`maxSkippedLinkDetails` 默认值，测试可注入小值）给逐条 `bbox` + 原因明细；超出 2000 的剩余跳过项由一条带非空文档区域 bbox 的 summary `LINK_SKIPPED`（`count = overflowSkippedCount`，reason 标明 Summary）汇总入账，`collectedLinks.skipped` 总数守恒只计一次、`linkCoverage` 不虚高。另外 `y > finalHeight`（截断高度之外）的 `destinations` 不输出，指向这些已过滤目标的 `goto` 链接也剔除并记带片段 bbox 的 `LINK_SKIPPED`，保证 `goto` 目标闭包与 `linkCoverage` 真实。
  - `FORCED_SPLIT`（M6，`warn`）：切片规划在文本避让/防切区间无法放下整页（超出 `idealHeight = contentHeight / scale` 等约束）而提前切或硬切的位置，附 `sliceIndex` 与切点位置 bbox（`bbox.y` 为实际切点，不是切片起点）。
  - `BLANK_PAGE`（M6，`warn`，rc.18 新增）：切片规划/计数阶段识别为空白的页面提前记账，而不是等最终 PDF 回渲染才发现。每条明细恒带正宽高 bbox（页面框，`width>0`、`height>0`），逐条明细上限 2000（超出部分聚合为一条带页面区域 bbox 的 summary `BLANK_PAGE`，`count=overflowBlankPageCount`）；空白页计数与 `attestation.blankPages` 及总损失计数守恒（`blankPages` 为整数 `≥0`）。**注意：该记账只如实标记空白，不删除空白页本体**（空白页本体仍会被生成，彻底消除需 OP-2.2 原生页面对齐/后处理，本轮不承诺）。
- 其他采集端防丢与预算规则（审查修复批次固化）：
  - **弹性超页分页规划（`structured.ts` `planStructuredSlices`，恢复并激进优化弹性超页）**：普通切片基准理想高 `sliceIdealHeight`：先算 `idealHeight = width × (contentRatio || 746/499)`（默认 `746/499 ≈ 1.495`），再取 `sliceIdealHeight = max(1, floor((idealHeight - 0.5) × 1000) / 1000)`（rc.18 核实：`-0.5` 是给 Float32 转换与 pt/CSS 取整留的底部边距，向下取三位小数；旧文档的 `width*contentRatio - 0.01` 为过时写法，代码并无 `-0.01` 项），允许在避免切开卡片/文本行时使用**弹性超页**——普通弹性上限 `idealHeight × (1 + elasticOverflowRatio)`（默认 **+40%**，即 `1.40×`），完成底部落在窗口内的大卡片（高度 ≥ `0.35×idealHeight` 且切点恰为该卡底边）时弹性上限放宽到 `cardElasticOverflowRatio`（默认 **+45%**，硬顶 `MAX_ELASTIC_SLICE_RATIO = 1.45`）。原生 `PreparedPage.kt` `structuredTransform` 采用 `scale = min(contentWidth / sourceWidth, contentHeight / sourceHeight)`：超高弹性切片整页统一等比缩小（不裁底、不变形，文字/链接/表单域/大纲共用同一 transform 同步缩放，水平居中）。规划器采用**分层有界宽度动态规划（beam DP，`MAX_FRONTIER=48`、`BRANCH_LIMIT=10`）**在候选切点全局选路，而不是逐页贪心：Pass 1 **硬禁切受保护文本行**（合并区间只合并真实重叠 `span.top < last.bottom - 1e-6`，精确行底边界不被误判为切行），在全局成本（页填充偏离 + 卡片切分罚分 + 页数惩罚）下选最优解；仅当 Pass 1 因 `pCap` 或巨型不可断区间无法覆盖到文档末尾时运行 Pass 2 应急兜底（切行切片高度仍封顶 `idealHeight`，按 `rawSpans` 精确记 `linesCut` 并逐切点记 `FORCED_SPLIT`）。短/原子卡片切分重罚（600/span），高非原子卡片轻罚（8/span），目标最低填充率 `minFillRatio` 默认 **0.78**（欠填充罚权重 4.6 高于弹性罚权重 2.6，鼓励排满减少留白），内部填充率 <0.45 的碎页直接拒绝；支持末页弹性合并（小尾巴并成一页而非两个半空页）。性能保证：`sorted` 候选二分 + 均匀抽样窗口 + 预计算 `mergedTops` 二分切行判定，3,000,000px / 30,000 spans / `maxPages=200` 压力单测 <1000ms（本机实测约 0.35s）。所有输出仍满足连续不重叠、`slices.length <= pCap`，受 `hCap`/`pCap` 截断时如实写 `CONTENT_TRUNCATED`、`stopReason="h-cap"|"p-cap"` 与 `coverageRatio`。
  - **采集宽度 `capturePageWidth` 与滚动壳横向展开（`v0.4.0-rc.5` 修复）**：内部 App 页面级滚动壳（`isPageScrollContainer`）被 `expandScrollContainers` 钉宽展开时，钉宽取 `max(可见盒宽, (clientLeft + scrollWidth) × layoutScale.x)` 且展开样式 `overflow-x: visible`（纵向仍 `overflow-y: visible; height: auto`），避免把内部横向溢出锁死在原盒宽；`capturePageWidth` 在展开回调内遍历的壳集合为原生可展开壳 ∪ 已钉壳（`[data-pdf-blitzkrieg-expand="pin"]`），取 `max(viewport, root/body scrollWidth×scale, 各壳 left + max(clientLeft+scrollWidth 换算宽, box.width))`，防止展开后宽度回落到视口而裁掉右侧定宽列（携程桌面首页 `sourceWidth` 从错误的 1070 恢复为完整 1193，右边界 1175 全保留）。单页累计 `headings`/`formFields` 各 ≤200（跨块累计，全局 ≤2000），超出省略并记 `PAGE_BUDGET_REACHED`。
  - **透明模块与图片防跨页（`v0.4.0-rc.6` 新增）**：`collectCardKeepSpans` 新增 Leg 10——透明模块容器（无背景填充/边框/阴影/圆角/背景图，宽 ≥18% 画布、高 44px–0.85 页高、含近顶部短标题子块且其后有正文/链接/媒体兄弟块，总文本 4–1500 字）生成 `atomic: true` keep span，避免如携程「企业商旅」这类无卡片 chrome 的模块在标题与正文之间被切页；Leg 11——独立可见 `img/video/canvas`（≥24×24px 且高度 ≤0.85 页高）若未被既有卡片/模块 span 覆盖则追加 `atomic: true` span，防止图片被拦腰切断。二者均为软保护 span，规划器切分时重罚（短/原子 span 600）但页面容量不足时仍可应急切分。
  - **纯线性渐变矢量色带（`v0.4.0-rc.6` 新增）**：`parsePureLinearGradient` / `linearGradientRects` 解析 `getComputedStyle` 的单一纯 `linear-gradient(...)`（支持 `to <side/corner>`、`deg/rad/grad/turn` 与默认 180°，stops 支持 `%`/`px`/`calc(100% ± Npx)` 及缺省位置均匀分布，按 sRGB 预乘 alpha 插值），以矢量 `rect` 输出轴向精确色带（上限 64 段）或斜向有界色块网格（≤144 格），并做圆角与祖先可见盒裁剪；不再走 `addFallback` 的 SVG 克隆位图。多层渐变、`url()`、radial/repeating、`clip-path`/`mask-image`、`mix-blend-mode` 及显式 `background-size`（非 `auto`/`100% 100%`）仍保持原 fallback；`html`/`body` 背景图路径不变。
  - **「酒店推荐」3 卡说明（`v0.4.0-rc.6`，不改代码）**：`https://www.ctrip.com/` 的 `#platformAdvertStairs` 轮播当前帧源站仅 3 个 `li.pas_item_7-Jyt` 为 `visibility: visible`，第 4–6 张源站自身为 `pas_hidden_EArZH`/`visibility: hidden`；采集器按可见性过滤后输出 3 张卡与源站当前帧一致，属忠实采集，不做伪造补齐。
  - **多层纯线性渐变与分页候选池保边（`v0.4.0-rc.7` 新增）**：`linearGradientRects` 支持最多 8 层纯 `linear-gradient(...)`（出现 `url()`/radial/repeating 即回退位图），逐层依据 `background-clip`（border-box/padding-box/content-box）按边框/内边距内缩绘制盒并校验 `backgroundSize`/`backgroundPosition`/`backgroundBlendMode`；纯色层合并为单个圆角 rect，半透明层保留 `#AARRGGBB`，按 CSS 底→顶顺序输出。`collectPoolCandidates` 额外把窗口内软 keep-span 边界（>32 时取理想高附近 ±12 与均匀抽样）加入候选池，避免密集文本行底边把卡片/模块边界挤出 ±12 邻域导致整模块后移或空白页尾。
  - **动画 clip-path / 折叠 details / 细线元素（`v0.4.0-rc.8` 新增）**：`clipPathIsFullRect` 仅将顶点覆盖四角的全矩形 `polygon(...)`（含 `0px`/`0%`/`100%` 与重复点）及 `inset(0)` 视为无裁剪，避免按钮/图标被误判 complex 后位图 fallback 被 W4/M4 黑屏校验拒绝而丢失背景；部分裁剪仍走 complex fallback。`hiddenInsideClosedDetails` 将关闭 `<details>` 中非 `<summary>` 的 `::details-content` 子树排除（自然可见态只保留展开项，保留折叠 `<details>` 警告）。元素最小可见尺寸阈值 2.5px→0.5px，保留 2px 高汉堡/分隔线。
  - **嵌套 SPA 应用外壳裁切祖先展开与横向偏移复位（`v0.4.0-rc.9` 新增）**：`isPageScrollContainer` 同时识别纵向或横向大范围页面滚动壳（`scrollHeight/scrollWidth` 超出 `client*` +40 且 ≥1.08×，仍要求大尺寸/高度 ≥0.6 viewport 或横向大壳/非 fixed）。`expandScrollContainers` 将页面滚动壳与其大型裁切祖先壳（`overflow` 非 visible、宽高均 ≥160 且 ≥0.5 viewport）合并进 `shellSet`，统一 pin 宽度到完整 scroll extent（`max(可见盒宽, (clientLeft + scrollWidth) × layoutScale.x)`）、放宽高度/overflow，并在展开期间把各壳 `scrollLeft`/`scrollTop` 复位为 0、`restore()` 还原属性/宽度/滚动偏移；`capturePageWidth` 继续 union 全部已钉壳。修复 SonarCloud Issues 源站内外层嵌套壳（`.css-168zuon` 623×900 `scrollLeft=86`、`.css-10500p3` 1280×843、内层滚动壳 `.e1f865c940` 1280×726 scrollHeight 1084）把语义采集裁成 623px 窄条、右侧元数据列缺失的问题；修复后 `sourceWidth=1280`、全高 1258、5 条 issue 与右侧列完整进入契约。
  - **可见图标字体文本栅格化、aria-hidden 标点保留与表单控件完整框（`v0.4.0-rc.10` 新增）**：`structured.ts` 新增 `collectTextIconFamilies`（并入 `preloadIconFonts` 字体预加载/自取扫描）、`isIconTextNode`、`drawTextIcon`：对可见图标字体文本节点（Unicode 私用区 PUA、已知图标字体族 Material Symbols/Font Awesome/icomoon 等，以及 `aria-hidden` 下小尺寸方形且字体族不同于正文的紧凑字形如 Echoes）用页面图标字体按 2x 画布栅格化为 `img://text-icon-N` PNG（不进入文本层，复用 5 MiB/总资源预算，保留 `clipLeft/Top/Right/Bottom` 与元素 z 序）；普通文本节点中的图标字形（Material Symbols 等）因此不再丢失或变豆腐块。新增 `visibleAriaHiddenPunctuationText`：可见 `aria-hidden` 的纯标点/符号短文本（如 `...`、`×`、箭头）保留为可选中文本（普通 aria-hidden 单词/标签仍按原策略排除）。`collectLayoutFormFields` 的字段矩形改由 `visibleAncestorClipBox` 仅与祖先裁切求交，不再用 `<input>` 自身 `overflow: clip` 把控件框收窄为内容框。Android `PdfSemanticPostProcessor.writeTextAppearance` 修正位图绘制单位（`padPx = padPt × scale`、`startXPx` 按位图像素、基线 `height × scale / 2 - (ascent + descent)/2`），消除只读输入/下拉框初始外观文字裁顶与左偏。
  - **AcroForm 表单外观与归属规则（④⑤ 真机修复后生效）**：`LayoutFormField` 除 `name/fieldType/value/options/rect/label` 外可带可选 `fontSize`（CSS px，`1..512`）、`color`（`#RRGGBB` 或 `#AARRGGBB`）、`align`（`left|center|right`），三端 `ContractV4.kt` / `bench_common.py` / `contract-v4.ts` 同步校验，省略时为 `null` 向后兼容。`PdfSemanticPostProcessor` 写表单时设 `needAppearances=false`、移除 `/MK`、widget 边框宽 `0`，为 `text`/`dropdown` 用内嵌 `VisualTextFont` OTF 经 `Paint`+`Canvas.drawText` 按 `fontSize×transform.scale`、原色、原对齐以 3 倍分辨率绘制到透明 ARGB 位图并经 `LosslessFactory`（带 SMask alpha）写入 `/AP` N 外观流（不在 `/AP` 内画背景或边框，DOM `rect` 控件原边框/底色透出；后续用户编辑值时阅读器按 `/DA`/`quadding` 重绘新外观）；`checkbox`/`radio` 保持矢量 `/AP`。分页时可见表单控件矩形以 `atomic: true` 加入 `softSpans`（原子防切），字段归属切片改为**垂直中心** `docY + heightCss/2` 半开区间（与文本一致，防标签与控件分家或被切片截短）。`paragraphKeepSpans` 防孤行由硬保护改为原子软保护，仅 `textLineSpans` 文本行 em-box 保持硬保护。
  - **视觉完备栅格单图 5 MiB 预检**：切片写入 `contract.resources` 前按 base64 长度扣 `=` padding 精确估算解码字节数（≤`5*1024*1024`）。超限先按更低 JPEG 质量档重编码，再按像素比例缩小独立 `encodeCanvas` 位图重编码（`Block.Layout` 的 `sourceWidth/sourceHeight` 与 CSS 框 `x/y/width/height` 保持不变，`fit:"fill"` 拉伸回原源框）：成功降到 ≤5 MiB 记带 `bbox` 的 `LOSSY_ENCODING`（M10，`degraded`）；最低档仍 >5 MiB 则**不放该 raster image 元素与资源**（保留页面 underlay/链接），写带 `bbox` 的 `BUDGET_IMAGE_BYTES`（M5）loss + warning 且 `attestation.status="PARTIAL"`（不触发 App `413 IMAGE_LIMIT_EXCEEDED`，保证 `resources` 无单图 >5 MiB）。
  - **fallback 并发预算原子提交**：fallback 图片预算检查移到 `await checkFallbackBlank(...)` **之后**，预算判断与 `totalCharacters += resource.data.length`、`resources[ref] = resource` 在同一无 `await` 同步块内完成（JS 单线程原子段，4 worker 并发也不会超 `MAX_TOTAL_IMAGE_CHARS`）；预算丢弃与解码/栅格化失败分开精确计数记 `PAGE_BUDGET_REACHED`，预算跳过 ref 同步从布局元素 `failedRefs` 过滤不留悬空引用。
  - **无 `poster` `<video>`**：除计入 `unsupported` 外写带 `sourceBbox` 的 `OPAQUE_REGION`（M4，`severity:"opaque"`，`category:"F2"`）loss，使 `attestation.status` 不会为 `PASS`（为 `PARTIAL`）。
  - **文本合并与透明度组成**：`structured.ts` `record()` 返回实际存入 `records` 的对象，`pendingJoin` 直接引用该对象（避免 opacity<1 复制副本后同行下一段文本只改原对象丢失后半段）；Shadow DOM 文本 `effectiveOpacity` 沿 composed tree（`parentElement` 为空且 root 为 `ShadowRoot` 时跳 `.host`，深度上限 64 防环）组合宿主与祖先 opacity；`captureStructuredDocument` 在 `<details>` 展开及布局稳定**之后**再测量 `width` 供 canvasWidth/bbox/切片规划一致使用。

### 5.5 自验证 `ContractAttestation`（`attestation`）防造假规则

字段：`status`（默认 `"NOT_RUN"`，取值 `PASS|PARTIAL|NOT_RUN|REFUSED`）、`scope`（默认 `"contract-geometry"`，取值 `"contract-geometry"|"reference-raster"`）、`referenceRasterizer`（string ≤128 无控制符）、`dpi`（有限 `0..1200`）、`mad`/`deltaGt8Ratio`/`textNodeRecall`/`linkCoverage`（可空浮点；非空须有限 `≥0`，`deltaGt8Ratio`/`linkCoverage`/`textNodeRecall` 还须 `≤1`）、`textBboxCrossings`/`blankPages`（可空整数 `≥0`）、`blankFallbacksAccepted`（整数默认 `0`，`≥0`）、`notes`（≤30 条，每条单行 ≤300 字符）。

- **`scope="reference-raster"` 且 `status="PASS"` 的原生硬门禁**（`ContractV4Schema.validateAttestation`）：必须 `referenceRasterizer` 非空、`dpi > 0`、`mad` 与 `deltaGt8Ratio` 非空且实测满足 **`mad ≤ 1/255 + 1e-9`**、**`deltaGt8Ratio ≤ 0.001`**、**`blankFallbacksAccepted == 0`**。缺指标、伪造空指标 PASS、超标指标或接受了空白 fallback 一律抛 `ContractException`。
- **`scope="contract-geometry"` 且 `status="PASS"` 的指标一致性门禁**：若 `textBboxCrossings` 非空且 `> 0` 则抛 `ContractException`（指标自相矛盾拒收，`0` 或 `null` 合法）。
- 采集端（`structured.ts`、`extractor.ts`、`raster-capture.ts`）**从不**自报像素 MAD：未做外部回渲染前 `reference-raster` 一律 `status="NOT_RUN"`、`mad=null`。
- `scope="contract-geometry"` 是独立的契约几何闭合 oracle：检查 placed text bbox 无跨切片越界（`textBboxCrossings`）、链接账本/预算闭合、空白切片为零（`emptyPages`/`blankPages`）。采集端（`structured.ts`，rc.18 起）的 `attStatus` 公式为 `finalLosses.length === 0 && textBboxCrossings === 0 && emptyPages === 0 ? "PASS" : "PARTIAL"`：任一条件不满足即 `PARTIAL`；存在空白切片时先逐条/汇总写入 `BLANK_PAGE` loss（见 §5.4），故 `finalLosses.length>0` 与 `emptyPages>0` 双保险。有 `losses` 时 `PARTIAL`，并始终在 `notes` 声明“非像素光栅回渲染、不含真机 Skia PDF 字节”。
- **原生门禁的已知边界（rc.18 如实保留）**：`ContractV4.validateAttestation` 对 `scope="contract-geometry"` 的 `PASS` 目前仅硬拦 `textBboxCrossings>0`（见上条），并不独立校验 `blankPages===0` 或 `losses` 非空。rc.18 的空白页假 PASS 封堵依赖 TS 采集端在 `attStatus` 与 `BLANK_PAGE` 账本上的一致性；若外部契约绕过 TS 直接构造 `status="PASS"` + 非空 `blankPages`/`losses`，原生解析仍会放行。原生侧新增“PASS 且 blankPages>0 / losses 非空即拒”的硬门禁列入后续阶段（需同步 Kotlin 单测与契约 schema 影响评估），本轮不改动 `ContractV4.kt`。

---

## 6. 快照控制器、包络策略、分页与受信任栅格面

### 6.1 Q1/Q2/Q8 模式选择流程（`main.ts` `Workflow.loadContract`）

1. 执行 `preparePage`（页面就绪/懒加载基础准备）后运行 **纯只读** `detectCaptureRisks(document)`。
2. **风险特征集合**（全部符合 `^[a-z0-9-]{1,64}$`）：
   - `cross-origin-iframe`：可见 `<iframe>` 跨 origin 或 `contentDocument` 读取抛异常。
   - `same-origin-iframe`：可见同源 iframe（结构化模式不展开跨文档语义流，记 `OPAQUE_REGION`）。
   - `embedded-object`：可见 `<object>`/`<embed>`（采样上限 32）。
   - `closed-shadow-suspected`：tag 含 `-`、无开放 `shadowRoot`、无子元素且无文本、可见宽高 ≥8px 的自定义元素（最多标 64 个）。**诚实误报边界**：这是不插桩原型链情况下的启发式 `suspected`，空壳自定义元素也可能命中；只在风险提示中作为“疑似封闭/不可见内部结构”提示用户，账本原因同样写“疑似”。
   - `canvas-present`：可见 `<canvas>`（最多 64 个；统一把 2D/WebGL 画布作为内部文字不可枚举特征）。**零副作用铁律**：检测器**从不**调用 `canvas.getContext(...)`（避免把 WebGL 画布永久锁定成 2D 上下文），只调用只读 `toDataURL()`（最多探测前 16 个）捕获 `SecurityError` 识别 `tainted-canvas`。单测用 spy 断言 `getContextCalls === 0`。
   - `tainted-canvas`：上述 `toDataURL` 抛 `SecurityError`。
   - `cross-origin-media`：可见 `<video>/<audio>` 无 src、跨源 src 或 `readyState < 2`（采样 32）。
   - `external-svg-use`：跨源 `<use href/xlink:href>`（采样 64）。
   - `paint-worklet-or-blend`：内联含 `paint(` 或 computed `mix-blend-mode != normal`、`backdrop-filter != none`（有界采样前 3000 元素中的 600 个计算样式）。**诚实漏报边界**：超大 DOM 第 3000 个元素之后或仅外部 CSS 未匹配内联的极深 blend 可能漏出采样窗；因此默认语义模式仍然对所有已采集元素做 `mix-blend-mode` 二次检查和账本，漏检风险在 SPEC 明示而不声称 100% 检出率。
   - `wide-gamut-color`：内联 style（前 2000 个 `[style]`）或同源可读 stylesheet（前 30 表 × 前 300 规则）匹配 `display-p3`/`rec2020`/`@color-profile`。
   - 检测边界测试：`v040.test.mjs` 验证 `getContext` 0 调用、跨域 iframe/canvas 检出、纯文本无风险页不误报（`risky=false`）；`promptText` 必须同时包含“语义模式”“视觉完备”“代价/体积”说明。
3. **选择规则**：
   - `assessment.risky == true` 且用户**未开启「下次不再弹出」**时，优先调用注入的 `deps.chooseMode`（测试/宿主回调），否则调用 `defaultInteractiveModeChoice`（有 DOM 时弹 **DOM 模态选择框 `openModeChoiceModal`**，无 DOM 环境回退原生 `defaultPromptModeChoice`）：
     - **DOM 模态框**：真实单选 radio（语义/视觉完备/正文）、内嵌语义模式限制说明框（`#pdf-blitzkrieg-modal-limitations`）、真实复选框 `<input type="checkbox" id="pdf-blitzkrieg-mode-optout">`「下次不再弹出（记住本次选择作为默认模式）」与「确定／取消」按钮；支持 `Escape` 取消。用户点「确定」选语义时限制已在框内展示（`limitationsPresented=true`，关闭弹窗后直接开始生成，不再额外弹 `alert`）；点「取消」或 `Escape` 返回 `null` → `CANCELLED`。弹窗在 `resolve` 前同步从 DOM 移除（`overlay.remove()`），绝不进入采集 DOM 或截图。
     - 原生 `prompt` 回退路径（`defaultPromptModeChoice` 保留导出）：环境无 `prompt` 或返回 `undefined` → `MODE_PROMPT_REQUIRED`（fail-closed 不静默代选）；返回 `null` → `CANCELLED`；非法输入重问一次仍非法 → `MODE_PROMPT_INVALID`。
     - 正常由用户选择且未勾选不再弹出：`promptShown=true`，`choiceSource="user"`（benchmark 模拟器传 `benchmarkExplicitChoice` 时标 `"benchmark-explicit"`）。
     - **勾选「下次不再弹出」并点「确定」**：写入 GM 存储 `layoutMode`（对应 `"structured"|"visual-complete"|"article"`）与 `modePromptOptOut=true`（键名 `MODE_PROMPT_OPT_OUT_KEY = "modePromptOptOut"`）。
   - **已勾选「下次不再弹出」（`modePromptOptOut=true`）后的生成（优先级仅次于显式宿主参数 `explicitModeChoice`）**：不再弹出任何问卷或 `alert`，直接按已保存的 `layoutMode` 执行，`promptShown=false`（如实记录未弹窗）、**`choiceSource="saved-preference"`**（新增枚举值，TS `ModeRiskRecord`、`ContractV4.kt` `CHOICE_SOURCES` 与 Python `bench_common.py` 三端同步）。若保存模式为语义且页面 `riskFeatures` 非空：通过 `presentLimitationsBanner` 在页面左下角展示**非模态限制横幅 `#pdf-blitzkrieg-limitations`**（12s 自动移除，且已列入采集 `OWN_UI` 排除选择器绝不进入 PDF）实现可见限制告知，`limitationsPresented=true`。
   - **恢复弹窗**：油猴菜单新增 **「模式问卷：开关“下次不再弹出”（点击切换）」**，点击可将 `modePromptOptOut` 切回 `false` 恢复每次弹窗（也可在弹窗中再次勾选）。菜单选择「语义模式／视觉完备模式／正文重排」仍随时改写 `layoutMode` 默认模式。
   - `choiceSource="saved-preference"` 的原生契约门禁（`ContractV4.kt` 与 `bench_common.py` 镜像）：必须 `promptShown=false`（若写 `promptShown=true` 判为伪造审计并拒绝）；当 `riskFeatures` 非空且 `selectedMode="semantic"` 时仍强制 `limitationsPresented=true`；对非 `saved-preference` 来源，`riskFeatures` 非空仍强制 `promptShown=true` 且禁止 `choiceSource="default-no-risk"`（STR `mode_risk_guard` 谓词依赖字符串保留）。
   - 显式宿主参数 `explicitModeChoice`：记录 `choiceSource="benchmark-explicit"`（不受 opt-out 影响）。
   - 普通弹窗路径用户选 `semantic` 且页面有风险：必须展示语义限制（`decision.limitationsPresented` 或 `deps.notifyLimitations`/`defaultNotifyLimitations`），未展示抛 `MODE_LIMITATIONS_NOT_SHOWN`；成功后写 `meta.risk` 并向 `losses` 写 `MODE_SEMANTIC_LIMIT`（reason 区分 `user` 当次确认与 `saved-preference` 记忆选择），`attestation`（契约几何 scope）为 `PARTIAL`。
   - `risky == false` 且未开启 opt-out：按用户菜单选择执行（默认 `structured` 语义 `choiceSource="default-no-risk"`；显式菜单选 `article`/`visual-complete` 为 `choiceSource="explicit-menu"`，`promptShown=false`）。
4. **不静默切模式**：
   - 用户选 `visual-complete` → 只走受信任栅格采集；无受信任面抛 `TRUSTED_SURFACE_UNAVAILABLE`，**绝不**退回 SVG 克隆冒充 U_ref，**绝不**静默改成语义模式。
   - 用户选/默认 `semantic` → 走结构化采集；失败时默认 **fail-closed 原样抛错**（`allowArticleFallbackOnError` 默认 `false`），**不再像 v0.3.34 默认降级 article**。只有调用方显式传 `allowArticleFallbackOnError: true` 才允许降级 article，且必须写 `losses` `MODE_FALLBACK_EXPLICIT`（M3）、warning 明示、`attestation.status="PARTIAL"`，`meta.captureMode` 改为 `"article"`，`meta.risk` 保留用户原本选择审计。

### 6.2 包络策略 Q3 与可见态策略 Q4

- **Q3 默认 `document` 包络**：`preparePage` 水合/滚动准备；视觉完备采集额外做有界滚动懒加载遍历（步数上限由 `H_cap/step + 64` 给出而非初始文档高，直到达到 `H_cap` 或文档高度连续稳定不再增长的底部收敛，遍历后 `scrollTo(0,0)` 回顶）、注入 `animation-play-state:paused!important; transition:none!important` 临时样式冻结动画并在 `finally` 移除、临时把 `position: fixed` 元素转 `position:absolute` 到其源文档坐标（完成后 `finally` 恢复原内联样式）使全篇固定栏只出现一次（`fixedMode="once-ledger"`），**同时把 `position: sticky` 元素临时改为 `position: relative; top: auto`（保持文档流内自然位置、不随滚动重复吸顶），采集结束（含异常）在 `finally` 恢复原内联 `position`/`top` 值及优先级**；`ENVELOPE_POLICY_APPLIED`（M7）记录 fixed+sticky 处理总数与分项说明，`stickyMode="in-flow"` 名实一致。截图期间强制隐藏脚本自身 UI（`#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style{display:none!important}` 及内联 `display:none !important`），`fixed` 循环跳过自身 UI，结束后恢复原 display/priority，绝不把生成按钮截进 PDF。`H_cap=20000px` 或 `pCap=200` 先到先停。帧拼接使用 provider 返回的真实 `frame.scrollY`（实际 `window.scrollY`）而非强制写目标 `y`，并采用客户区 `clientWidth/clientHeight`（不含原生滚动条）避免底部钳制错位与滚动条拼接。内部帧保留原始 `viewportHeight`，另记有效覆盖高度 `__coveredCss`：绘制切片与空白行分析均按 `frame.height / 原始 viewportHeight` 原始像素比例裁剪 `[scrollY, scrollY+__coveredCss]` 交集，绝不拿被 `hCap` 截断的 `effHeight` 覆盖原始视口高去压缩整帧像素。非预算原因导致滚动停止推进（`nextY <= y + 0.5`、覆盖空洞或 `effHeight <= 0`）**fail-closed 抛 `TRUSTED_FRAME_STALLED`**，绝不把未采到的白底页算成完整覆盖；若是 **400 帧硬上限**提前终止，则只对从 `y=0` 连续无空洞累计的实际覆盖高度规划 slices（不生成未覆盖白底页），写 `CONTENT_TRUNCATED`、`coverageRatio < 1`、`stopReason="budget"`。超限（`H_cap`）或**帧采集期间文档仍在增长**（`totalObservedDocHeight > effectiveHeightCss`）均产生 `CONTENT_TRUNCATED`（`mechanism="M5"`）+ `meta.envelope.coverageRatio < 1` 与如实 `stopReason`（`h-cap`/`p-cap`/`budget`）+ 含 `CONTENT_TRUNCATED` 与百分比的用户 warning，绝不报 `complete`。`FORCED_SPLIT` loss 的 `bbox.y` 记录实际切点位置（`s.top + sliceH`，四舍五入至千分位且在有效高度内）而非切片起点。
- **Q3 其它策略入口**：油猴菜单 `包络策略（document 默认／viewport-sequence）` 持久化到 GM 存储，**仅在视觉完备受信任栅格模式真正执行**：`meta.envelope.strategy="viewport-sequence"`、`stickyMode="viewport"`、`fixedMode="per-viewport"`，按逐视口帧切页保留每屏固定层，且**第 `i` 页只从对应 `frames[i]`（显式 `slice→frame` 索引映射）裁剪绘制、不循环叠画所有相交帧**；因页数 `pCap` 触顶停止时 `stopReason="p-cap"`（优先级高于 `budget`/`h-cap`）并带 `CONTENT_TRUNCATED` 与 `coverageRatio < 1`。**语义采集不假装执行 `viewport-sequence`**：`captureStructuredDocument` 始终实际执行静态文档流捕获，`meta.envelope` 如实写 `strategy="document"`、`stickyMode="in-flow"`、`fixedMode="once-ledger"`（`snapshotId` 同步按真实 strategy 计算）；若调用方传入 `envelopeStrategy: "viewport-sequence"`，则额外写文档级 `ENVELOPE_POLICY_APPLIED`（M7）loss 和中文 warning 说明语义显示列表按静态文档流捕获、`viewport-sequence` 需视觉栅格模式执行。`main.ts` **绝不事后用存储选项覆盖生产者返回的 `meta.envelope`**，而是将用户选项作为参数传给生产者并保留生产者真实 envelope。视觉 `captureVisualDocument`（`visual-clone`）切片规划同样遵守 `hCap`（有效总切片高度裁剪到 `min(height, floor(hCap))`），超出时写 `CONTENT_TRUNCATED`、`coverageRatio < 1`、`stopReason="h-cap"`（`maxPages` 截断仍为 `"p-cap"`）与截断 warning。
- **Q4 默认 `visible` 自然可见态**：不打开 `<details>`、不模拟 hover/focus、不执行点击 JS 展开 Tab/手风琴（`preparePage` 本身只处理滚动与静态懒加载）；若存在关闭 `<details>`，保留关闭并在 `losses` 写 `INTERACTION_LIMIT_DOC`（文档级，count=关闭数）与中文提示。
- **Q4 另设入口**：菜单 `可见态策略（visible 自然可见／expand-all 展开静态折叠）` 选 `expand-all` 时，仅按**静态规则**临时设 `<details>.open=true`（视觉完备路径记录每个被操作 `<details>` 的原 `open` 布尔），采集完成后在 **`finally`（含异常路径）** 恢复原 DOM `open` 状态，并写 `INTERACTION_LIMIT_DOC` 说明未执行 JS click 驱动折叠/Tab。`article` 模式请求 `expand-all` 时由 `main.ts` 在调用 `extractDocument` 前临时打开关闭的 `<details>`（≤500）并在 `finally` 恢复，传 `{ interactionState: "expand-all" }` 给 `extractor.ts` 使其 envelope `interactionState` 如实为 `"expand-all"`；若任何生产者返回 `"visible"`，`main.ts` 绝不覆盖成 `"expand-all"`，`article` 的 `strategy` 恒为 `"document"` 并与 `in-flow`/`once-ledger` 成套一致。`extractor.ts` 的 `CONTENT_TRUNCATED` `count` 为去双计后的实际丢弃块数（`预算丢弃 + 页数上限丢弃 = emitted - retained`），reason 分列两类丢弃数。

### 6.3 颜色策略 Q7

- 默认 `sRGB`：`meta.envelope.colorSpace` 仅允许 `"srgb"`；`androidColor` 保持原已验证的精确 hex/rgb/rgba 与 canvas 现代颜色转换（c1 `#FF0000`、c2 `#00BF54`、c3 `#FF0000`、c4 `#800080`、c6 `#80FF0000`），**不改动**这条已验证路径。
- 广色域 `WIDE_GAMUT_L2`：检测到 `display-p3`/`rec2020` 时在 `losses` 写文档级 `WIDE_GAMUT_L2`（M9，`warn`，`F5`，`bbox=null`，L2 色彩映射/裁剪声明）——**语义与视觉完备模式均写**（视觉完备复用 `detectCaptureRisks` 检测），并在 Q1 风险检测中作为 `wide-gamut-color` 特征触发用户提示；`colorSpace` 恒为 `"srgb"`。
- 广色域/ICC 入口：菜单 `广色域／ICC 色彩策略说明` 展示当前状态与拍板边界。由于目标真机与目标阅读器矩阵 `NOT_RUN`，**ICC 宽色域捕获入口当前不开放**（`colorSpace != "srgb"` 在 Kotlin 契约层原生拒绝），不静默启用未经设备验证的能力。

**`sRGB 颜色探针 6/6` 精确判定公式**（对齐恢复指南 §6“sRGB 6/6；元素 alpha 保留；组 opacity/blend 有图形状态或栅格+账本”三短句，不混凑指标；层叠 `.stack` 另作独立指标 `stackOrderConsistent` 单独报告）：

| 探针项 | 样本样式 | PASS 判定公式（全部从契约字段与浏览器 canvas 实测计算） |
|---|---|---|
| 1 (c1) | `color:#ff0000` | 契约文本 `color` 大写 == `#FF0000` 且 == 浏览器 canvas 归一化 hex |
| 2 (c2) | `color:oklch(0.7 0.2 150)` | 契约文本 `color` 大写 == 浏览器 sRGB canvas 归一化 hex（并同时记录是否等于 v4 观测 `#00BF54`） |
| 3 (c3) | `color:color(display-p3 1 0 0)` | `meta.envelope.colorSpace=="srgb"` 且契约颜色 == 浏览器 sRGB canvas 归一化 hex（v4 参照 `#FF0000`），且契约 `losses` 含 `WIDE_GAMUT_L2`（L2 色域映射账本） |
| 4 (c4) | `color:color-mix(in srgb, red 50%, blue)` | 契约文本 `color` 大写 == 浏览器 sRGB canvas 归一化 hex（v4 参照 `#800080`） |
| 5 (c5) | 容器 `opacity:.45` 绿底（`#00ff00`）+ 黑字 | 组透明度被完整表达：c5 底色 Rect 满足 `abs(opacity - 0.45) <= 0.02`（且 `fill` 为绿），或对应元素由带 `role="fallback"/"raster"` 位图覆盖且 `losses` 含覆盖该 bbox 的组透明/降级账本；**禁止**既无 `opacity` 字段又无覆盖栅格/账本的不透明裸 `#00FF00`/`#000000`。同时报告 c5 内文字 `opacity` 是否也 ≈0.45 |
| 6 (c6) | `color:rgba(255,0,0,.5)` | 契约文本 `color` 大写 == `#80FF0000`（`#AARRGGBB` 元素 alpha 保留），且该文本 `opacity`（若有）为 1（不与组 opacity 重复相乘） |

6 项各自独立给出布尔，汇总 `passCount`（目标 `6`）/`totalCount=6` 与 `ratio=passCount/6`。`.stack` 另断言：`rectLowIdx < rectHighIdx` 且 `textLowIdx < textHighIdx`（DOM 中 HIGH z9 在 LOW z1 前，颜色 `#0055FF` 为 HIGH、`#00CC44` 为 LOW）。

### 6.4 栅格分页（空白行优先与 13999.5pt 强制切）

`planRasterSlices(imageHeightPx, maxSliceHeightPx, isBlankRow)`（`raster-capture.ts` 导出纯函数，harness 同口径）：

1. 目标切片 CSS 高度取 `min(idealSliceCssHeight, maxSliceCssByPage)`；其中 `maxSliceCssByPage = (min(13999.5, maxPageHeightPt) * 0.999) / scalePtPerCss`，保证单页 MediaBox 高度严格 `< 14400pt`（上限取 `13999.5pt`，与 v4 §4.2 原型一致）。
2. 每个非末尾切片在 `[top + floor(0.55*maxSlice), top + floor(maxSlice)]` 窗口内从后往前找首个 `isBlankRow(y)` 为真的切点（blank-row 切点 `forced=false`）；找不到则在 `maxSlice` 强制切并标记 `forced=true`，契约 `losses` **为每把强制切刀写一条 `FORCED_SPLIT`**（`mechanism="M6"`、切点行 bbox、带 `sliceIndex`），做到 **100% 强制切入账**。末尾不足一个 `maxSlice` 的切片 `forced=false`。拼接回整图时所有切片区间首尾相接无重叠无空洞。
3. **累计栅格请求预算（`#64`，Bridge `Limits.REQUEST_BYTES = 50 MiB` 门禁保护）**：单图解码 ≤5 MiB 只防单图超限（`IMAGE_LIMIT_EXCEEDED`），不防多切片 base64 累加超 50 MiB 导致 Bridge 在读取正文前返回 `413 REQUEST_TOO_LARGE`。`captureVisualCompleteDocument` 在写入 `resources` 与任何该切片 loss 之前同时检查：累计资源 base64 字符 ≤ `MAX_RASTER_TOTAL_RESOURCE_BASE64_CHARS`（44 MiB）且预估整体 `JSON.stringify(contract)` UTF-8 字节（非资源/非页面部分预留 2 MiB）≤ `MAX_RASTER_REQUEST_JSON_BYTES`（46 MiB）。预算耗尽即停止接收后续切片（只保留已完整入册的连续前缀页）：`envelope.stopReason="budget"`、`finalHeightPx` 等于已输出页高度、`coverageRatio = min(1, finalHeightPx/totalObservedDocHeight) < 1`、记文档级 `CONTENT_TRUNCATED` 与 `BUDGET_IMAGE_BYTES`（`bbox=null`）、`FORCED_SPLIT` 只记已输出切片、`attestation.status="PARTIAL"`，绝不报告 `complete` 或虚高覆盖率。
4. **预算截断后的 `goto` 闭包（`#71`）与语义表单预算（`#73`）**：视觉完备预算截断后按实际保留 `pages` 收集 `destinations` ID，删除目标缺失的内部 `goto`（保留有效 `goto`）并记带 bbox、`M12` 的 `LINK_SKIPPED`（前 200 明细 + 溢出汇总），确保输出合同通过 `validateLinksAndDestinations`（不抛 `Missing structured link destination`）。语义模式 `structured.ts` 将 `headings`/`formFields` UTF-8 JSON 字节纳入 `MAX_STRUCTURED_JSON_BYTES`（6 MiB）与整体 Bridge 请求预算（预留 2 MiB），超预算按确定顺序省略字段并记精确 `PAGE_BUDGET_REACHED` 计数 + warning，`attestation` 非 PASS。

### 6.5 受信任栅格提供方接口与 fail-closed 契约

`TrustedRasterProvider`（TS `raster-capture.ts`）：
- `surfaceKind`：`"chrome-cdp"` | `"extension-captureVisibleTab"` | `"android-webview"` | `"media-projection"` | `"host-injected"`。
- `captureViewport({ scrollX, scrollY, width, height }) -> Promise<RasterFrame>`：`RasterFrame` 含 PNG/JPEG `dataUrl`、像素 `width/height`、帧对应 `scrollX/scrollY` 与 `viewportWidth/viewportHeight`。

解析优先级：`options.trustedRasterProvider` > 宿主全局钩子 `globalThis.__PDF_BLITZKRIEG_TRUSTED_RASTER__`；两者都没有（或缺 `captureViewport`）立即抛 `Error("TRUSTED_SURFACE_UNAVAILABLE")`。纯油猴页面默认没有受信任面，因此 `visual-complete` 在纯油猴环境默认 fail-closed 并显示友好中文说明（`friendlyError` 对应项），提示用户在扩展/调试协议入口使用或显式改选语义模式。

**W2 受信任栅格面候选对比**（详见 `benchmark/v040/results/w2-cdp-spike.json`）：
- Chrome 扩展 `chrome.tabs.captureVisibleTab`：受信任合成器帧，但需扩展宿主与权限、仅当前活动标签当前视口（滚动拼接需逐屏滚动），本次仅桌面浏览器无已打包扩展 → 作为**设计候选，未打包验证（NOT_PACKAGED）**。
- Chrome DevTools Protocol `Page.captureScreenshot`（`Page.getLayoutMetrics`、`Emulation.setDeviceMetricsOverride`）：受信任合成器像素、支持视口帧与 `captureBeyondViewport` 整页/精确 `clip`、无需向页面注入特权接口（TH-08 满足）。本次用本机 Chrome `160.0.8195.19` 实测 → **桌面 CDP 入口裁决 `W2_GO`**（若实测越出 §10 预算则改判 No-Go）。
- Android WebView 绘制 / MediaProjection：需目标真机与系统截屏权限，本次 `NOT_RUN_DEVICE`（不作 `U_ref` 真机保证）。
- 纯 Tampermonkey 页面 JS（SVG `foreignObject` 克隆）：非合成器像素，Canvas/WebGL/跨域 iframe 存在空白与污染失败 → **永不**作为 `U_ref` 受信任面（只保留为 `visual-clone`/`U_cur` 内部兼容工具，产品菜单不把它当视觉完备入口）。

---

## 7. PDF 交互能力（Q5）与成本评估

### 7.1 必做项（v0.4.0 已实现）

1. **文本可选可搜**：语义模式由 `PagePreparer`/`StructuredTextOp` 绘制文字；视觉完备模式 `raster-capture.ts` 叠加 `underlayText=true` 文字元素并在 Kotlin `PagePreparer.addLayout` 中先画文字后画 `role="raster"` 不透明位图（像素纯栅格、文字进 PDF 内容流可提取）。`underlayText` 层位置仍走 `structuredTransform` 仿射与 `transform.clip` 裁剪，不会画进页脚。
2. **链接/锚点可点**：`collectStructuredLinks` 采集可见安全 http/https 链接与同源锚点 GoTo，逐行片段 `SourceRect`；App `PdfLinkPostProcessor`（PDFBox 全量重写，**既有签名与反射方法名保持不动**）写 `PDAnnotationLink` + `PDActionURI` 或 `PDPageFitWidthDestination`（`/Border [0 0 0]`、`/BS` 宽 0），零绘制影响；内部目标越界/未选页链接由 `retainAvailableDestinations` 剔除。
3. **标题→书签/大纲**：`Block.Heading`（文章/重排）与 `Block.Layout.headings`（结构化与视觉完备 `h1..h6` 可见标题）写入 `PreparedPage.outlines` → `PdfWriter` 传 `WrittenPage.outlines` → `PdfSemanticPostProcessor` 写 `PDDocumentOutline` 树与 `UseOutlines` 页面模式。
4. **后处理链路与自验（防造假）**：`PdfWriter` 在需要链接或大纲/表单时，为每个任务在 `temporaryDirectory` 下经 `PathSafety.normalizePrivateDirectory` 创建唯一子目录 `pdf-blitzkrieg-work-*`，链式执行 `PdfLinkPostProcessor.process` → `PdfSemanticPostProcessor.process`，所有中间文件都在该私有工作目录内并校验 `PathSafety.assertWithinDirectory`、注册 `PdfWorkRegistry`，`finally` 逐个删除临时文件并删除空工作目录。`PdfSemanticPostProcessor.verify` 重新加载输出 PDF，强制比对：页数不变、每页 MediaBox 四角一致、**每页内容流逐字节相等**（证明加书签/表单不改已绘页面像素内容流）、大纲 DFS 顺序/标题/父标题/目标页索引/pdfTop（±1pt）一致、AcroForm 字段数量/`partialName`/`getValueAsString()`/唯一 widget 矩形（±0.01pt）/所在页一致，且所有字段与 widget 的 `actions == null`、`/AA` 不存在（无 JavaScript 动作）。

### 7.2 表单域、注释、附件的 PDF 能力与成本评估表

| 候选能力 | PDF 原生支持 | 成本与风险 | v0.4.0 决定 | 不纳入时的显式声明 |
|---|---|---|---|---|
| 文本域（`input` text/search/email/url/tel/number、`textarea`） | `PDTextField`（`/FT=/Tx`） | **中低**。非 Latin 值若调用 `setValue()` 会在 `NeedAppearances=true` 下触发 Helvetica 外观构造而拒绝 CJK；故直接写 `/V`（PDFBox `dict.setString` 自动处理编码）+ `/DA=/Helv 10 Tf 0 g` + AcroForm `NeedAppearances=true` + `defaultResources` 含 `Helv`，文本框值用标准 Unicode 字符串保留。控件多行值换行归一为空格（保持单行值模型） | **实现**（交互文本域） | 值可靠可读可改；文本框外观由阅读器按 NeedAppearances 生成，跨阅读器外观差异记 M13 边界 |
| 复选框（`input[type=checkbox]`） | `PDCheckBox`（`/FT=/Btn`） | **低**。写 `/V`、`/AS` 为 `Yes`/`Off`，并写显式矢量 `/AP /N`（`Yes` 与 `Off` 两个 `PDAppearanceStream` 画边框与勾），解决 PDFBox 无 `/AP` 时 `getOnValue()` 返回空串的问题，桌面 PDFBox `isChecked` 实测通过 | **实现**（含真假值与外观流） | — |
| 下拉框（`<select>`） | `PDComboBox`（`/FT=/Ch` + Combo 标志位） | **低-中**。`setOptions` 设 `/OPT`，直接 `dict.setString(V, value)`，要求当前值非空且在 options 中（契约校验同步强制），不在选项内则降级记 `UNSUPPORTED_INTERACTION` | **实现**（仅选项与当前值自洽时） | 不在选项集合时写 `UNSUPPORTED_INTERACTION` 带 bbox |
| 单选组（`input[type=radio]`） | `PDRadioButton`（共享 `/V` 的多 widget 组） | **中高**。PDF 互斥单选要求多个 widget 作为同一字段 `/Kids` 共享 `/V`、各自 `/AP` 导出 token 且 `/AS` 互斥切换；单字段单 widget 塞值会生成“不能切到同组其它选项”的误导性控件。`PdfSemanticPostProcessor` 已支持单 widget radio token 结构供契约/后处理器测试，但采集端**不输出半组假单选** | **列为限制（采集端不生成 radio 字段）**，保留当前选中外观 | 每个 radio 组一条 `UNSUPPORTED_INTERACTION`（带 bbox、组名与项数原因） |
| 密码域（`input[type=password]`） | 有 Password flag，但把密码写进 PDF 是安全反模式 | 隐私风险高，明文密码进入导出文档与临时 PDF | **不导出值、不生成字段** | `UNSUPPORTED_INTERACTION`（原因注明隐私不导出，值绝不进契约或日志；有测试断言密码字符串不出现在契约 JSON） |
| 文件选择、按钮/提交/重置、滑块 range、颜色 color、日期类控件 | 部分 PDF 有按钮但动作绑定网页 JS；其余无直接对应或阅读器支持差 | 高；依赖页面 JS/系统对话框，PDF 静态格式不能安全复现 | **不生成表单域**，保留页面像素外观 | 每控件 `UNSUPPORTED_INTERACTION` 带 bbox 与具体原因 |
| 网页注释（`<mark>`、批注气泡）与 PDF Text/Markup 注释 | `PDAnnotationTextMarkup` 等 | **中**。需要独立批注数据模型、作者/时间元数据，且不同 Android PDF 查看器对 Markup 渲染支持差异大 | **本版不实现批注对象**（`UNSUPPORTED_INTERACTION`/SPEC 限制声明） | SPEC 限制声明；外观中的可见标记仍由页面本身绘制/栅格保留 |
| PDF 文件附件（Embedded Attachments） | `PDEmbeddedFile` + `FileAttachment` 注解 | **中-高**。附件在移动端阅读器中多数不可见或需专门入口，且引入额外二进制预算/类型校验面 | **本版不实现附件嵌入** | SPEC 限制声明（L2） |
| 网页原生 JS 交互（Tab 切换、折叠展开动画、hover/focus 态、拖拽、内层滚动容器交互、视频播放/声音、JS 业务逻辑、WebSocket/实时推送） | PDF 格式不支持脚本运行时 | 原理不可满足（属 \(U_{none}\)，I） | **逐项声明不支持** | 账本（`INTERACTION_LIMIT_DOC` / `UNSUPPORTED_INTERACTION`）+ 本 SPEC 限制声明，不假装保留 |

**安全边界**：所有 AcroForm 字段均无 `/A`（actions 置 null）、无 `/AA` 附加动作，不写 JavaScript，控件边框宽 0 不引入粗黑框，字段 partialName 在单次写入内去重（重名追加 `__2` 后缀，截断到 120 字符内保证 ≤128 校验）。Robolectric 下已用 **pdfbox-android 写入 + 独立桌面 `org.apache.pdfbox` 2.0.31 回读**验证大纲层级/目标页、中文文本域值、checkbox `Yes`/`Off` 与 `isChecked`、dropdown 选中列表与 radio token，以及链接注解与原生文本保留（`PdfSemanticPostProcessorTest`）。

**桌面 harness PDF 封装边界（诚实声明）**：桌面 PDFBox 2.0.31 的 `PDType0Font.load` 不支持 CFF 轮廓的 `blitzkrieg_text.otf`（会抛 `True Type fonts using CFF outlines are not supported`）。因此 `benchmark/v040` 的像素回渲染 harness 用 **Java PDFBox 2.0.31** 负责按统一比例封装页盒与无损 PNG/JPEG 位图、URI 链接注解与大纲，再用 **PyMuPDF `insert_text(render_mode=3)`（标准 PDF `Tr 3` 不可见文本渲染模式）叠加 CJK/拉丁 `china-s` 文字层**，并同时用 **PyMuPDF 与 PDFBox `PDFTextStripper`** 双向回读文本、用 **PyMuPDF 与 PDFBox `PDFRenderer`** 双光栅器回渲染算 MAD/Δ>8。这与产品端路径区分明确：产品端在 Android 上用 `android.graphics.pdf.PdfDocument`（Skia）绘制文字 + pdfbox-android 后处理（真机 `PdfForge.generate` 出字节本机 `NOT_RUN`），harness 不冒充 Android Skia 产物。

---

## 8. Q1–Q8 拍板对 v4 §8.3 的覆盖对照

| 项 | v4 §8.3 原推荐（被替换处） | 恢复指南 §8 拍板（最高优先） | 本代码与 SPEC 落地位置 |
|---|---|---|---|
| Q1 | 倾向“优先视觉完备默认或条件推荐”，存在自动决定倾向 | **C 双入口 + 自动检测 + 主动提示 + 用户自选**；不静默切模式 | `mode-policy.ts` + `main.ts` §6.1；语义与视觉完备都在菜单可用；命中风险不弹提示就拒绝（`MODE_PROMPT_REQUIRED`） |
| Q2 | 同 Q1 | **优先提示、尊重用户选择**；保存前可查看/切换；选语义显示限制 | 每次生成在 `loadContract` 内先检测并交互选择；菜单随时可切持久模式；`meta.risk` 记录 `choiceSource/promptShown/limitationsPresented` |
| Q3 | 固定包络策略单选 | **默认 `document` 稳健包络**（懒加载回顶、H_cap=20000px 或 200 页先到、动画冻结、sticky 流内、fixed 一份入账、截断+覆盖率），**另设策略入口** | `SnapshotEnvelope` 默认值与原生校验；菜单 `包络策略` 提供 `viewport-sequence` 入口（§6.2） |
| Q4 | 默认展开页面捕获 | **默认当前自然可见态**（不自动展开、不模拟 hover/focus，只执行明确静态规则），**另设展开入口** | `interactionState="visible"` 默认不打开 `<details>` 并记 `INTERACTION_LIMIT_DOC`；菜单 `可见态策略` 提供 `expand-all` 静态展开入口（§6.2） |
| Q5 | W12 表单/书签/无障碍列 P2 后延、不做表单书签 | **PDF 能力内尽可能保留交互**：必做文本可搜、链接可点、标题书签；表单域/注释/附件按成本与兼容评估纳入或声明限制 | 文本、链接（含内部锚点）、大纲书签必做已实现；表单域实现 text/checkbox/dropdown 子集，其余记 `UNSUPPORTED_INTERACTION`；评估表见 §7 |
| Q6 | v4 D3/M5/§8.3 保留 v1/v2/v3 兼容与旧版测试 | **只做 Contract v4，不做 v2/v3 兼容、不写兼容旧版测试**，未知版本拒绝并提示升级 | `SUPPORTED_VERSIONS=setOf(4)`；`bridge.ts` `healthy()` 只认 `contractVersions` 含 4；测试迁移见 §5.1 |
| Q7 | 默认 sRGB 同时保留 ICC/广色域接口 | **默认 sRGB 高健壮性**；广色域提示并落 L2 账本；广色域/ICC 入口**仅在真机+阅读器验证后开放** | `colorSpace` 锁死 `srgb`；`WIDE_GAMUT_L2` 账本；菜单广色域说明入口明示未开放原因（§6.3） |
| Q8 | 模式选择方向待拍板 | **自动检测需视觉保真的内容，提示用户选择语义/视觉模式**；语义只承诺 E_text/E_link/E_layout+账本 | `mode-policy.ts` 检测集与提示文案、`meta.risk` 审计、语义限制声明（§6.1） |

W16 口径说明（v4 §10.4.10 已指出两种口径并存）：§3.5 反证表共 **7 行**，而 W16 工作项说的“6 条反证”指另外 **6 项**（现代颜色、元素 alpha、层叠 rect/text、slice bbox、字宽代理、冻结态哈希）。本版 `userscript/test/v040-w16.test.mjs` 与 `benchmark/v040` 同时覆盖 W16 六项和 §3.5 第 7 行“同一渲染器 MAD=0 ≠ 跨查看器一致”的边界，测试文件头与 SPEC 都写明两种口径。

---

## 9. W17 安全基线与 STR 22 条合规矩格（P0）

### 9.1 本地桥接口、认证、Origin 与 CORS 硬规格

- **默认关闭（W17 硬要求）**：`BridgeForegroundService.manuallyStopped` 初值为 **`true`**（进程启动/普通打开 App **不自动启动本地桥**）。只有用户点击「启动本地桥」（`start(manual=true)`）、用户点击菜单确认配对（「替换并启动」「保留原令牌启动」）或深链明确携带合法令牌且与当前令牌一致（`START_ONLY`）时才显式启动；无 token 或 token 格式无效（含空串）的深链返回 `PairingMode.MANUAL_START_REQUIRED`，绝不自动启动本地桥，仅 Toast 提示用户手动点击「启动本地桥」或确认令牌配对（`PairingAndShareTest` JVM 测试覆盖）；非 `START_ONLY` 深链（含 `MANUAL_START_REQUIRED` 与 `CONFIRM_REQUIRED`）还会在本次前台会话内（状态随 `onSaveInstanceState` 跨旋转保存）抑制 `onCreate`/`onResume` 的 `manual=false` 自动恢复（`deepLinkSuppressesForegroundAutoRestore`/`shouldAutoRestoreBridgeOnForeground`），避免此前已启用但被系统回收的桥经无令牌深链回到前台时自动开启；普通非深链入口在前台时若 `!running && !manuallyStopped` 仍允许 `manual=false` 恢复。用户停止（`ACTION_STOP`）后保持 `manuallyStopped=true`，旋转屏幕/`onResume` 不自动重启；桥启动失败（`startForegroundService` 抛出异常或 `onStartCommand` 内 `bridge.start()` 失败）亦将 `manuallyStopped` 重置为 `true`（`AppUiTest` 已同步该语义；androidTest 设备运行 `NOT_RUN`，JVM 单测与源码扫描验证默认值）。
- **绑定与监听**：`BridgeServer` 只绑定 `LOOPBACK = "127.0.0.1"`，顺序探测端口 `47500..47510`，绝不监听 `0.0.0.0`/局域网。`AndroidManifest.xml`：`BridgeForegroundService` `android:exported="false"`、`FileProvider` `android:exported="false"`、`android:allowBackup="false"`、`android:usesCleartextTraffic="false"`，`network_security.xml` 仅对 `127.0.0.1`（不含子域）放行明文 HTTP、其余全部禁止明文。无 `WebView`、无 `addJavascriptInterface`（源码扫描验证）。
- **令牌（SD-03/A07 边界）**：`TokenStore` 用 `SecureRandom` 生成 32 字节（256 位熵）URL-safe Base64（43 字符），存于 `MODE_PRIVATE` SharedPreferences `"bridge-security"`，并受 `allowBackup=false` 保护；令牌格式 `^[A-Za-z0-9_-]{32,128}$`。`BridgeAuth.isAuthorized` 用 `MessageDigest.isEqual` **常量时间比较** `X-Blitzkrieg-Token` 头。油猴 `bridge.ts` 绝不用 `localStorage` 存令牌（GM 存储或内存 Map）。
- **配对防篡改**：深链 `blitzkrieg://generate` / `pdfblitzkrieg://connect` 带新令牌且与当前不同 → `PairingMode.CONFIRM_REQUIRED` 弹系统对话框显示来源与新旧令牌尾号，**用户点确认前绝不替换令牌**；手动替换也走同一确认对话框（`PairingAndShareTest` JVM 测试）。
- **Origin 分级（替代旧 `Access-Control-Allow-Origin: *`）**：
  - 无 `Origin` 头：继续走接口逻辑与令牌鉴权；响应**不加** `Access-Control-Allow-Origin`。
  - `Origin == "null"`：非预检请求可继续走令牌鉴权，但**不加 ACAO**；`OPTIONS` 预检一律 **403**。
  - 扩展 Origin：精确匹配 `^(chrome-extension|moz-extension|edge-extension|safari-web-extension)://[A-Za-z0-9._-]{1,128}$` → 响应精确回显该单一 Origin 的 `Access-Control-Allow-Origin` 并加 `Vary: Origin`；预检仅当请求方法为 `GET` 或 `POST` 且 `Access-Control-Request-Headers` 全在 `{content-type, x-blitzkrieg-token, x-blitzkrieg-client}` 内时返回 **204**（`Allow-Methods: GET, POST`、`Allow-Headers: Content-Type, X-Blitzkrieg-Token, X-Blitzkrieg-Client`；响应 `Access-Control-Allow-Headers` 与预检请求头校验白名单均由同一常量 `BridgeServer.CORS_ALLOW_HEADERS` 派生，保证预检通过后实际请求能发送 `X-Blitzkrieg-Client`），仅对此类扩展 Origin 且客户端请求 `Private-Network` 时回 `Access-Control-Allow-Private-Network: true`。
  - 普通网页 `http(s)` Origin：必须是合法 `http(s)` URI、host 非空、无 `userInfo`、query/fragment 为空、path 为空或 `/`（否则按非法 Origin **403**）。非预检请求仍可凭有效 token 处理（兼容 `GM_xmlhttpRequest`），但响应**绝不输出 ACAO 与 PNA**（浏览器普通 `fetch` 无法跨域读取响应）；其 `OPTIONS` 预检一律 **403** 且无 ACAO/PNA。
  - 其他非法 Origin（`file://`、`javascript:`、`data:`、`intent:`、`about:`、超长 >512、含控制字符/空白或解析失败）：直接 **403**（固定 `code="FORBIDDEN_ORIGIN"`），不进入业务处理。
- **方法与路径/ID 白名单**：
  - HTTP 方法仅 `GET`、`POST`、`OPTIONS`（NanoHTTPD 其他已知枚举方法直接 **405**，带 `Allow: GET, POST, OPTIONS` 并 `Connection: close`）。
  - 路径长度 `1..2048`、以 `/v1` 或 `/v1/` 开头，拒绝 `..`、`\`、`%`（拒绝残余编码二次解码/编码斜杠）、`//`、末尾 `/` 及任何控制字符/空白，违规返回 **400 `INVALID_PATH`**。
  - 作业 ID 正则 `active|[A-Za-z0-9-]{1,64}`：匹配形态但 ID 非法（含 `!`、长度 >64）返回 **400 `INVALID_JOB_ID`**；合法格式不存在返回 **404 `NOT_FOUND`**（`unknownCancellationIs404` 保持 404）；`POST /v1/jobs/{id}`（无 `/cancel`）返回 405。
- **请求体边界与背压（SD-06/SD-08）**：拒绝 `Transfer-Encoding`（400 `UNSUPPORTED_TRANSFER_ENCODING`）；`POST /v1/generate` 强制 `Content-Length`（缺失 411、非法或负数 400、超 `Limits.REQUEST_BYTES`（50 MiB）413 `REQUEST_TOO_LARGE`）；`readBody` 带 **20 秒读取 deadline** 与 **5 秒 socket 读超时**，UTF-8 严格解码 `CodingErrorAction.REPORT`（坏字节 400 `INVALID_UTF8`）；未消费完 body 的拒绝响应强制 `Connection: close`，已消费完的 400 允许 keep-alive 复用。连接池 `ThreadPoolExecutor(core=8, max=24, queue=8)` 拒绝时立即关闭连接不杀 accept 循环（`slowHeaderConnectionsAreBoundedByThreadPool` 验证 ≤24 线程）；`JobStore` 单活跃任务背压（并发提交 409 `JOB_BUSY`），`OutputStore` 进程内信号量单次只允许一份 PDF 写入；任务超时看门狗（默认 6 分钟，`jobTimeoutMs`）与用户脚本文档 180s / 图片 90s / 全局 8 分钟预算。

### 9.2 错误脱敏、日志脱敏与持久化审计（SD-07/SD-09/A09）

- **HTTP 错误固定文案**：`bridge/ErrorSanitizer.kt` 提供固定 `code → message` 映射表；所有 HTTP 错误体只输出 `{ ok:false, code:"<STABLE_CODE>", error:"<固定映射文案>" }`（415 额外带 `supportedVersions:[4]`、`upgradeRequired:true`）。**绝不回显 `Throwable.message`、异常堆栈、内部文件路径、图片 ref、URL 或页面内容**。`JobStore` 失败时 `job.reason` 也用固定安全映射短语（如 I/O 错误 → `"Storage or file I/O error during PDF generation"`），取消状态用固定取消文案；测试注入含 `/data/user/0/secret.db` 和带 token URL 的异常消息，断言 `job.reason` 和 `jobs.json(job)` 完全不含这些子串。
- **日志脱敏**：`BridgeForegroundService` 的 `Log.e`/`Log.w` 只打异常类简单名或固定 code，不传 `Throwable`、不拼 `error.message`；通知文本与 `MainActivity`/`DirectPdfRunner` 的 Toast/状态栏文案不拼原始 `error.message`。`ErrorSanitizer.redactForLog` 额外提供 URL scheme 替换为 `[url-redacted]`、32+ 位 hex/base64 token 串替换为 `[token-or-b64-redacted]`、控制字符清理和 120 字符截断。
- **持久化本地安全审计（`bridge/AuditRecordStore.kt`）**：在 App 私有 `filesDir/audit/`（`PathSafety.normalizePrivateDirectory` + `resolveChild` + `assertWithinDirectory` + 拒绝 symlink）维护 JSONL 文件 `audit-log.jsonl`，单文件超过 `maxBytes`（默认 256 KiB）轮转为唯一历史段 `audit-log.1.jsonl`（磁盘上界约 `2 * maxBytes`，防止审计日志自身撑满磁盘）。记录事件：`bridge_service_created`、`bridge_service_started`（只记端口号）、`bridge_service_stopped`、`job_submitted`（`jobId`、`createdAt` 时间戳、`sourceUrlSha256`（64 位 hex）、`scriptVersion`、`coverageClass`、`lossEntries`、`totalPages`）、`job_settled`（每任务 `AtomicBoolean` 保证只记一次：`jobId`、终态 `state`、`lossCount`、页数计数、`attestationStatus`、`coverageClass`）。写入前字段名/值经脱敏清洗：`jobId` 严格匹配 UUID 正则（`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`）时原样保留以保证 `job_submitted`/`job_settled` 可按作业关联，其余非 `Sha256` 字符串字段仍经 `redactForLog` 清洗（`Sha256` 字段强制 64 hex 校验）；`record()` 将路径校验、构造、脱敏与写入置于同一 `try/catch` 异常隔离块，审计失败仅打固定脱敏 `Log.w`（不带 Throwable/堆栈）绝不对外抛出，`JobStore` 调用审计走安全包装，各终态（含 `scheduler`/`executor` 提交被拒绝置 `FAILED`（固定 reason `"Job scheduling failed"`）、排队即取消）共用 `AtomicBoolean` once-guard 保证每任务恰好一条 `job_settled`，并在 `settled.countDown()` 前完成该次审计；**不写来源 URL 原文、页面正文、令牌或原始异常消息**。`AuditRecordStoreTest` 纯 JVM 测试验证 JSONL 合法性、轮转上界与秘密零泄漏。

### 9.3 路径、文件名、存储与完整性

- `core/PathSafety.kt`：`safeOutputFileName` 用 Unicode 字母数字与 `._-` 白名单清洗（其他字符折叠为 `-`、去首尾 `-.`、限长，空则回退 `PDF-Blitzkrieg`）；`resolveChild` 拒绝 `..`、`.`、`/`、`\`、NUL/控制字符并要求 canonical parent 等于 base canonical；`normalizePrivateDirectory` 拒绝 symlink 并规范化 `mkdirs`；`assertWithinDirectory` 要求 canonical target 严格位于 canonical base 子路径下且非目录。`PdfWriter` 中间文件经 `File.createTempFile(".native-"/".linked-"/".semantic-", ".pdf", workDir)` 在私有工作目录创建，释放时删文件并注销 `PdfWorkRegistry`。
- 导出位置：用户在 Downloads 的成品 PDF（MediaStore `IS_PENDING` 事务提交，失败/取消 `abort` 回滚删除未完成行）由用户主动导出；这是用户要求的可移植明文 PDF 交付物。临时原生 PDF 与后处理中间文件只存 App 私有 `cacheDir` 工作子目录并在完成/异常时删除，另有启动孤儿清理 `OutputStore.cleanupOrphans` 与界面「清理临时文件」按钮。设备静态加密依托 Android 平台 FBE（设备锁屏密钥保护数据分区），不谎称对 Downloads 里的用户 PDF 做了应用层密码加密。
- **供应链锁定与扫描（SD-10/A06）**：
  - Gradle 根 `build.gradle.kts` `allprojects { dependencyLocking { lockAllConfigurations() } }`，提交 `core/gradle.lockfile`、`bridge/gradle.lockfile`、`app/gradle.lockfile` 以及 `benchmark/runner/gradle.lockfile`、`benchmark/inspector/gradle.lockfile`（共 5 个模块锁文件）；`cve_scan.py` 同步收集二级目录 `*/*/gradle.lockfile`；本地实测不带 `--write-locks` 的 `assembleDebug`、各 `assembleDebugAndroidTest`、`:benchmark:runner:assembleDebug`、全套 JVM 测试与 `licensesCheck` 在严格锁文件下通过。
  - npm `userscript/package-lock.json` 与 `benchmark/package-lock.json` 每个包条目带 `integrity`（`sha512-`/`sha1-`），`cve_scan.py` 强制检查缺失 integrity 即退出非零。
  - npm `dev: true` 的构建/测试期执行依赖（如 `esbuild`、`typescript`、`puppeteer-core`）在 `cve_scan.py` 中归为可执行 scope **`build-or-test`**（清单条目额外保留 `npmDev: true`；跨 lockfile 合并时若任一出现为 `dev: false` 则保守归 `runtime`），纳入 `--fail-on-executable-vuln` 阻断范围与 `cleanExecutableScopes` 判定。
  - 真实 OSV 扫描脚本 `verifier/tool/cve_scan.py`（走代理、硬超时、失败重试上限、失败即非零退出绝不伪造 PASS）输出 `benchmark/v040/results/cve-scan.json` 与 `dependency-inventory.json`：**`cve-scan.json`** 含 `status`、`cleanAllScopes`/`cleanRuntime`/`cleanExecutableScopes`、包计数、`lockFileSha256`（锁文件 SHA-256 映射）、`batchResponseSha256`（OSV `querybatch` 响应 SHA-256）与各漏洞详情 `vulnerabilityDetailSha256`；**`dependency-inventory.json`**（SBOM 式依赖清单）含 `dependencies`（每项 `ecosystem/name/version/scope/sourceLocks`）、`gradleLockFiles` 与 `inventorySha256`（计算口径：`sha256(json.dumps(dependencies, sort_keys=True).encode("utf-8"))`，Python `json.dumps` 默认分隔符），附 `--fail-on-executable-vuln` 可执行依赖漏洞阻断开关（退出码：`0` 成功、`2` 输入/前置条件错误、`1` OSV 网络/协议错误、`4` 可执行 scope 命中漏洞）。
  - **`cve_scan.py` 防假绿 fail-closed 前置门禁**（全部在发起任何 OSV 请求前判定，失败写 `status:"FAILED"`、`cleanAllScopes=false`、`cleanRuntime=false`、`cleanExecutableScopes=false` 报告并 exit 2，绝不写清洁结论）：`--repo` 不存在或不是目录、或没有任何可查询依赖（Gradle lock 无包且 npm lock 无 `node_modules/` 条目）→ `errorCode="NO_INPUT"`；显式传 `--runtime-gavs` 但文件不存在/不可读/非合法 JSON 列表 → `errorCode="RUNTIME_GAVS_INVALID"`；存在 Maven/Gradle 依赖却未传 `--runtime-gavs`（无论是否加 `--fail-on-executable-vuln`）→ `errorCode="RUNTIME_SCOPE_UNKNOWN"`（附 `runtimeScopeUnknown: true`），绝不把未知运行时 scope 混入其他 scope 后虚报 `cleanRuntime=true`；仅纯 npm 仓库（无 Maven 依赖）未传 `--runtime-gavs` 时按 npm `dev=false` 包作 runtime 判定。`--runtime-gavs` 文件为 JSON 数组（元素为 `"group:name:version"`、`"group:name@version"` 或 `{"group","name","version"}` 对象）。
  - **STR 审计与校验器同步加固**：`security_audit.py` 的明文网络安全配置检查从 `AndroidManifest.xml` 的 `android:networkSecurityConfig`（`@xml/<name>`，严格校验名称 `[A-Za-z0-9_.]+` 无路径穿越）解析实际引用 XML 再做配置判定（缺属性/非法值/目标缺失或解析失败判 `fail` 不崩溃）；`sbomInventoryPresentWithHash` 真正解析 `dependency-inventory.json` 非空依赖列表/必需字段、重算 `inventorySha256` 并与 `cve-scan.json` 中 64 位 hex 的 `lockFileSha256` 及 `gradleLockFiles` 一致性交叉核验。`cve_scan` 的依赖检查、`clean_runtime` 与 `clean_executable` 全部通过且当前 lockfile 哈希匹配才判 SD-10 pass。
  - **实测治理与如实披露的边界**：首扫实测发现 `pdfbox-android` 传递 BouncyCastle `1.72` 打进 APK 且有 13 个 CVE（含 CRITICAL），已升级到 OSV 验证 0 漏洞的 `bcprov/bcpkix/bcutil-jdk18on:1.85`（并同步 `NOTICE` 与 `licensesCheck` 通过）；`org.json` 测试依赖升到 `20260719`，单测 `guava` 升到 `33.7.2-jre`；npm `parse5` 用 `overrides` 钉到 `8.1.1`，`benchmark` 的 `puppeteer-core` 升到 `26.3.0` 去掉无修复版的 `extract-zip` 及 `basic-ftp`/`zod`。最终 OSV 复扫：**`cleanRuntime=true`（运行时 0 漏洞）、`cleanExecutableScopes=true`（可执行编译/单测/androidTest 类路径 0 漏洞）**。复扫仍有 **65 条 `metadata-or-internal-tooling` 记录**（全部在 JSON `configurations` 字段列出精确配置名：只出现在 Gradle `implementationDependenciesMetadata`/`testImplementationDependenciesMetadata` POM 元数据声明配置与 `_internal-unified-test-platform-*` 设备测试插件内部配置，**不打入 APK、不在 JVM 单测/App 类路径；但 `_internal-*`（尤其 `_internal-unified-test-platform-*`）会解析在仪器测试宿主进程加载执行的 UTP host plugins（如 host-retention/emulator-control），并非仅在元数据阶段出现**。这些残余属于**明确保留排除在 `--fail-on-executable-vuln` 硬门禁之外的宿主可执行残余风险（策略 B，`excludedResidualRisk.includedInExecutableGate=false`、`mayExecuteOnHostInUtpTasks=true`）**，并在 `cve-scan.json`/`excludedResidualRisk` 与 STR notes 中醒目标注），本文与发布说明**如实披露这些残余记录而不宣称整个 lockfile 零条目命中**。
  - 产物完整性：`core` `verifyVisualTextFont` 任务在每次 `preBuild` 校验 `blitzkrieg_text.otf` 字节数与 SHA-256 精确匹配 `core/tools/visual_text_font_source.json`；用户脚本构建后 SHA-256 写入分发仓固定 commit 安装说明与 Release；debug APK 的 SHA-256 与签名证书 SHA-256 写入 prerelease 正文与 `.sha256` 附件（APK 不入 git）。

### 9.4 STR 22 条逐条目标判定规则（由 `verifier/tool/security_audit.py` 自动核验）

判定规则遵循恢复指南 §6 硬指标「**22 条合规无 fail**」，并以 v4 G6 精神让每个 `pass`/`na` 有代码/测试/扫描证据（`partial` 也只允许在有明确控制边界时审慎使用，本版目标为 `fail=0` 且优先做到全部 `pass` 或有依据 `na`）。逐条状态与证据由 `verifier/tool/security_audit.py` 基于真实文件检查、配置解析、JUnit 测试类名引用、AndroidManifest XML 解析和最新 `cve-scan.json` 结果生成 `benchmark/v040/results/security-audit.json`：

- 6 项原 fail（`SD-07`、`SD-09`、`SD-10`、`A03`、`A06`、`A09`）必须在脚本中实测为 `pass`（或规范允许的有依据 `na`），否则脚本 `failCount > 0` 非零退出。
- 9 项原 partial（`SD-02`、`SD-05`、`SD-06`、`SD-08`、`A01`、`A02`、`A04`、`A05`、`A08`）由脚本按 §9.1–§9.3 对应控制是否存在且测试覆盖来判定（控制控制点、存储与明文残余边界如上各节明示，不做超事实宣称）。
- 7 项原 na（`SD-01`、`SD-03`、`SD-04`、`SD-11`、`SD-12`、`A07`、`A10`）中：`SD-01`（桥已监听 loopback，具备 token 常量时间认证）与 `SD-03`（本地会话令牌随机生成、私有存储、无硬编码密钥）具备实际控制，按 `pass` 给出证据；`SD-04`（仅内核回环无网络链路、无服务间 TLS 通信，外部页面 TLS 由浏览器负责）、`SD-11`（无管理后台）、`SD-12`（无 LLM/Agent 组件）、`A07`（无用户账户体系；本地 bearer token 熵 256 位且恒定时间比对）、`A10`（桥和 App **从不根据传入 URL 发起网络抓取**——`Contract` 明确 "No URL is ever dereferenced"，图片以 Base64 数据随契约上传，外链图片 URL 只由浏览器侧用户脚本加载）为有明确架构依据的 `na`（A10 由源码扫描确认桥/core PDF 路径无按 URL 发 HTTP 请求的逻辑佐证）。

---

## 10. 验收门禁 G1–G6、测试矩阵与固定结论

### 10.1 测试与验证矩阵

- **JVM / Robolectric**：`:core:testDebugUnitTest`（含 `ContractParserTest`、`CoreContractHardeningTest`、`ContractV4Test`、`ContractParityTest`（8 个 v4 fixture，其中 7 个为本机 Chrome 160 `export_contract_parity.py` 实时导出，`ctrip-v0316-trimmed.json` 保留原元素数据仅将版本与 v4 元数据字段迁移到 v4，本文如实区分）、`DirectLinkValidationTest`、`PagePreparerEdgeTest`、`StructuredPagePreparerTest`（统一 scale 基线 2 失败转绿）、`DisplayListV2RenderTest`、`PdfLinkPostProcessorTest`、`PdfSemanticPostProcessorTest`（独立桌面 PDFBox 2.0.31 回读）等）与 release 变体 `testReleaseUnitTest`；`:bridge:testDebugUnitTest`（含 `BridgeContractTest`、`BridgeRobustnessTest`、`JobStoreTest`、`BridgeW17SecurityTest`、`AuditRecordStoreTest`）；`:app:testDebugUnitTest`。唯一预期跳过：ADR-001 白名单 `RobolectricPdfSpikeTest#pdfDocumentBytesRoundTripThroughIndependentPdfBox`（保留 `@Ignore` 不删不改）。
- **TS**：`npm run typecheck`、`npm test`（Node 测试覆盖旧回归 + Q1 各分支 + Q3/Q4/Q5 + 视觉完备 fail-closed 与 `FORCED_SPLIT` + W16 反证回归集）、`npm run build` 且 `userscript/dist/Blitzkrieg-Extractor.user.js` 与 `app/src/main/res/raw/blitzkrieg_extractor_user.js` 逐字节一致，`dist/` 只有正式脚本。
- **androidTest 与 `adb`**：`assembleDebug` 与 `assembleDebugAndroidTest` 编译打包通过；因 `adb devices` 为空，**所有 Android instrumentation 测试执行均为 `NOT_RUN`**（不拿 JVM/Robolectric 或编译成功冒充真机 instrumentation 通过）。
- **W16 反证回归**：TS `test/v040-w16.test.mjs` + 浏览器 `benchmark/v040` 探针实测共同固化。
- **verifier**：官方 `verifier/tool/clean_build.py` 干净隔离构建；新建可运行 profile `verifier/releases/v0.4.0-rc.1.json` 用活跃入口 `verifier/tool/verify_release.py` 执行（只读保留冻结的 `verifier/v1..v6`、根 `verifier/verify_artifact.py`、`evidence-baseline.json` 与历史 `v0.3.*.json`，均不调用/不修改根 `verify_artifact.py`；历史 `verifier/runs/` 最大编号 351 不改，新运行留痕用 ≥352 新前缀）；`licensesCheck` 与 `reuse==6.3.0` `reuse lint` 通过；`verifier/tool/security_audit.py` 输出 STR 22 条报告且 `failCount=0`。
- 历史基线保全口径（精确事实）：`evidence-baseline.json` 共 655 个键，其中 **603 个为 `git ls-files` 跟踪的历史文件**（实测 603/603 SHA-256 与大小零改动，`in117` 原字节与无末尾换行检查通过）；另 **52 个从未进入 git 历史**（`git rev-list --all --objects` 路径命中 0、`git ls-files` 不含：15 个 `.gitignore` 忽略的 `benchmark/results/**/*.pdf` 与 37 个早期 `verifier/runs/` 图片/PDF/日志，属原作者机器未跟踪本地产物），在任何 fresh git clone 中均不存在（`missing=52`）。因此原封不动的 `verify_release.py`（遍历全部 655 键）在 fresh clone 上该项输出 `changed=0, missing=52` 判 `FAIL`、整体 `result="FAIL"`；我们**不修改验证器或基线清单、不伪造字节**，如实记录并报告。

### 10.2 门禁 G1–G6 当前真实状态（诚实声明）

| 门禁 | 含义 | 本机状态 | 依据 |
|---|---|---|---|
| G1 | v0.3.34 目标真机 PDF 基线 | **`NOT_RUN`** | 无目标 Android 设备/云真机；`has_v0334_pdf` 未补。绝不用桌面 PDF 冒充 |
| G2 | 17 样本采集覆盖 | **`NOT_RUN`（原始 17 样本未重跑）**；本地重建样本与 fixture 另有实测 | 原始线上 17 样本证据包不在本机；报告显式写“非原始证据包重跑” |
| G3 | 探针/契约审计（含颜色、组透明度、层叠、分页 bbox） | 桌面 Chrome 160 + JVM 契约层实测（结果见 `benchmark/v040/results/`）；真机渲染验收未测 | 探针 6/6、`.stack` 顺序、placed text bbox、Kotlin parser parity 实测 |
| G4 | v0.4.0 修复验收 | **部分实测（桌面重建样本/契约/JVM 层），设备验收 `NOT_RUN`** | A1–A7 与探针在桌面重建集上的结果逐项写入报告；不声称真机 E_* 已达标 |
| G5 | 跨阅读器真机矩阵 | **`NOT_RUN`** | 无 Android 设备与多阅读器环境；桌面 PyMuPDF/PDFBox 双光栅器对照只作参考渲染记录，不替代 G5 |
| G6 | STR 安全合规（22 条） | `v0.4.0-rc.6` 重扫实测为 **15 pass + 5 na + 2 fail**（SD-10 `osvCleanExecutableScopes`、A06 `executableScopeCveZero`：2026-12-31 OSV 新增 4 条 `ws@8.23.1` 公告，位于 `benchmark/package-lock.json` 的 puppeteer-core 开发依赖 `build-or-test`；`cleanRuntime=true`、`runtimeFindingCount=0`）；`metadata-or-internal-tooling` 65 条残余与 `G1/G5` 缺口列明，不伪造 0 fail | `benchmark/v040/results/security-audit.json` 与 `cve-scan.json` |

**总准出裁决（固定，不因桌面局部 PASS 改变）**：**证据不足，暂不能准出/关单**。`v0.4.0-rc.1` 以 GitHub **prerelease** 发布内部验证 debug APK 与 SHA-256，不合并 `main`；分发仓更新按固定 `scriptCommit` 两提交进行，并在 README 标明 Contract v4 与 App ≥0.4.0-rc.1 要求及证据不足提示。

### 10.3 本机最终实测数据（历史批次：2026-12-31 `v0.4.0-rc.5` 携程截断修复与版本同步批次真实执行后回填）

> **本节口径**：以下数字与哈希对应 `feat/v0.4.0` 当前 `v0.4.0-rc.5` 源码快照（App `versionName=0.4.0-rc.5` / `versionCode=45`，桥 `EXPECTED_SCRIPT_VERSION`、脚本 `@version`/`package.json` 与 `SCRIPT_VERSION` 全部 `0.4.0-rc.5`），在本容器新跑的干净隔离构建 `400-v040` 与官方 `verify_release` `401-v040` 实测（`collect_build_inputs` 与 `inputManifest` **113** 项一致）。已发布的 `v0.4.0-rc.1` / `v0.4.0-rc.2` / `v0.4.0-rc.3` / `v0.4.0-rc.4` **tag 与 prerelease 资产全部不动**（`rc.3` 仍指 `01c5f29b…`，`rc.4` 仍指 `a492895…`），`rc.5` 为新独立 annotated tag 与新 prerelease；分发仓 `rc.5` 同步采用两次新提交固定新的 `scriptCommit`，旧 `scriptCommit`（含 `rc.4` 的 `7d5bd62f…`、`rc.3` 的 `26857cb4…`）不改写；主仓 `main` 仍为 `3146d213…`、PR #7 保持 open/unmerged。固定准出结论仍为 **证据不足，暂不能准出/关单**。

- **脚本正式构建（六方字节一致）**：`@version 0.4.0-rc.5`，**502,412 B**，SHA-256 **`f8661497b578a3dfbb1456ac213df7afa1d63c8d73d8417acffc0ce22ec20179`**，Git blob `3abf25a96f6286e1c7dfa3c1c50f158597afe95d`（`dist` = `raw` = 干净构建产物 = `400` 本地 APK 内嵌脚本；`script.version` profile 字段同步为 `0.4.0-rc.5`）。
- **TS / JVM**：`tsc --noEmit` PASS；TAP **`354/354`**（fail 0、skipped 0，含版本四字段一致守卫与内层壳横向宽保持回归）；`clean_build` debug XML 与离线双变体一致：Core **134**（skip 1 仅 ADR-001）、Bridge **43**、App **6**，`requiredTestCases` **182** 个非跳过用例全过；8 份 parity 全过 `ContractParser` 与 `validate_contract_v4_rules`（0 错误）。
- **官方干净构建（`400-v040`，`ws=/tmp/pdfb-v040-clean-ws-r5-400`）**：`localOk=true`，**113** 个输入双向 manifest 相等；总耗时 **299,473 ms**（Gradle 步 **182,982 ms**），`BUILD SUCCESSFUL`。本地 APK **20,571,486 B**、SHA-256 **`3ff3a6f49c79583bfde4a2041a729405a0253e5fb4e9c8ff78058a291afd959e`**；`aapt2` badging **`versionCode='45' versionName='0.4.0-rc.5'`**；证书 SHA-256 **`ad0db4b0ff4418e86a53208297d499529cada5c61aa70656338f8f7d0173c18f`**。
- **官方 `verify_release.py`（未改一行，报告 `verifier/runs/401-v040-release-verification-result.json`）**：`result="FAIL"`（exit 1）、`deviceInstrumentation="NOT_RUN"`；**8/9 PASS**（`verifier_tool_self_tests` **48/48** PASS、`ran=48`），唯一 `protected_117` 报 `changed=0, missing=52`（`baselineFilesVerified=655`）。冻结验证器与已跟踪历史 runs `git diff` 均为 0。
- **benchmark-v2（凭证 `399-v040-run-benchmark-v2` exit 0，非原始证据包重跑）**：`version="0.4.0-rc.5"`，`localVerificationAllPassed=true`（`cdpSessionRebuilds=0`，样本 **9/9**、负面集 **4/4**、模式/受信任面 **4/4**）；A6 `coverageRatio=0.5865662999420961`；A7 `mad255=0.0`（本轮 `399` 精确零值，与 `391`/`387` 非零值分开标注）、`pdfAudit` `worstMADNormalized=0.0`。
- **W17 / 供应链 / 合规与真实网站实测**：STR 22 条 `17 pass + 5 na + 0 fail`；重导 50 GAV 后真实 OSV `cleanRuntime=true`、`cleanExecutableScopes=true`（残余 65 条在 `metadata-or-internal-tooling` 披露）；`licensesCheck` PASS；`reuse lint` PASS；工具自测 **48** 项、benchmark helper **28** 项全 OK；安装树门禁 `402` exit 0。本机 Chrome 实开 `https://www.ctrip.com/` 桌面页端到端采集 `sourceWidth=1193`（覆盖右边界 1175），2 页、`coverageRatio=1`、`textBboxCrossings=0`，经真实 `Workflow.loadImages` 入库后 `validate_contract_v4_rules` **0 错误**且 DOM 完全恢复。
- **本批改动范围与保护边界**：修复内部页面滚动壳钉宽与 `capturePageWidth` 展开期漏识别导致的横向右侧截断，并将四处版本字段同步为 `0.4.0-rc.5`（`versionCode=45`）。冻结文件与已跟踪历史 runs `git diff` 均为 0（仅新增 `399`–`402` 留痕）。非强推快进推送 `feat/v0.4.0`，新建独立 tag `v0.4.0-rc.5` 与 prerelease，两次新提交同步分发仓；不修改 `rc.1`–`rc.4` tag/资产/旧 `scriptCommit`，不合并 `main`。准出结论恒为 **证据不足，暂不能准出/关单**。

### 10.4 本机最终实测数据（历史批次：2026-12-31 `v0.4.0-rc.6` 透明模块防跨页/纯线性渐变矢量色带/酒店推荐说明批次真实执行后回填）

> **本节口径**：以下数字与哈希对应 `feat/v0.4.0` 当前 `v0.4.0-rc.6` 源码快照（App `versionName=0.4.0-rc.6` / `versionCode=46`，桥 `EXPECTED_SCRIPT_VERSION`、脚本 `@version`/`package.json` 与 `SCRIPT_VERSION` 全部 `0.4.0-rc.6`），在本容器新跑的干净隔离构建 `404-v040` 与官方 `verify_release` `405-v040` 实测（`collect_build_inputs` 与 `inputManifest` **113** 项一致）。已发布的 `rc.1`–`rc.5` **tag 与 prerelease 资产全部不动**；主仓 `main` 仍为 `3146d213…`、PR #7 保持 open/unmerged。`rc.6` 已按用户确认发布：annotated tag `v0.4.0-rc.6` 指向 `43b30250a7e741be052d2bb83c29acda0971d647`，GitHub prerelease id `504718948`（`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.6`）；分发仓 `scriptCommit` `6b0b9c3fc83557dbcf9eda8131b3f10412d9c8ee`、README 提交 `3153eca53363a25f3a27e28c9e2ec6878281db2d`。固定准出结论仍为 **证据不足，暂不能准出/关单**。

- **脚本正式构建（六方字节一致）**：`@version 0.4.0-rc.6`，**522,429 B**，SHA-256 **`a279bdc04ed1aef9bf972e610a79e66475ec288993ba6c03b891e541b8d129f7`**，Git blob `3fc8ba73ecdd114d4ae8da3a4f5847ad2be199c6`（`dist` = `raw` = 干净构建产物 = `404` 本地 APK 内嵌脚本；`script.version` profile 字段同步为 `0.4.0-rc.6`）。
- **TS / JVM**：`tsc --noEmit` PASS；TAP **`358/358`**（fail 0、skipped 0；新增 `v040-rc6.test.mjs` 4 项 + 版本四字段同步守卫）；`clean_build` debug XML：Core **134**（skip 1 仅 ADR-001）、Bridge **43**、App **6**，`requiredTestCases` **182** 个非跳过用例全过；8 份 parity fixtures 全过 `ContractParser`（7 份 real-Chromium fixtures 重导）。
- **官方干净构建（`404-v040`，`ws=/tmp/pdfb-v040-clean-ws-rc6-404`）**：`localOk=true`，**113** 个输入双向 manifest 相等；总耗时 **229,918 ms**（Gradle clean 14,596 ms + 构建步 130,422 ms），`BUILD SUCCESSFUL`。本地 APK **20,575,522 B**、SHA-256 **`8d176332290b92f0ff73b9e4d1a7f895617a0053348a51e2d4a1103d11e76c47`**；`aapt2` badging **`versionCode='46' versionName='0.4.0-rc.6'`**；证书 SHA-256 **`327dd143ad3afab3a8fa52ebdc399afedffab40f68763dd9084781f9b7173c7a`**（本容器新 debug 密钥库，覆盖旧包前需卸载）。
- **官方 `verify_release.py`（未改一行，报告 `verifier/runs/405-v040-release-verification-result.json`）**：`result="FAIL"`（exit 1）、`deviceInstrumentation="NOT_RUN"`；**8/9 PASS**（`verifier_tool_self_tests` **48/48** PASS、`ran=48`），唯一 `protected_117` 报 `changed=0, missing=52`（`baselineFilesVerified=655`）。
- **benchmark-v2（凭证 `403-v040-run-benchmark-v2` exit 0，非原始证据包重跑）**：`version="0.4.0-rc.6"`，`localVerificationAllPassed=true`（`cdpSessionRebuilds=0`，样本 **9/9**、负面集 **4/4**、模式/受信任面 **4/4**、`W2_GO`）；A6 `visualCoverageRatio=0.5657708628005658`；A7 `mad255=0.0`、`deltaGt8Ratio=0.0`、`pdfAudit worstMADNormalized=0.0`。
- **真实线上携程回归与酒店推荐说明**：本机 Chrome 实开 `https://www.ctrip.com/`（viewport 1070×844）采集 `sourceWidth=1193`、2 页、`finalHeightPx=3043`、`coverageRatio=1`；第 2 页「企业商旅」标题（y=1）与正文「一站式企业差旅服务」（y=61）**同页**；「酒店推荐」仅 3 张可见卡为源站当前帧第 4–6 张 `visibility:hidden` 的忠实结果；搜索横幅纯线性渐变产出 129 段矢量色带 rect。
- **W17 / 供应链与合规（如实披露）**：OSV 重扫 `cleanRuntime=true`、`runtimeFindingCount=0`、`metadata-or-internal-tooling` 65 条披露；因 2026-12-31 新增 4 条 `ws@8.23.1`（`benchmark/package-lock.json` 的 puppeteer-core 开发依赖，`build-or-test`）公告，`cleanExecutableScopes=false`、`executableFindingCount=4`，STR 22 条 **15 pass + 5 na + 2 fail**（SD-10 / A06）；本轮不升级 benchmark 开发依赖（超出三处定向改善范围）。工具自测 **48/48**（verify_release 实测 `ran=48`）；安装树门禁 `406` exit 0（`packagesChecked=69`）。
- **本批改动范围与保护边界**：仅改 `structured.ts`（Leg 10/11 + 纯线性渐变矢量色带）、新增 `v040-rc6.test.mjs`、调整 3 个把 `linear-gradient` 当复杂背景触发器的测试夹具与 fixture 08、版本四处同步 `0.4.0-rc.6`、重导 parity、刷新 OSV 扫描结果与文档/profile/STATE；冻结验证器与历史 runs 原样保留（仅新增 `403`–`406` 留痕）。
### 10.5 本机最终实测数据（历史批次：2026-12-31 `v0.4.0-rc.7` 多层纯线性渐变与分页候选池批次真实执行后回填）

> **本节口径**：对应 `feat/v0.4.0` 当前 `v0.4.0-rc.7` 源码快照（App `versionName=0.4.0-rc.7` / `versionCode=47`，桥/脚本四处字段同步 `0.4.0-rc.7`），本容器新跑 `408-v040-run-benchmark-v2`、`410-v040` clean_build、`411-v040` verify_release、`412-v040` 安装树门禁（`407`/`409` 因新容器缺 PDFBox 缓存/离线单测运行依赖失败，留痕保留；`410` 输入 **113** 项一致）。`rc.1`–`rc.6` 已发布 tag/资产与分发仓旧 `scriptCommit` 全部未动；主仓 `main` 仍为 `3146d213…`、PR #7 open/unmerged；rc.7 已按用户确认于 2026-12-31 发布：tag `v0.4.0-rc.7` 指向 `cc26bc201385ccc55bc2a72561bfcba7267c7bad`，prerelease id `504810810`（`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.7`），分发仓 `scriptCommit` `eb4780bcc345766d8a98026f9f8903c5ca152eda`、README 提交 `5670014bfcc940bb7ac8219d1d327ef39b3cb5da`。固定准出结论仍为 **证据不足，暂不能准出/关单**。

- **脚本**：`@version 0.4.0-rc.7`，**527,038 B**，SHA-256 **`f8b8ca6155f89fd23e09fbb34ec29fa2bac62d6494e48a4127bd61da4bc4c077`**，Git blob `894f83875914ee9f568b3834e18731fe95fb6878`（`dist`=`raw`=`410` APK 内嵌六方一致）。
- **TS / JVM**：`tsc --noEmit` PASS；TAP **361/361**；`clean_build` debug XML：Core **134**（skip 1 ADR-001）/Bridge **43**/App **6**，必需用例 182 全过。
- **clean_build `410-v040`**：`localOk=true`，`ws=/tmp/pdfb-v040-clean-ws-rc7-410`，113 输入双向相等，总耗时 **230,681 ms**（clean 10,861 ms + 构建 133,304 ms）；APK **20,576,554 B**、SHA-256 **`a89be19785380d6c8601a66e0f1ec4cfe7413dbead2cc4ff207199179656bf03`**、证书 **`f50f4b917c59cc516e641cd3e6c9c495d7df2d0e65996bde8caac4f654967aa7`**、badging `versionCode='47' versionName='0.4.0-rc.7'`。
- **`verify_release` `411-v040`**：`result="FAIL"`（exit 1）、`deviceInstrumentation="NOT_RUN"`；**8/9 PASS**（工具自测 48/48，TAP 361/361），唯一 `protected_117` 报 `changed=0, missing=52`（`baselineFilesVerified=655`）。
- **benchmark `408-v040`**：exit 0，`version=0.4.0-rc.7`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`；A6 `visualCoverageRatio=0.5657708628005658`；A7 `mad255=0.0`/`deltaGt8Ratio=0.0`、`pdfAudit worstMADNormalized=0.0`。
- **真实线上携程**：Chrome 1070×844 实开 `https://www.ctrip.com/`：`sourceWidth=1193`、2 页、`finalHeightPx=3043`、`coverage=1`；第 2 页「企业商旅」标题 y=1 与正文 y=61 同页；page1 fallback **6→4**、rect 484→613，AI行程助手/旅游地图多层纯线性渐变卡由 666×148 位图 fallback 改为矢量色带+纯色内层；总 fallback 20→18。
- **安全/供应链如实披露**：OSV 重扫 `cleanRuntime=true`、0 runtime finding；`ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）4 条公告仍致 `cleanExecutableScopes=false`，STR **15 pass + 5 na + 2 fail**（SD-10/A06），metadata/internal 残余 65 条披露；未扩范围升级 benchmark 依赖。

### 10.6 本机最终实测数据（2026-12-31 `v0.4.0-rc.8` SonarQube Cloud 实采保真修复批次真实执行后回填）

> **本节口径**：对应 `feat/v0.4.0` 当前 `v0.4.0-rc.8` 快照（App `versionName=0.4.0-rc.8`/`versionCode=48`，桥/脚本四处字段同步 `0.4.0-rc.8`），本容器新跑 `413-v040-run-benchmark-v2`、`414-v040` clean_build、`415-v040` verify_release、`416-v040` 安装树门禁；`414` 输入 **113** 项一致。`rc.1`–`rc.7` tag/资产与分发仓旧 `scriptCommit` 全部未动；`main` 仍 `3146d213…`、PR #7 open/unmerged；rc.8 已按用户确认于 2026-12-31 发布：tag `v0.4.0-rc.8` 指向 `9bbf69d9b6a358b212f5f8be61c357ddd65fad1c`，prerelease id `504897025`（`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.8`），分发仓 `scriptCommit` `169b8131fb07c66ba4e06183a2fd31c01af12d30`、README 提交 `be08330977f12f7cec167b5759ce07e8d8ffb90a`。固定准出结论仍为 **证据不足，暂不能准出/关单**。

- **脚本**：`@version 0.4.0-rc.8`，**529,616 B**，SHA-256 **`006dfbcbd80f8b7e1daae4c24a3e96cccc577ba11970177f84a28405465c4311`**，Git blob `59ea77d75de29c9451a48dcaf7767af5ddc0cba3`（`dist`=`raw`=`414` APK 内嵌六方一致）。
- **TS / JVM**：`tsc --noEmit` PASS；TAP **364/364**；clean_build XML Core **134**（skip1 ADR-001）/Bridge **43**/App **6**，必需用例 182 全过。
- **clean_build `414-v040`**：`localOk=true`，`ws=/tmp/pdfb-v040-clean-ws-rc8-414`，113 输入双向相等，总耗时 **246,075 ms**（clean 11,306 ms + 构建 118,586 ms）；APK **20,577,198 B**、SHA-256 **`c6e1bfe16ef5ed301454574e86d8c10dd96d0e1d2c6804efbb5170371ee1598d`**、证书 **`9036804b427723d06c4958d74c36ac56da0b38e91adb25212fabe3e2c586ac3c`**、badging `versionCode='48' versionName='0.4.0-rc.8'`。
- **`verify_release` `415-v040`**：`result="FAIL"`（exit 1）、`deviceInstrumentation="NOT_RUN"`；**8/9 PASS**（工具自测 48/48，TAP 364/364），唯一 `protected_117` 报 `changed=0, missing=52`（`baselineFilesVerified=655`）。
- **benchmark `413-v040`**：exit 0，`version=0.4.0-rc.8`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`；A6 `0.5657708628005658`；A7 `mad255=0.0`/`deltaGt8Ratio=0.0`、`pdfAudit worstMADNormalized=0.0`。
- **SonarQube Cloud 复采验证**：670×844 源站 14 页；「浏览计划」按钮 rect 394×48 `#0A0A0A` 恢复；关闭 `<details>` FAQ 答案文本不再进入契约（仅展开项保留）；汉堡 3 条 16×2 rect 恢复；`clipPathIsFullRect` 全矩形/部分裁剪单测通过。
- **安全/供应链如实披露**：OSV 重扫 `cleanRuntime=true`、0 runtime finding；4 条 `ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）公告仍致 `cleanExecutableScopes=false`，STR **15 pass + 5 na + 2 fail**（SD-10/A06），metadata 残余 65 条披露；未扩范围升级 benchmark 依赖。

### 10.7 本机最终实测数据（2026-12-31 `v0.4.0-rc.9` 嵌套 SPA 应用外壳裁切祖先展开批次真实执行后回填）

> **本节口径**：对应 `feat/v0.4.0` 当前 `v0.4.0-rc.9` 快照（App `versionName=0.4.0-rc.9`/`versionCode=49`，桥/脚本四处字段同步 `0.4.0-rc.9`），本容器新跑 `417-v040-run-benchmark-v2`、`419-v040` clean_build、`420-v040` verify_release、`421-v040` 安装树门禁；`419` 输入 **113** 项一致。`418-v040-*` 因工具通道轮询中断仅留下 userscript typecheck/test/build 日志（3 步 exit 0，无构建结果/工作区），留痕保留未覆盖。`rc.1`–`rc.8` tag/资产与分发仓旧 `scriptCommit` 全部未动；`main` 仍 `3146d213…`、PR #7 open/unmerged；rc.9 已按用户确认于 2026-12-31 发布：tag `v0.4.0-rc.9`（对象 `84a259f93642036697628f58da92b98a93d1d7f2`）指向 `bd558866d2f62ddbee974fd2ea79a31007eb5be1`，prerelease id `505858605`（`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.9`），分发仓 `scriptCommit` `eb29ab36065996fd8fadfafdc51e1979024ada40`、README 提交 `0a5cef75a20c3819b1115794475132f194b63f87`。固定准出结论仍为 **证据不足，暂不能准出/关单**。

- **脚本**：`@version 0.4.0-rc.9`，**531,954 B**，SHA-256 **`04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`**，Git blob `1fc9a23ed4a96c19e21bc3094f3efa36dab30a39`（`dist`=`raw`=`419` APK 内嵌六方一致）。
- **TS / JVM**：`tsc --noEmit` PASS；TAP **365/365**（含新增嵌套 SPA 壳展开/偏移复位 jsdom 回归）；clean_build XML Core **134**（skip 1 ADR-001）/Bridge **43**/App **6**，必需用例 182 全过。
- **clean_build `419-v040`**：`localOk=true`，`ws=/tmp/pdfb-v040-clean-ws-rc9-419`，113 输入双向相等，总耗时 **403,589 ms**（clean 23,267 ms + 构建 216,679 ms）；APK **20,577,598 B**、SHA-256 **`4497deef47daa7518bab74973b5f562bd1e60a94ee9b9be6b69c8e366e80922b`**、证书 **`86ad86e4fbd571a22c9834a39f8d62c114464a6a337798ddf6974aaa9227412b`**（新容器 debug 密钥库，与 rc.1–rc.8 均不同，覆盖旧包前需先卸载）、badging `versionCode='49' versionName='0.4.0-rc.9'`。
- **`verify_release` `420-v040`**：`result="FAIL"`（exit 1）、`deviceInstrumentation="NOT_RUN"`；**8/9 PASS**（工具自测 48/48，TAP 365/365），唯一 `protected_117` 报 `changed=0, missing=52`（`baselineFilesVerified=655`）。
- **benchmark `417-v040`**：exit 0，`version=0.4.0-rc.9`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`；A6 `visualCoverageRatio=0.5657708628005658`；A7 `mad255=0.0`/`deltaGt8Ratio=0.0`、`pdfAudit worstMADNormalized=0.0`。
- **SonarCloud Issues 源站复采验证**：`https://sonarcloud.io/project/issues?id=YDW99_Regalia&pullRequest=107&s=IMPACT_RANK&issueStatuses=OPEN%2CCONFIRMED` 在 623×900（zh-CN、BYPASS_CSP）下：`sourceWidth=1280`、1 页、`pageHeights=[1258]`；文本/图形 bbox 到 x1247/1280、y1232/1258；5 条 issue 标题（2×`codePointAt`、1×`replaceAll`、2×`Cognitive Complexity`）与右侧元数据（`es2015`、`L6696`、`5min effort`、`11 hours ago`）全部进入契约；warnings 3 条（悬浮遮挡省略、1 链接跳过、1 嵌入跳过），losses `OPAQUE_REGION:1`、`LINK_SKIPPED:1`。
- **安全/供应链如实披露**：OSV/STR 重扫 `cleanRuntime=true`、0 runtime finding；4 条 `ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）公告仍致 `cleanExecutableScopes=false`，STR **15 pass + 5 na + 2 fail**（SD-10/A06），metadata 残余 65 条披露；未扩范围升级 benchmark 依赖；安装树门禁 `421` exit 0（`packagesChecked=69`）。

### 10.8 本机最终实测数据（2026-12-31 `v0.4.0-rc.10` 图标字体栅格化与表单外观修复批次真实执行后回填）

> **本节口径**：对应 `feat/v0.4.0` 当前 `v0.4.0-rc.10` 快照（App `versionName=0.4.0-rc.10`/`versionCode=50`，桥/脚本四处字段同步 `0.4.0-rc.10`），本容器新跑 `422-v040-run-benchmark-v2`、`423-v040` clean_build、`424-v040` verify_release、`425-v040` 安装树门禁；`423` 输入 **113** 项一致。`rc.1`–`rc.9` tag/资产与分发仓旧 `scriptCommit` 全部未动；`main` 仍 `3146d213…`、PR #7 open/unmerged。固定准出结论仍为 **证据不足，暂不能准出/关单**。

- **脚本**：`@version 0.4.0-rc.10`，**543,276 B**，SHA-256 **`7df1a1b168bd277ed2ade3f08b519a624d3b6ce53e570e4956bb6bf244b35e1b`**，Git blob `cf699db38842aaa9d9187de1f6915d13a89fb098`（`dist`=`raw`=`423` APK 内嵌六方一致）。
- **TS / JVM**：`tsc --noEmit` PASS；TAP **367/367**（新增 rc.10 2 项：可见 aria-hidden 图标字体栅格化/省略号保留、表单完整控件框）；clean_build XML Core **135**（skip 1 ADR-001）/Bridge **43**/App **6**，必需用例 182 全过。
- **clean_build `423-v040`**：`localOk=true`，`ws=/tmp/pdfb-v040-clean-ws-rc10-423`，113 输入双向相等，总耗时 **414,928 ms**（clean 32,651 ms + 构建 218,924 ms）；APK **20,579,846 B**、SHA-256 **`1cbf47bb0ae49ffef641febee3d113dbe8d0626a7b86b2720bb11c5c857e3a13`**、证书 **`86ad86e4fbd571a22c9834a39f8d62c114464a6a337798ddf6974aaa9227412b`**（与 rc.9 同容器证书，可从 rc.9 直接覆盖；与 rc.1–rc.8 不同需先卸载）、badging `versionCode='50' versionName='0.4.0-rc.10'`。
- **`verify_release` `424-v040`**：`result="FAIL"`（exit 1）、`deviceInstrumentation="NOT_RUN"`；**8/9 PASS**（工具自测 48/48，TAP 367/367），唯一 `protected_117` 报 `changed=0, missing=52`（`baselineFilesVerified=655`）。
- **benchmark `422-v040`**：exit 0，`version=0.4.0-rc.10`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`；A6 `visualCoverageRatio=0.5657708628005658`；A7 `mad255=0.0`/`deltaGt8Ratio=0.0`、`pdfAudit worstMADNormalized=0.0`。
- **真实源站与模拟 Edge 翻译验证**：SonarCloud Issues 1280×900 实采 `sourceWidth=1280`、`sourceHeight=1411`，产出 **23** 个 `img://text-icon-*` PNG（Material Symbols Rounded/Echoes 字形，均 alpha 非空且字形正确）、**3** 个 `...` 文本、`formFields` 矩形 `{x:979,y:219,width:173,height:36}`；将 43 个文本节点替换为中文并包入 `<font>` 模拟 Edge 翻译后复采仍为 23 个图标、3 个省略号、14 处中文文本命中与完整 173×36 表单框。Kotlin `PdfFormAppearanceTest` 新增 `compactReadonlySelectAppearanceUsesPixelUnitsAndKeepsTopAndLeftPadClear` 通过。
- **安全/供应链如实披露**：OSV/STR 重扫 `cleanRuntime=true`、0 runtime finding；4 条 `ws@8.23.1`（benchmark puppeteer-core 开发依赖，`build-or-test`）公告仍致 `cleanExecutableScopes=false`，STR **15 pass + 5 na + 2 fail**（SD-10/A06），metadata 残余 65 条披露；未扩范围升级 benchmark 依赖；安装树门禁 `425` exit 0（`packagesChecked=69`）。

### 10.9 `v0.4.0-rc.13` 候选快照实测（2027-01-01，`feat/v0.4.0` head `b25bf6b`）

> **口径**：rc.11–rc.13 由移动端工作区以快照提交（`b5b1e04`/`ab440f2`/`5d3b6e2`/`4a3bef1`/`b25bf6b`）推送；**未新增 `verifier/runs` 编号留痕、未重跑完整 clean_build / verify_release / benchmark / 安装树门禁 / OSV-STR**。以下为快照记录与本仓库可复核项。

- **版本**：App `versionName=0.4.0-rc.13` / `versionCode=53`；桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.13`；脚本 `@version 0.4.0-rc.13`。
- **Contract v4 可选字段（rc.13）**：`Text.fontFamily`、`Text.textDecorationStyle`、`Rect.strokeStyle`；允许值与默认值见 §5.3。
- **脚本**：`@version 0.4.0-rc.13`，**574,340 B**，SHA-256 **`c575ce77a8bbc2ebbcb0551c55c3183cfb79a580d9abb3388191d1fe458be425`**，Git blob `d9c9bcc9004b73b2b80fb6e45a194782bd605bd7`（`dist`==`raw` 逐字节一致）。
- **测试**：`tsc --noEmit` PASS；rc.13 快照记录 TAP **375/375**；本环境 Node 22.24.0 干净克隆复跑 **369 pass / 0 fail / 6 cancelled**（`v040-round4-fixes.test.mjs`，事件循环提前结束导致 `cancelledByParent`，待复核）。
- **JVM**：快照记录增量 Gradle BUILD SUCCESSFUL；Core 135（skip 1 ADR-001）/ Bridge 43 / App 6。
- **APK**：**20,723,271 B**，SHA-256 `96aa8170…1a837`，证书 `b2e7505f…19d93ea`（与 rc.12/rc.9 不同，需先卸载旧 debug 包）；badging `versionCode='53' versionName='0.4.0-rc.13'`。
- **benchmark**：最新结果文件为 rc.12（`version=0.4.0-rc.12`，9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`，非原始证据包重跑）；rc.13 未重跑。
- **准出结论不变**：G1/G2/G5/instrumentation 仍 `NOT_RUN`，`protected_117` 仍 `missing=52`，**证据不足，暂不能准出/关单**；最新已发布 prerelease 仍为 `v0.4.0-rc.9`。


### 10.10 PR #7 全量审查修复批次实测（2027-01-01，`feat/v0.4.0` 提交 `cc22af8`，版本保持 `0.4.0-rc.13`）

- **范围**：修复审查报告 9 项（P1-1、P1-2、P2-3、P2-4、P2-5、P2-6、P2-7、P2-8、P3-9），详见 README §1.24。
- **协议/行为变更**：`normalizeHttpUrl` 成为 sourceUrl/link URI 唯一归一化入口（拒绝控制字符/空格/凭据/超 8192，坏 `%` 转 `%25`）；新增 loss code `CONTINUATION_UNSUPPORTED`；超溢面板跳过统一记 `SCROLL_PANEL_OVERFLOW_DROPPED`（保留 6×+400px 续页上限为有意产品边界）；`double` 装饰总高下限 0.9px 并绘两条分离线段；viewport-sequence fixed 文本/标题按帧归属分页。
- **测试**：新增 `v040-round10-review-fixes.test.mjs` 8 项、`UrlNormalizationFixtureTest.kt` 2 项、`OutputStoreTransactionTest.kt` 2 项；`app` 新增 test-only Robolectric 4.14.1 依赖并更新 `app/gradle.lockfile`；profile `requiredTestCases` 追加 6 个新用例。
- **实测**：`npm run build`/`typecheck` exit 0，`npm test` TAP **383/383**（0 fail / 0 skipped / 0 cancelled）；Gradle `:core:testDebugUnitTest :app:testDebugUnitTest :bridge:testDebugUnitTest` BUILD SUCCESSFUL，Core 139（1 skip ADR-001）/ Bridge 43 / App 8。
- **脚本**：**584,633 B**，SHA-256 **`1f3fa90470cfd9380b016911977fa6cb47422d3dc637c56eef878c1d1d2a72a3`**，git blob `d1d7d35bec9e855acb1476ffe0e355f98e8e7262`（`dist`==`raw`）。
- **未重跑**：`clean_build`/`verify_release`/`benchmark`/安装树门禁/OSV-STR；`verifier/runs` 最新仍 425，benchmark 最新仍 rc.12；**G1/G2/G5/instrumentation 仍 `NOT_RUN`、`protected_117` 仍 `missing=52`，证据不足暂不能准出**；发布前须用 ≥426 新编号整套重跑。

### 10.11 `v0.4.0-rc.14` 滚动容器彻底展开开关

- 用户选项 `thoroughScrollContainerExpansion`（默认 false）：false=保持当前可见布局并追加续页；true=原地展开内部滚动面板并释放全部溢出文字（DOM 采集后还原，warnings 记录数量）。
- 版本四处同步 `0.4.0-rc.14` / `versionCode=54`；新增 JS 回归 4 项，TAP 387/387；JVM Core 139（1 skip）/Bridge 43/App 8；本机构建 APK 与脚本见 README §1.25。


### 10.12 `v0.4.0-rc.15` 五份 PDF 保真度报告缺陷修复

- **#219**：`findExpandableScrollContainers` 包含 `document.body` 自身；body 滚动壳使用 `root-scroll`（`position:static` + `height:auto` + overflow visible）展开，`mark` 按元素去重避免还原残留；实采 3 页、38/38 链接、3,835 非空白字符。
- **#189**：复杂背景/降级位图前先绘制不透明 `background-color` 矢量 `rect`，再叠加 RGBA fallback；实采 6 个黑色底矩形。
- **连字**：`newPdfTextPaint()`/`PDF_TEXT_NO_LIGATURES` 在结构化/视觉/表单/advance 测量 paint 禁用 `liga/clig/dlig/hlig`；新增 `LigatureDisableTest`。
- **Font Awesome**：空值控件保留静态 placeholder（#147 互斥仅对非空值）；允许 href 内部空格并归一化 `%20`（9 个 Google Maps 链接恢复，链接 51→60）。`mailto:`/`tel:` 按既有安全契约继续拒绝。
- **版本与测试**：版本同步 `0.4.0-rc.15` / `versionCode=55`；TAP **391/391**；JVM Core **140**（1 skip）/Bridge 43/App 8；脚本 596,919 B / SHA-256 `0013fa0f…ea0a19`，APK 20,593,354 B / SHA-256 `5b0e4b82…1d41a2`。

### 10.13 `v0.4.0-rc.16`：rc.15 残余缺陷报告有效方案落地

- **行带切分**：`visual.ts:textNodeLines` 由逐行二分改为 `getClientRects()` 按 centerY 聚类行带 + 字符游标分带，过滤 `::first-letter` 超高框；文本/矩形同源，修复 #216/#219 跳行。
- **恒定缩放**：`structured.ts` 切片规划加入 `hardCapHeight` 硬上限并优先在保护段边界拆块，超预算仍截断并保持 `truncated=true`；Kotlin `structuredTransform` 正常切片恒用 `widthScale=contentWidth/sourceWidth`、左缘 `contentLeft`，仅对超高 >0.2% 外部切片保留等比缩小居中兜底。
- **防御性修复**：缺字 `hasGlyph` 回退整段 shaping；`exactGlyphAdvances` 完整复制 `Paint` 属性并在异常 advance 时回退；实色底 fallback 只按 `meanA<6` 判空白且不重复叠半透明底色；`root-scroll` 用 `position:relative` + 清零四边偏移；`preparePage` 有界可取消等待 `document.fonts.ready`。
- **链接**：安全支持 `mailto:`/`tel:`（`normalizeLinkActionUri` + Kotlin scheme 分支校验，拒绝 userinfo/fragment/控制符/注入形式）；可见性纳入可见 aria-hidden 跑马灯文本，不再丢弃 `pointer-events:none` 可见链接，保留 `aria-disabled` 跳过；同页锚点忽略 query，零尺寸 `<a id>` 目标合法。
- **未纳入**：§8 F.1–F.3、§6.2/6.3 契约扩展、§6.4 页码开关、§9.2/9.3 策略项、§7.4 native `droppedFragments` 统计、§9.4 structured 入口双保险、`pdf_blitzkrieg_qc.py` 接入发版抽检；理由为需扩展 Contract/原生实现或超出零回归边界。
- **版本与测试**：版本同步 `0.4.0-rc.16` / `versionCode=56`；TAP **396/396**；JVM Core **142**（1 skip）/Bridge 43/App 8；脚本 602,253 B / SHA-256 `83b7bbe1…d75d6`，APK 20,595,602 B / SHA-256 `36ac9a98…fe211`。

### 10.14 `v0.4.0-rc.17`：GitHub 分支表表头错位修复

- **根因**：`linearizeHorizontalRailsForCapture` 把横向溢出的数据表滚动容器（`display:grid` 表格 + subgrid 行）误判为卡片轮播，重写 `thead tr` 的 `grid-template-columns`，表头单元格被折成多行并与数据列错位。
- **修复**：横向滚动轨道识别排除 `table/thead/tbody/tfoot/tr/th/td` 与 `role=table/grid/rowgroup/row/columnheader/cell/gridcell`，`findCardTrack` 同步跳过表结构节点；普通轮播线性化不变。
- **验证**：真实 Chromium 900px 视口 GitHub branches 页面复验表头与数据列对齐；新增 JS 回归 1 项；TAP **397/397**；JVM Core 142（1 skip）/Bridge 43/App 8；脚本 602,684 B / SHA-256 `91a8ca8c…9c2cb5f`，APK 20,595,726 B / SHA-256 `88d883b7…ca1a8ef`；版本 `0.4.0-rc.17` / `versionCode=57`。
