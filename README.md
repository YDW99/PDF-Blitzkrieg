# PDF Blitzkrieg

**把网页的文本、图片、图标与装饰按浏览器原始顺序直接变成原生 PDF：默认保留独立元素，绕过系统打印 Spooler，以并行准备、单线程写入和有界内存完成本机生成。**

## v0.3.20 范围与当前改进

当前版本：**App `0.3.20`（versionCode 29）**、**油猴脚本 `0.3.20`**、Contract v1／v2／v3。默认元素保真布局不变，v0.3.6–v0.3.15 针对真实站点（minimax.io、ctrip.com）与代码库审查逐轮修复；v0.3.16–v0.3.17 针对真机上传的携程 PDF 样本逐项修复三类缺陷（逐字步进取整／挤字、原价删除线丢失、链接热区截断）；v0.3.18–v0.3.20 针对真机上传的 Outlook 中文官网 PDF 样本逐轮修复绘制顺序（z 序）、shadow DOM 媒体、入场动画、CSS `d` 图标、伪元素盒、跨页保护与文本合并等保真缺陷（v0.3.18／v0.3.19 经用户真机样本复检确认部分生效，v0.3.20 尚未生成真机样本）：

- **v0.3.20**：按 v0.3.19 真机样本复检报告（Outlook 官网）的 R1a／R1b／R2／R3／R4a／R4b／R4c 七项在 `structured.ts` 彻底修复：① 伪元素自绘圆角底与描边——`drawPseudoIcons` 改为先按伪元素盒尺寸与 `border-radius` 画圆角矩形底（`roundRect`）并描边，再 `fillText` 字形（修复 FAQ ± 开关深色方底丢失），新增 `cssRgba()` 把 computed 颜色与透明度合成为 canvas 颜色；② `MAX_PSEUDO_ICONS` 64 → 256，触顶写 warning「超出数量上限（256）」不再静默丢弃（修复 FAQ 05–07 连「+」都缺失）；③ 文本宽一律取浏览器行盒 `line.rect.width`（去掉 v0.3.19 的 `+fontSize*0.3` 补偿），并把 SSR 拆分的同行兄弟文本合并为单一 run（修复「© Microsoft2026」缺空格）；④ 新增 `composedOpacity()`，字形／底色／边框统一乘宿主→祖先 `opacity` 链（禁用态箭头 alpha 0.20）；⑤ 跨页发丝残片守卫推广到全部非文本元素——形状仅在可见高度 < `clamp(effHeight×0.25, 2, 6)` 时丢弃，图像沿用 8%／16px，整页底、跨页背景图与整卡阴影全部保留；⑥ `collectCardKeepSpans` 新增 Leg 4（标题块：眉题＋标题＋首段包装盒整体保持）与 Leg 5（窄链接列整列及父导航组保持）。本地 680px 移动 UA 重抓 Outlook 契约：`pseudo-icon` 64 → **70**（唯一，无上限／无法栅格化警告），FAQ 7 个 40×40 r=8 带 #091F2C 圆角底与白色「+」的 PNG，4 个禁用图标最大 alpha 51/255=0.20，版权行合并为单 run「© Microsoft 2026」（x=24、width=78.047），负 y 发丝残片 **0 处**（42 个负 y 元素全是整页底／跨页背景图／整卡阴影），P3 含完整「开始导览」标题块（2028–2232），P18 含「教育」+ 8 条链接整列；用户脚本测试 **190/190 通过**（新增 `v0320-fixes.test.mjs` 7 条）。
- **v0.3.19**：按 v0.3.18 真机样本复检报告的 D1–D8 修复：① D1 视频位置 514×289 纯黑块——新增 `addShadowMedia()`，对带 open shadowRoot 的自定义元素扫描 `video`（有 poster 取封面、就绪则 canvas 抓帧、未开播不画）、`img`／`svg`／`canvas`，只要 shadow 内有有效媒体宿主黑底整体不绘制；② D2 滚动入场动画区块（opacity:0）整块丢失——`readiness.ts` 新增 `revealAnimatedContent()`，在 `preparePage` 滚动结束后与 `captureStructuredDocumentExpanded` 开头强制显形 `opacity<0.99` 的 `[class*="animation"]`／`[data-aos]` 元素，恢复「获取 Outlook 移动应用 / QR 码」横幅；③ D3 15 个 ⓘ 图标缺失——`visual.ts` 的 `STYLE_PROPERTIES` 增加 `d` 与 `clip-rule`，修复几何写在 CSS `d: path(...)` 的 `<svg><path>`；④ D4 轮播左右箭头只剩空圆环——complex 分支（`linear-gradient` 底图按钮）补 `drawPseudoIcons`；⑤ D5 手风琴标题右侧 chevron 缺失／错位——重写 `drawPseudoIcons` 并新增 `pseudoBox()`（伪元素自有宽高、`position:absolute`、flex `row-reverse`／`justify-content`／`align-items`／`gap`、grid 回退、block 居中）；⑥ D6 卡片／段落跨页切断与末页碎片——`collectCardKeepSpans` 扩展 Leg 2（全量扫描 chrome ≥2 项的最内层卡片）与 Leg 3（短 `li/dd/dt` 条目整体保持），新增 `blockContainerOf()`／`containerLines()` 保护 ≥2 行段落首两行与 ≥3 行段落末两行，尾部均衡条件 `remaining ≥ idealHeight×1.5` 放宽为 `×1.08`；⑦ D7 `text-overflow: clip` 的硬裁不再补「…」——`visual.ts` 新增 `cssDrawsEllipsis()`，仅 `line-clamp` 或 `text-overflow: ellipsis` 时补 U+2026，否则逐字回退硬裁；⑧ D8 注释拆分兄弟文本保留空格——文本节点以空白结尾时探测同行紧随兄弟文本节点，用 Range 取 rect 保留空格。本地 680px 重抓：黑块 1 → 0，`img://icon-*` 2 → 17，手风琴／箭头伪元素 0 → 4／2，含「…」文本 1 → 0，warnings 6 → 4；用户脚本测试 **183/183 通过**（新增 `v0319-fixes.test.mjs` 8 条）。
- **v0.3.18**：Outlook 中文官网真机样本（v0.3.17 生成）诊断修复绘制顺序（z 序）错误——样本 P4–P12 被一张排在正文之后绘制的 201×936 纯色降级背景图（`Outlook-new-SKU-Background`）整片盖住。根因：`paintKeyFor()` 把任意定位元素一律置于非定位内容之上。修复：以「定位锚点链（stacking anchor chain）」替换 `[layer, z, index]` 扁平键——每条记录沿「根 → 节点」收集定位／层叠上下文锚点 `(tier, z, 文档前序序号)`（负 z-index=0 ＜ 常规流=1 ＜ 定位 z-index:auto/0=2 ＜ 正 z-index=3），`comparePaintOrder` 逐级比较两条链，首个不同锚点按 `tier → z → 文档前序` 决定，一方链较短视为该锚点的常规流内容（负 z 除外），链相同按 DOM 序稳定排序；新增 `v0318-paint-order.test.mjs` 2 条。实测 Outlook 955／735／800px 实抓「背景大图盖住重叠文字」事件 14 → 0，携程 955px 回归逐元素顺序无变化；用户脚本测试 **175/175 通过**。
- **v0.3.17**：链接热区截断根因修复——真机样本（v0.3.16 生成）仍 95 条链接全部截在 327.59pt（= 页面外壳右缘 535px）。根因：窄布局视口（535 CSS px，页面靠 min-width + `body{zoom:.8}` 排成 955px）下，被展开的页壳 `html`／`body`／`#content_container` 的矩形右缘 = 视口右缘 535px，v0.3.16 的链接祖先裁剪把页壳也当成溢出容器。修复：`visual.ts` 新增并导出 `isHorizontalClipShell()`（body／documentElement／带展开标记的页壳／页面级滚动容器），`ancestorOverflowClipBox` 与 `collectStructuredLinks` 共用，链接循环对页壳跳过水平裁剪（垂直裁剪与内部 `overflow:hidden` 卡片裁剪不变）。真机样本复核：**144 条链接注解（P1 20 / P2 124）**，x1 分布 112.7–539.35pt，仅 3 条自然顶到右缘，与实抓契约 144 片段／940.61px 吻合；油猴脚本测试 173/173。
- **v0.3.16**：① 逐字步进取整／挤字（`PreparedPage.kt`）：`paint.hinting = HINTING_OFF`，`exactGlyphAdvances()` 以 `textSize×64` 取 `getTextWidths()` 再除 64 得 1/64pt 级步进，绕开 PDF 文本对每字步进的整 pt 量化；`drawWithExactGlyphPositions()` 在浏览器行盒宽／自然宽 ∈ [0.6, 1.7] 时按行盒宽等比拟合（复杂脚本与无宽度时回退原单 run `drawText` 路径）。② 原价删除线（`structured.ts`／`Contract.kt`／`PreparedPage.kt`）：`resolvedTextDecoration()` 向上最多 8 层读 `text-decoration-line`／`text-decoration` 简写，在 atomic inline-block／flex／grid／table 与 out-of-flow 处止步；契约新增可选 `textDecoration`（白名单 `underline`／`line-through`，归一化排序去重）与 `textDecorationColor`（仅与文字色不同才写，`#RRGGBB`／`#AARRGGBB` 校验）；`drawTextDecoration()` 画矢量线（line-through baseline−0.30em、underline baseline+0.10em、线宽 max(0.055em, 0.45pt)）。③ 链接祖先 overflow 裁剪改为纯 rect 空间（`bounds.right − borderRight×zoomX`，zoom 由 `bounds.width / offsetWidth` 自洽推出，修复 CSS `zoom` 下混用布局像素与 rect 量纲）。
- **v0.3.15**：① 用户脚本：修复文章模式 1M 字符切块边界拆散合法代理对/孤立代理项死循环、`<p>/<li>` 及嵌套行内元素图片丢失与刷新缓冲引用失效；结构化模式采集 `html`/`body` 背景色与背景图（背景图 fallback 不再重复叠加半透明背景色，`body` 根节点按全画布 `rootBox` 规范化）；visual 模式单页文本满额不再阻断后续页，`canvas` 栅格化增加 4096/8192/6MP 与 5 MiB 上限；伪元素图标增加 512px/512² 与 5 MiB/总量保护；修正 `verticalFadeMask` 角度语义、`pollJob` 401 快速失败、`::placeholder` opacity 与 hex/现代颜色 `box-shadow`。② Android/Bridge/Core：直出 PDF 取消与提交线性化；前台服务启动-销毁竞态确保 `BridgeServer` 释放；旋转屏幕不再重复处理启动 Intent，深链待确认配对状态可恢复，分享正文落盘应用私有文件避免 Binder 1 MB 限制；契约/页面准备去重校验，`JobStore` 保留已有取消原因，`BridgeAuth` 拒绝空令牌；benchmark 删除临时 PDF 前记录 `sizeBytes`。③ 工具链：验证脚本使用脚本专属环境变量与相对路径，忽略并清理 `__pycache__`，record-only release profile 明确拒绝执行。
- **v0.3.14**：① 伪元素 iconfont 图标栅格化（`drawPseudoIcons`）——读取 `::before/::after` 的私用区单字符 `content`、字体、颜色、尺寸与祖先 `zoom`，2× canvas 绘制为 `img://pseudo-icon-N` 图像元素，修复携程顶部放大镜、左侧 16 个导航图标、手机/无障碍/敬老图标与下拉箭头共 24 个图标全部缺失；② 逐字形精确绝对定位——`PreparedPage.kt` 对普通文本用 `Paint.getTextWidths()` 取每字真实 advance 并逐字符 `drawText`，消除 Skia Type3 整数 `Td` 步进累积误差导致的小字号相邻 run 字形碰撞（`12-26去12-28回`、`2161人出游`、`1.1折`、页脚 ICP 文案）。
- **v0.3.13**：`box-shadow` 近似渲染（`boxShadowRects`，跳过 inset/全透明/极端模糊）、`visibleAncestorClipBox` 裁剪修复，恢复酒店卡片等透明底卡片的淡阴影轮廓；控件文字支持 CSS `text-indent`。
- **v0.3.12**：`addControlText()` 输出原生表单控件的值/占位文字（`input` value 与 placeholder、`textarea`、`select`），修复搜索框占位「搜索任何旅游相关」、预订面板「上海」、关键词占位等整段缺失。
- **v0.3.11**：按 CSS 绘制层级（`paintKeyFor` + `comparePaintOrder`）对局部元素做 hoist，修复预订面板占位 label 被后绘制白色 input 背景覆盖。
- **v0.3.10**：横向截断修复——`capturePageWidth` 取整页宽度（如携程 955）、`ancestorOverflowClipBox` 按 `zoom` 换算、`pinned` 页面级滚动壳不再被错误裁剪。
- **v0.3.9**：携程内部滚动壳折叠（整页只出 1 页）、`body.scrollWidth` 定宽错误、离屏轮播图覆盖、展开高度虚高与横向重排修复。
- **v0.3.8**：打包字体 OTF 重建（去除触发 Minikin/HarfBuzz GSUB 替换的映射，`MiniMax's`/`Infinite`/`Effective` 复制编码恢复正确）；`mask` 渐隐与尾页吸收修复。
- **v0.3.7**：契约 `meta.scriptVersion`、按钮版本显示、Bridge `JobStore.EXPECTED_SCRIPT_VERSION` 校验与不匹配告警，防止新旧 App/脚本混用而不自知。
- **v0.3.6**：首轮 MiniMax 样本修复（文字编码、引号/连字、mask、尾页处理等）；自 v0.3.6 起 debug 签名证书变更为下方所列指纹，与 v0.3.5 及更早版本不兼容覆盖安装。

交付文件：`Blitzkrieg-Extractor-v0.3.20.user.js`（271,099 字节，SHA-256 `305a90dee7e2573f23bdd75defd2f0ac10250111e16e2ff1388458fce185109e`，Git blob `190936392c70939f0cc003b1ebecde5dd0378637`）；仓库内 `userscript/dist/Blitzkrieg-Extractor.user.js` 与 App 内嵌 `app/src/main/res/raw/blitzkrieg_extractor_user.js` 已同步为该版本并逐字节一致。App 版本 0.3.20（versionCode 29）；debug APK 已在构建环境生成、验签：`PDF-Blitzkrieg-v0.3.20-debug.apk`（22,660,154 字节，SHA-256 `879ecae7a71c11e9369aa3cc209cbffb20b42f2c80fb1070eb1c99330670a80e`，`versionCode 29 / versionName 0.3.20 / minSdk 26 / targetSdk 35`，内嵌脚本 SHA-256 `305a90de…5109e`，`assets/blitzkrieg_text.otf` SHA-256 `c8b30cd0…52f93`，debug 证书 `f4454d9c…92ba` 与 v0.3.6–v0.3.14 相同，可从 v0.3.6–v0.3.19 覆盖安装）。中间版本 v0.3.18（versionCode 27；脚本 242,026 字节，SHA-256 `8ba0432f…9471ad`；APK 22,589,777 字节，SHA-256 `b8327312…2abf13`）与 v0.3.19（versionCode 28；脚本 258,828 字节，SHA-256 `adf09432…d8a8aa`；APK 22,593,461 字节，SHA-256 `713cc6aa…29041b`）已由 v0.3.20 取代。APK 二进制按 `.gitignore` 不纳入 Git 仓库。

### v0.3.4 基线技术改进（已全部继承到 v0.3.20）

v0.3.4 基线版本为 App `0.3.4`（versionCode 13）与油猴脚本 `0.3.4`。当时在全项目逐行代码审查基础上实施了全部 162 项去重改进措施（bug 修复、健壮性巩固、功能完善、性能突破、冗余与注释清理、代码简化），核心边界保持不削弱：

- `:core`：Contract v1／v2／v3、独立 `LayoutElement.Text`／`Image`／`Rect`、无语义外观的外部 URI／内部 GoTo 链接、统一 `PageGeometry`、A4／Letter、横竖方向、自定义边距与物理页范围。直接 Kotlin 入口 `PdfForge.generate` 与 JSON `ContractParser.parse` 共用严格契约校验（整数版本严格校验、`JSONException` 包装为契约错误、类型错误的 `links`/`destinations` 拒绝而非静默丢弃、单元格超限显式拒绝而非静默截字）。默认 `GenerationOptions` 缺打包字体时含 CJK 结构化文本显式失败不回退错误映射。
- 字体与文本提取：打包 `Blitzkrieg Text`（SIL OFL 1.1）cmap 已清理为非规范别名剔除后的一一映射（28,614 码点对应 28,614 个独立 glyph、0 反查错位），解决 `•` 被提取为 `・`（U+30FB）等 Unicode 反查错位；`core:preBuild` 直接从元数据 JSON 读取字节数与 SHA-256 校验产物。
- 链接与 PDF 完整性：链接 fragment 按 overlap 阈值合并并裁到绘制裁剪框，页范围过滤后无目标链接不强制要求 `linkContext` 或触发多余 PDFBox 重写；`internalDestinations` 统计实际被引用的目标。PDFBox 全量重写注入无外观、零 `/BS` 与 `/Border`、`isPrinted=true` 链接保留，写后校验补充 `/UserUnit`、`/Group` 与 `/F` 标志检查，兼容 `/Filter` 单名与单元素数组等价，并支持先流式比对原始压缩字节。链接 URI 拒绝内嵌凭据（`userinfo`），描述拒绝 C0/DEL 控制字符与 NUL。
- `:bridge`：仅 `127.0.0.1`（端口 47500–47510）HTTP 桥、`X-Blitzkrieg-Token` 常量时间比较、50 MiB 请求与 5 MiB 单图上限、单活动任务与 6 分钟看门狗。强制 `Content-Length`（缺失 411）、原始字节严格 UTF-8（非法 400）、类型/JSON/契约错误 400、图片超限 413、整数不支持版本 415，畸形输入不再落入 500；提前拒绝响应关闭 keep-alive 防 body 残留污染。修复启动失败/关闭竞态与停止后重启复用已关闭 `jobs` 的问题，增加有界并发保护。
- `:app`：前台服务先 `startForeground` 再在后台线程执行孤儿清理与桥启动、非阻塞 `onDestroy`、处理 `dataSync` `onTimeout` 与后台启动受限兜底；手动停止后旋转屏幕不自动重启；深链**不会在未确认时覆盖令牌**（详见下节）；直出 PDF 任务跨旋转存活、支持按钮取消与 6 分钟看门狗并与桥共享进程级单写互斥；`OutputStore` 活动身份保护、锁外清理 I/O 与异常路径必定注销。基准测试从 App 默认 `androidTest` 移出到独立 `:benchmark:runner` 测试模块。
- `userscript/`（脚本 `0.3.4`）：默认 Contract v3 元素保真布局、`article` 正文重排、显式 `visual` 整页快照＋文本层。修复资源 token 前缀串色、行框重叠非单调切行、负 x 离屏元素整单 400、`url.href` 裸 `%`／`|` 触发原生拒绝等 P0 问题；兼容 `GM_xmlhttpRequest` 与 Promise 式 `GM.xmlHttpRequest`、请求超时不误判为手动取消、按 `state` 判定 `CANCELLED`、取消后不自动下载；补全 `oklch` 色彩转换、`<use>` 样式/viewBox/currentColor/外链与循环引用预算、`<svg>` `aria-hidden` 图形保留、透明底白图标非空白判定、16MP 高分块编码与 `<16384px` 分块切图、字符中心单调二分切片规划；取消响应可中断图片下载与视觉阶段。元数据增加 `@noframes`、移除未使用的 `GM_notification` grant 与冗余 `@connect localhost`，保留 `@connect *` 以支持任意 CDN 图床。

默认“元素保真布局”不生成整页截图。浏览器通过 TreeWalker 和 `Range.getClientRects()` 采集可见文本行框，按字符中心纵坐标单调性切分跨行段落；Android 使用真实 `Canvas.drawText()`、`drawRoundRect()` 和独立图片绘制操作。外部 HTTP／HTTPS 链接和同文档内部目标以无 appearance、零 `/BS` 与 `/Border` 的 PDF 语义注解写入，App 不访问链接目标。结构化路径失败时只降级为正文重排并显示警告，不会自动退回整页快照。

复杂 BiDi、垂直文字、除私用区 iconfont 之外的一般 CSS 伪元素、iframe／object／embed、Web Font 度量差异、部分跨域资源或登录墙仍可能造成局部差异；走 `complex` 背景降级路径的容器内部伪元素图标仍可能未单独抓取。`fixed`／`sticky` 元素按其视口几何映射到页面固定位置处理（v0.3.5 起，会遮挡正文的底部小型 fixed 引导浮层在给出警告的前提下省略，不再永久压住卡片数据）。桌面 Chromium／PyMuPDF 提取通过都不能替代真实 PDF 阅读器中的触摸／鼠标选择验证。

## 构建

要求：JDK 17、Gradle 8.9、Android SDK 35、Node.js 20+、Python 3 与 fontTools（审计工具另需 `pymupdf`）。

生成的 OTF 不作为文本源码提交。fresh checkout 必须先取得固定上游 Noto TTC 并重建字体；脚本会拒绝哈希不匹配的上游文件，Gradle `preBuild` 会从 `core/tools/visual_text_font_source.json` 读取期望字节数与 SHA-256 拒绝缺失或不匹配的生成字体。

```bash
# 1. 重建 OFL 字体（输入必须是元数据指定的 Noto Sans CJK SC face index 2）
python3 -m pip install fonttools
python3 core/tools/build_visual_text_font.py \
  /path/to/NotoSansCJK-Regular.ttc \
  core/src/main/assets/blitzkrieg_text.otf \
  --metadata core/tools/visual_text_font_source.json

# 2. 油猴脚本；测试 bundle 写入 test/.build/，正式构建同时写入 App raw 资源
cd userscript
npm ci
npm run typecheck
npm test
npm run build

# 3. 回到工程根目录，构建 debug APK 与各测试 APK（benchmark 已独立到 :benchmark:runner）
cd ..
gradle :app:assembleDebug
gradle :core:assembleDebugAndroidTest :app:assembleDebugAndroidTest :benchmark:runner:assembleDebug
```

上游 TTC SHA-256：`b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`。当前生成 OTF（v0.3.8 起重构）：13,253,900 字节，SHA-256 `c8b30cd0cb45d723cbfc9937871d13e9f0bbdcbcde064c679791042331952f93`。许可随字体打包为 `assets/blitzkrieg_text_OFL.txt`。

## 使用

1. 安装 APK（minSdk 26／Android 8.0+），打开 PDF Blitzkrieg。
2. 点击“生成测试 PDF”验证核心与 Downloads 输出；生成期间按钮变为“取消正在生成的 PDF”。直出任务在屏幕旋转时继续执行，超过 6 分钟未完成会按看门狗取消清理。
3. 在油猴管理器安装本次交付的 `Blitzkrieg-Extractor-v0.3.20.user.js`（仓库内正式构建产物与 App 内嵌副本文件名仍为 `userscript/dist/Blitzkrieg-Extractor.user.js`／`res/raw/blitzkrieg_extractor_user.js`，两者与交付脚本逐字节一致；也可使用 App 内“分享油猴脚本”导出）。公开分发仓库 `YDW99/PDF-Blitzkrieg-Userscript` 仍停留在 v0.3.14，v0.3.20 固定提交安装地址**尚未发布**，需在同步该仓并更新其 README 后才可使用；当前请使用本地构建产物或 App 内分享导出安装。App 与脚本必须同时为 v0.3.20，混用会在桥侧被版本校验拒绝或告警。
4. 保持 App 的本地桥已启动；点击网页“生成 PDF”时脚本尝试通过 `pdfblitzkrieg://connect` 深链拉起 App 并带令牌参数。深链配对规则为安全确认模型：
   - 深链未带 token、或 token 与 App 当前 token 相同：直接启动本地桥，不打扰用户（保留一键配对体验）。
   - 深链携带的是另一个格式合法的新 token：**弹模态对话框展示来源与新旧令牌尾号**，只有用户点击“替换并启动”后才写入新 token；点“保留原令牌启动”则保持旧 token 启动；点“取消”两者都不动。**未确认前绝不改变持久化 token**。
   - 深链携带非法格式 token：提示格式无效并忽略，绝不替换当前 token。两个深链 scheme（`pdfblitzkrieg://connect` 与旧 `blitzkrieg://generate`）均保留兼容。
5. 若浏览器拦截深链（CSP `frame-src` 或外部协议策略），脚本提供菜单与点击兜底指引；也可手动打开 App 复制令牌在脚本菜单“设置本地桥令牌”，或在 App 中点击“手动配对令牌”粘贴脚本侧令牌。App 内也有“重新生成令牌”按钮。
6. 默认菜单为“使用元素保真布局（默认）”；“打印选项（纸张／方向／边距／页范围）”可设置 A4／Letter、横竖方向、默认／无／自定义边距及最终物理页范围。也可显式选择“使用整页快照（兼容模式）”或“使用正文重排（文章模式）”。结构化失败时仅降级为正文重排并显示警告。
7. 生成期间再次点击网页按钮可取消：脚本按任务 `state == "CANCELLED"` 显示正常取消而非红色失败，取消已请求后即使后端随后 COMPLETE 也不会自动下载。
8. 需要回收空间时点击“清理临时文件”：后台线程执行，按活动输出身份保护正在写入文件，不清空 `filesDir`、偏好设置或已提交 PDF。

**签名与升级矩阵（重要）：**

**v0.3.20 APK 已构建并验签**：debug 证书 SHA-256 `f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`（与 v0.3.6–v0.3.14 同一调试密钥），`apksigner verify` 通过，`versionCode 29`，可从 v0.3.6–v0.3.19 直接覆盖安装。v0.3.5 及更早版本使用 `e1758d37…` 等旧证书，不能覆盖安装。

| 设备上已装版本 | 证书 SHA-256 | 覆盖 v0.3.20 | 处理方式 |
|---|---|---|---|
| v0.3.14 – v0.3.19 | `f4454d9c…92ba` | **能**（`versionCode` 23/24/25/26/27/28 → 29，保留 App 内令牌与设置） | `adb install -r` |
| v0.3.6 – v0.3.13 | `f4454d9c…92ba` | **能**（`versionCode` 15–22 → 29） | `adb install -r` |
| v0.3.5 / v0.3.4 | `e1758d37cef7a95d888580b0f522524c2481bb764e1dbd5d4093d3344a91f436` | **否**（证书不同） | 先卸载再安装 |
| v0.3.0 – v0.3.3 | `99d340db…` / `21d8e1cc…` | **否** | 先卸载再安装 |
| v0.2.0 / v0.1.6 / v0.1.5 | `c0fcb58d…` / `aa1687c2…` / `a79bcbb3…` | **否** | 先卸载再安装 |

从 v0.3.6–v0.3.19 覆盖安装：
```bash
adb install -r PDF-Blitzkrieg-v0.3.20-debug.apk
```
从 v0.3.5 或更早版本升级：
```bash
adb uninstall dev.pdfblitzkrieg
adb install PDF-Blitzkrieg-v0.3.20-debug.apk
```

卸载会清除 App 私有存储中的桥令牌与偏好设置；**Downloads 中已生成的 PDF 不会被主动删除**。重装后打开 App 查看新令牌并在油猴菜单更新，或在深链确认框中点“替换并启动”完成配对。请勿使用非官方改包绕过签名检查。

输出位置：

- Android 10+：`Downloads / PDF Blitzkrieg`。
- Android 8／9：应用专属 Download 目录；打开文件时由 FileProvider 授权（authority 使用 `${applicationId}.fileprovider` Manifest 占位符，与包名后缀一致）。

### 页面展开与临时文件边界

脚本会等待 DOM 稳定，在默认轮数与预算内滚动触发懒加载（滚动采用瞬时滚动避免 CSS `scroll-behavior: smooth` 滞后），最后恢复原滚动位置；超时或提前完成都会清理图片监听与定时器。动态站点、登录墙或宿主禁止图片读取时仍可能有缺漏，结果会显示警告。

Android 10+ 生成期间使用 MediaStore pending 项，成功提交才公开正式 PDF，失败、取消、超时和桥停止回滚删除。自动孤儿清理只在超过 10 分钟未提交的本应用 pending/partial 中选择，做 10 分钟频率节流，查询与删除在短时身份锁外执行；手动清理由后台线程执行，通过短时锁内的活动身份复查与删除认领保护活动事务，缓存删除带 canonical root 边界并跳过 `PdfWorkRegistry` 保护路径。

## 验证

```bash
# JVM 单元测试与仪器测试 APK 编译（存在对应测试源时）
gradle :core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest
gradle :app:assembleDebug

# 用户脚本
cd userscript && npm ci && npm run typecheck && npm test && npm run build
```

- **v0.3.20 本轮实际执行**：用户脚本 `npm run typecheck` 通过；`node scripts/build-test.mjs && node --test test/*.test.mjs` **190/190 通过**（v0.3.19 的 183 条 + 新增 `v0320-fixes.test.mjs` 7 条，`v0319-fixes.test.mjs` 的 D8 断言按 R2 新契约更新为「合并为单 run」）；`npm run build` 成功并同步 `userscript/dist` 与 `app/src/main/res/raw`（271,099 字节，SHA-256 `305a90de…5109e`，两处逐字节一致）；Headless Chromium 680×768 移动 UA 注入交付的 dist 脚本（mock `GM_xmlhttpRequest` → `/v1/generate`）重抓 `https://www.microsoft.com/zh-cn/microsoft-365/outlook/email-and-calendar-software-microsoft-outlook` 得 18 页、730 元素（319 text／253 rect／158 image）；`pseudo-icon` **70**（唯一）；P14 的 FAQ 7 个 40×40 r=8 PNG 逐像素解码边缘 `rgb(9,31,44)`=#091F2C、四角透明、中心白「+」；4 个淡色图标最大 alpha 51/255=0.20；版权行单 run「© Microsoft 2026」x=24、width=78.047；负 y 42 个全为整页底／跨页背景图／整卡阴影（发丝残片 0）；P3 含完整「开始导览」标题块（2028–2232）；P18 含「教育」+ 8 条链接整列；APK 以 JDK 17 + Android SDK 35 + Gradle 8.11.1 离线构建 `:app:assembleDebug` 成功，`aapt2` 读得 `versionCode 29 / versionName 0.3.20 / minSdk 26 / targetSdk 35`，`apksigner verify` 通过（cert `f4454d9c…92ba`），内嵌脚本与 `assets/blitzkrieg_text.otf`（13,253,900 字节，SHA-256 `c8b30cd0…52f93`）与仓库一致。
- **v0.3.20 未实测项**：本轮只在本地桌面 Chrome 680 移动 UA 重抓契约 + jsdom 单测中验证，**未在 Android 真机上用 v0.3.20 生成新的 PDF 样本**；R1a／R3 的最终圆角呈现依赖 App 端按 `radius` 贴图、R2 合并 run 在 App 端 `drawWithExactGlyphPositions` 下的空格宽度、R4a 的 6px 发丝阈值、R4b／R4c 的启发式 keep span 均需真机样本确认；本地 harness 多出 1 条「已跳过图片 img://structured-0」来自 mock `fetch` 被 CORS 拦截，非脚本逻辑；Android instrumentation、真实阅读器中的触摸选择与链接点击跳转仍 `NOT_RUN`；基线遗留的 2 条 core 单测失败未修；未运行 `verifier/tool` Python 单测与真实油猴宿主装载；公开分发仓未同步。
- **v0.3.19 历史执行记录**：用户脚本 `npm test` **183/183 通过**（含新增 `v0319-fixes.test.mjs` 8 条）；本地 680px 重抓契约黑块 1 → 0、`img://icon-*` 2 → 17、手风琴／箭头伪元素 0 → 4／2、含「…」文本 1 → 0、warnings 6 → 4、末页碎片 91px → 711px；APK `PDF-Blitzkrieg-v0.3.19-debug.apk` 22,593,461 字节，SHA-256 `713cc6aa…29041b`，`versionCode 28 / versionName 0.3.19`，内嵌脚本 `adf09432…d8a8aa`；用户真机样本复检（v0.3.19 生成）确认 D1／D2／D3／D6 主体生效，余 R1a–R4c 七项由 v0.3.20 继续修复。
- **v0.3.18 历史执行记录**：用户脚本 `npm test` **175/175 通过**（含新增 `v0318-paint-order.test.mjs` 2 条）；Outlook 955／735／800px 实抓遮挡事件 14 → 0，携程 955px 回归顺序无变化；APK `PDF-Blitzkrieg-v0.3.18-debug.apk` 22,589,777 字节，SHA-256 `b8327312…2abf13`，`versionCode 27 / versionName 0.3.18`，内嵌脚本 `8ba0432f…9471ad`；用户真机样本（v0.3.18 生成）确认 z 序修复生效，暴露 D1–D8 八项缺陷。
- **v0.3.17 历史执行记录（本轮实际执行）**：用户脚本 `npm run typecheck` 通过；`npm test` **173/173 通过**（v0.3.16 的 171 条 + 2 条页壳裁剪回归）；`npm run build` 成功并同步 `userscript/dist` 与 `app/src/main/res/raw`（240,870 字节，SHA-256 `e9bff34a…18cb30`，两处逐字节一致）；Core JVM 单测（Robolectric）**99 条：96 通过 / 2 预存失败 / 1 跳过**（新增 `TextDecorationContractTest`(6)、`TextDecorationDrawTest`(4)、`GlyphAdvanceBehaviourTest`(2) 全过，`contract-parity/ctrip-v0316-trimmed.json` 通过 `ContractParityTest`）；Headless Chromium 146 实抓 `https://www.ctrip.com/`（955×768）得 2 页 955×1408 / 955×1028、142 条链接 / 144 片段、`max(x+w)=940.61px`、`¥268`/`¥489` 带 `line-through`，并在 535×800 视口 + `body{zoom:.8}` + 内部滚动容器复现页壳截断、验证修复；真机样本闭环（用户上传的携程 PDF）：v0.3.15 样本 95 条链接全部 ≤327.41pt、步进全为整 pt、碰撞 13 处、删除线 0 处 → v0.3.16 样本步进去量化（CJK 贴齐 1em）、碰撞 0 处、删除线 1 处但链接仍 95 条全部 ≤327.59pt → v0.3.17 样本 **144 条链接注解（P1 20 / P2 124，x1 112.7–539.35pt，仅 3 条自然顶右缘）、碰撞 0 处、删除线 2 处（¥268、¥489）**，D1／D2／D3 全部通过；APK 以 JDK 17 + Android SDK 35 + Gradle 8.11.1 离线构建 `:app:assembleDebug` 成功，`aapt2` 读得 `versionCode 26 / versionName 0.3.17 / minSdk 26 / targetSdk 35`，`apksigner verify` 通过（cert `f4454d9c…92ba`），内嵌脚本与 `assets/blitzkrieg_text.otf` SHA-256 与仓库一致。
- **v0.3.17 历史未实测项**：本环境无 Android 真机／模拟器，Android instrumentation、真实阅读器中的触摸选择与链接点击跳转均 `NOT_RUN`（真机样本 PDF 由用户上传，本环境只做文本／矢量／链接注解层面的体检与 PyMuPDF 渲染核对）；Robolectric 下 `getTextWidths` 返回 0，1/64pt 步进与等比拟合逻辑由真机 PDF 样本与实抓契约间接验证；基线遗留的 2 条 core 单测失败（`PagePreparerEdgeTest.linkFragmentsAndDestinationsAreClippedToVisibleContentTransform`、`StructuredPagePreparerTest.uniformScaleIsIndependentOfSliceHeight`）未修；未运行 `verifier/tool` Python 单测与真实油猴宿主装载；公开仓未同步。
- **v0.3.16 历史执行记录**：用户脚本 `npm test` 171/171 通过（含 `v0316-decoration-and-links.test.mjs` 4 条）；core 99 条同结果（新增 12 条全过）；headless 实抓 142 条链接 / 144 片段、max 940.61px；真机样本修好 D1／D2、D3 仍复现。
- **v0.3.15 历史执行记录**：用户脚本 `npm test` 167/167 通过；本环境无 Android SDK／JDK 17，未构建 APK、未跑 Core 单测与真实 Chromium 采集。
- **v0.3.14 历史执行记录**：Gradle `:app:assembleDebug` BUILD SUCCESSFUL；用户脚本 `npm test` 26/26 通过（含新增 `v0314-pseudo-icons.test.mjs`），仓库全量用户脚本回归（含 v0.3.5 历史用例）已修正两处过时断言（尾页 8% 吸收与版本号 0.3.14）；Headless Chromium 146 实抓 `https://www.ctrip.com/`（955×768）得到 24 个 `img://pseudo-icon-*`，与页面探针列出的 24 个私用区伪元素一一对应；同视口契约与 v0.3.13 对比：2 页 / 布局 955×1408 / 111 rect / 401 text 不变，image 85→109（+24 图标），无新增 warning；MiniMax（668×768）回归 4 页 / 668×765 / 90 text / 25 image / 0 伪图标，与 v0.3.13 一致。
- **APK 核验**：v0.3.20 APK 已构建并验签——`PDF-Blitzkrieg-v0.3.20-debug.apk` 22,660,154 字节，SHA-256 `879ecae7a71c11e9369aa3cc209cbffb20b42f2c80fb1070eb1c99330670a80e`，`versionCode 29 / versionName 0.3.20 / minSdk 26 / targetSdk 35`，证书 `f4454d9c…92ba`，内嵌脚本 SHA-256 `305a90de…5109e`，`assets/blitzkrieg_text.otf` SHA-256 `c8b30cd0…52f93`（13,253,900 字节）；v0.3.19（versionCode 28，22,593,461 字节，SHA-256 `713cc6aa…29041b`）与 v0.3.18（versionCode 27，22,589,777 字节，SHA-256 `b8327312…2abf13`）为中间版本、已被 v0.3.20 取代；v0.3.17 历史 APK 经 `aapt2`／`apksigner` 核验记录保留。
- **诚实边界**：v0.3.20 仅改动油猴脚本 `structured.ts`（以及版本号同步的 `main.ts`／`meta.js`／`package.json`／`package-lock.json`／`app/build.gradle.kts`／`JobStore.kt`），未改 Kotlin 渲染与契约逻辑；本轮验证止于本地桌面 Chrome 680 移动 UA 重抓 Outlook 契约、jsdom 单测与契约内伪元素 PNG 逐像素解码，未在 Android 真机上生成 v0.3.20 样本 PDF；真机样本 PDF 由用户上传，v0.3.18／v0.3.19 已由用户真机样本确认部分生效、剩余七项（R1a／R1b／R2／R3／R4a／R4b／R4c）待下一份真机样本复检；`docs/`、`verifier/README.md`、`benchmark/README.md` 页首已更新 v0.3.20 版本说明，正文仍为 v0.3.5 基线；新增 `verifier/releases/v0.3.18.json`、`v0.3.19.json`、`v0.3.20.json`（`v0.3.16.json`、`v0.3.17.json` 保留为历史记录），历史 `verifier/runs/` 与 v0.3.4／v0.3.5／v0.3.14 profile 保留为历史记录；逐轮 PDF 体检报告未入库。

### 远端同步状态

- **私有源码仓 `YDW99/PDF-Blitzkrieg`**：main 已更新到 **v0.3.20**（App `0.3.20`／versionCode 29；用户脚本源码（含补同步的 `readiness.ts`）、测试（新增 v0318／v0319／v0320）、正式构建产物与 App 内嵌脚本；`bridge` 的 `EXPECTED_SCRIPT_VERSION`；README 与各文档版本说明；`verifier/releases/v0.3.18.json`、`v0.3.19.json`、`v0.3.20.json`），经一次性 GitHub Actions 工作流落库并在 Runner 内重跑 `npm ci`、`typecheck`、`test`、`build` 并逐字节校验脚本 SHA-256。APK 二进制与 OTF 字体按 `.gitignore` 不入库。
- **公开分发仓 `YDW99/PDF-Blitzkrieg-Userscript`**：仍停留在 v0.3.14；v0.3.20 正式脚本（271,099 字节，SHA-256 `305a90de…5109e`，Git blob `19093639…78637`）**尚未同步到公开仓**；需在发布时推送该脚本并更新其 README 的安装说明与固定提交安装地址，届时上述安装步骤中的公开地址才可用。本轮未执行公开仓推送；APK 不在公开仓分发。

## 隐私与安全边界

桥只监听回环，不监听局域网；token 使用 `MessageDigest.isEqual` 常量时间比较；不记录请求正文；`sourceUrl` 仅作为元数据保存，不会触发重新抓取；App 无遥测。油猴的 `@connect *` 仅用于读取当前网页引用的跨域图片资源（油猴不支持动态扩域，删成仅回环会使图床图片全部失败），本地桥固定回环访问由代码中的 `127.0.0.1` 约束；脚本自身不再声明未使用的 `GM_notification` 权限。链接 URI 禁止 `userinfo` 内嵌凭据、非 HTTP/HTTPS scheme 与 NUL/C0/DEL 控制字符；链接本身 App 从不预取或访问。

详见 `docs/契约与桥接口.md`、`docs/支持矩阵与LNA.md`、`docs/发布检查.md` 和 `benchmark/README.md`（正文主体写于 v0.3.5，页首均已附 v0.3.20 版本说明；增量以本 README 为准）。
