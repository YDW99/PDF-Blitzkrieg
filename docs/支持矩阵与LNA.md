License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)

> **版本说明（v0.4.0-rc.18，2027-01-02）**：当前候选为 App `0.4.0-rc.18`（versionCode 58）与油猴脚本 `0.4.0-rc.18`（Contract 仅 v4，桥 `contractVersions=[4]`）。在 rc.13 可选字段与渲染扩展之上，rc.14 新增菜单开关 `thoroughScrollContainerExpansion`（默认关闭，开启后语义模式原地展开内部滚动面板并还原 DOM）；rc.15 修复 BODY 滚动壳、复杂背景纯色底层、连字、空值 placeholder 与 href 空格；rc.16 落地残余缺陷有效方案并安全支持受限 `mailto:`/`tel:` 链接；rc.17 修复横向溢出表格被误当轮播重排；rc.18 按语义保真报告落地 OP-1.1~1.8（空白页 `BLANK_PAGE` 记账、标题可见过滤、续页账本、链接 pt 阈值/`<base>`/预算分母、`<tr>` 原子保护、下拉静态文本互斥等）。支持边界不变；最新已发布 prerelease 仍为 `v0.4.0-rc.9`，`rc.10`–`rc.18` 为本地候选未发布。下方 v0.4.0-rc.1 支持矩阵增量与 v0.3.4 历史矩阵原文保留（“当前”均指对应历史批次；rc.13 仅扩展上述可选字段与渲染，不改变支持边界）。

# 支持矩阵与本地网络访问（LNA）

## v0.4.0-rc.1 当前支持矩阵增量（Contract v4 / 双模式 / Q1–Q8 / W17）

| 项目 | v0.4.0-rc.1 支持范围 | 明确边界与证据状态 |
|---|---|---|
| Android / PDF 输出 | minSdk 26、target/compile SDK 35；MediaStore `IS_PENDING`（API 29+）与 `.partial` 原子改名（API 26–28）不变 | 真机 `connectedDebugAndroidTest` **`NOT_RUN`**（测试 APK 已编译通过，无设备执行）；真机 `PdfDocument`（Skia）生成字节 `NOT_RUN`（ADR-001 Robolectric 不能 `startPage`） |
| 契约版本（Q6） | **仅整数 Contract `4`**；App/桥 `supportedVersions=[4]`；要求油猴脚本 `0.4.0-rc.1` | v1/v2/v3 整数版本返回 **415** 提示升级，非整数版本 **400**；不兼容旧脚本直接桥提交 |
| 模式选择（Q1/Q2/Q8） | 自动只读风险检测 → 弹窗展示代价 → 用户自选语义/视觉完备/正文；`meta.risk` 与 `losses` 记录 | 不静默切模式、不静默降级 article；无提示环境 fail-closed（`MODE_PROMPT_REQUIRED`）；纯油猴无受信任面选视觉完备 fail-closed（`TRUSTED_SURFACE_UNAVAILABLE`） |
| 语义模式（默认） | `captureMode="semantic"`，`coverageClass="U_sem"`：独立 DOM 文本行、rect/image/局部 fallback、http(s) 与受限 `mailto:`/`tel:` URI 及同源锚点 GoTo、书签标题、text/checkbox/dropdown 表单、open shadow 文本 | 只承诺 `E_text`/`E_link`/`E_layout` + 账本，**不承诺像素 `E_vis`**；字体替代宽度近似、跨阅读器差异记 M13 边界（G5 `NOT_RUN`） |
| 视觉完备模式（`U_ref`） | `captureMode="visual-complete"`、`trustedSurface="chrome-cdp"` 等受信任合成器帧栅格切片 + `underlayText` 可搜层 + 书签/链接覆盖 | **只承诺 S1–S3 像素闭包与声明参考光栅器/DPI 的对齐**，不承诺跨阅读器像素一致；桌面 Chrome 160 CDP spike 为 `W2_GO`；**Android WebView / MediaProjection / 已打包扩展 `captureVisibleTab` / 纯油猴受信任面均为 `NOT_RUN`** |
| 包络策略（Q3） | 默认 `document`（懒加载回顶、`H_cap=20000px`/`pCap=200`、动画冻结、sticky 流内、fixed 一份入账 `ENVELOPE_POLICY_APPLIED`、截断 `CONTENT_TRUNCATED` + `coverageRatio`；采集期间仍增长的页面不判 `complete`）；菜单 `viewport-sequence` 入口 | 无界/无限内容全量捕获原理不可能（T1/T2/T6）；超出包络必有截断账本与告警 |
| 交互可见态（Q4） | 默认 `visible`（不自动展开/不模拟 hover、focus、JS click；关闭 `<details>` 记 `INTERACTION_LIMIT_DOC`）；菜单 `expand-all` 仅静态展开 `<details>` 并恢复 DOM；菜单开关 `thoroughScrollContainerExpansion`（默认关闭）开启后在语义模式原地展开内部 `overflow:auto/scroll` 面板并恢复 DOM | JS click 驱动 Tab/手风琴、hover/focus 态不模拟（L2 非目标，显式声明） |
| 隔离与不可读区域（T3） | 跨域与同源 iframe、object/embed 均记 `OPAQUE_REGION`（M1+bbox）且内文不伪造；自定义元素 closed-shadow 宿主启发式记 `OPAQUE_REGION`；Canvas 记 `OPAQUE_TEXT`；局部空白/近黑 fallback 拒绝并记 `FALLBACK_BLANK_REJECTED` | 普通 `<div>` 上 closed shadow 在纯页面 JS 中无宿主标记（不伪造其内文，属 L2）；**真实 EME/DRM 保护平面 `NOT_RUN`**（基准仅用显式标注的 simulated 黑遮罩示意） |
| 颜色与透明（Q7/M9） | 默认 sRGB：oklch / color-mix / display-p3 文本正确归一 sRGB hex、元素 `#AARRGGBB` alpha 保留、组 opacity 进 `opacity` 字段；广色域记 `WIDE_GAMUT_L2`（M9） | ICC/广色域捕获未开放（`colorSpace != "srgb"` 原生拒绝），须待真机+目标阅读器验证 |
| PDF 交互（Q5） | 文本可搜（含栅格 `underlayText`，含 ShadowRoot 直接裸文本宿主上下文采集；超 2,000 字符/20,000 节点或布局不完整源截断均入账并置非 PASS）、http/https 与受限 `mailto:`/`tel:` 链接及内部 GoTo 注解（`viewport-sequence` 固定链接绑定文档级真实目标表、逐页可点且流内链接不重复；目标超出捕获范围省略并记 `LINK_SKIPPED`，合并遵守每页 1,000 / 总 10,000 链接与 30,000 片段上限）、标题书签；AcroForm `text`/`checkbox`/`dropdown`（widget `isPrinted=true` 并回读校验；表单值与静态文字互斥：栅格截图只遮蔽预筛选可输出候选字段且未输出页静态回填原值，结构化路径仅对已实际输出字段省略对应静态文本、被配额/边界/预算丢弃的字段保留静态文本） | 表单无 JS 动作（无 `/A`、`/AA`）；多选 `<select multiple>`、密码等保留视觉外观并记 `UNSUPPORTED_INTERACTION`（带 bbox），超出页面水平或垂直切片边界的控件求空集省略记 `PAGE_BUDGET_REACHED`、部分可见仅输出交集矩形；密码值不导出，`label` ≤500 码元，书签 ≤300 码元；表单真实点击/编辑与链接真实阅读器跳转在真机阅读器上 `NOT_RUN`；跨阅读器矩阵 G5 `NOT_RUN` |
| 本地桥与 LNA（W17） | 默认关闭、只绑 `127.0.0.1`、token 常量时间比较；Origin 分级（无 `*`；扩展 Origin 精确回显；普通网页 Origin 无 ACAO 且预检 403；`null` 预检 403）；方法/路径/ID 白名单；固定错误文案与本地脱敏审计 | 不开放局域网，不承诺 HTTPS 页面普通 `fetch` 跨域可读（普通网页 Origin 无 ACAO 是有意安全收敛；油猴请使用 `GM_xmlhttpRequest`/`GM.xmlHttpRequest`）；无 GM 的页面内 `fetch` 在普通 Origin 下受新 CORS 限制，这是 W17 安全取舍 |

---

### 历史 v0.3.4 支持矩阵（原文保留，不适用于 v0.4.0-rc.1）

| 项目 | v0.3.4 支持 | 边界 |
|---|---|---|
| Android | 8.0／API 26 及以上 | target／compile SDK 35；Manifest FileProvider authority 使用 `${applicationId}` 占位符与包名一致 |
| PDF 输出 | API 29+ MediaStore Downloads；API 26–28 应用专属目录 `.partial` 原子改名 | 不申请宽泛存储权限；本环境设备执行 `NOT_RUN`（API 26–28 分支已有跨 API 逻辑测试覆盖但未上真机跑） |
| 临时文件清理 | 主界面“清理临时文件”（后台线程）；自动孤儿清理节流并在锁外执行 I/O | 活动事务按身份与短时认领保护；已提交 PDF、其他应用文件、偏好设置不删除 |
| 图片资源 | 懒加载地址恢复（含占位 data URL 预激活识别与占位兜底放弃）、URL 去重与链接安全复用、有限重试、AVIF 浏览器转 JPEG、有效失败占位 | 单图 5 MiB；Base64 长度精确预估（兼容换行）与解码像素上限预检防图像炸弹；App 的 Contract v1／v2／v3 只接收 PNG／JPEG／WebP（MIME 与魔数不一致拒绝而非硬塞 HTML 错误页） |
| 正文内容（`article` 模式） | 标题、按 DOM 顺序的段落/块（容器直属文本不再统一前置颠倒顺序）、图片、表格；长文按原生页/块/段落预算预先切分多页 | 不做自由画布和复杂跨行／跨列表格；块/表行超预算在脚本侧显式切块或截断告警而非整单 400；App 分享直出限制输入长度并按预算分页 |
| 元素保真布局（默认 `structured`） | Contract v3 独立文本、图片、图标与矩形装饰；保留 DOM 顺序和源坐标；文本按字符中心单调切行；颜色支持 `oklch`／现代 CSS 色彩空间转换（浏览器不支持 canvas 回退时给出近似） | 复杂背景、canvas 等仅按局部区域栅格化（局部降级失败只丢该局部并告警，不让整份退成 article）；iframe／object／embed 等可能跳过并警告；纵向 `overflow` padding-box 与部分 `clip`／`clip-path` 规则生效 |
| SVG 与图标 | `<use>` 展开支持非零 viewBox `minX/minY`、百分比尺寸、自身样式与 `currentColor`、外链 `<use>` 处理与提示；防 A↔B 循环引用栈溢出（按路径环检测＋深度与节点预算）；`aria-hidden` 图形保留，`font-size:0` 图标容器不再误杀图标 | 外链 `<use>` 跨域内容受同源/加载限制，取不到时告警而非静默产出空符号；超出展开预算的极深引用会截断并警告 |
| 打印几何与页范围 | 不可变 `PageGeometry` 统一纸张、方向、边距、页脚、元素、链接和目标坐标；A4／Letter、横竖方向、0–144 pt 边距与最终物理页范围 | 页范围外链接与目标按规则过滤，内部目标被过滤时对应 GoTo 删除；被过滤页无链接时不触发无意义 PDFBox 重写；页脚保留原物理页码；visual 快照 `widthHint` 跟随 `contentWidth` |
| PDF 链接 | 逐行 fragment（重叠按较高阈值合并防紧行距粘连大热区），链接热区裁到绘制裁剪框；外部为绝对 HTTP／HTTPS 或受限 `mailto:`/`tel:`，内部目标 GoTo；链接描述 500 字符内按码点安全截断并拒绝 NUL/C0/DEL 控制符；链接 URI 拒绝 `userinfo` 内嵌凭据及非法 `java.net.URI` 字符（脚本侧预清洗编码或局部跳过＋警告） | App 不访问、预取或验证链接目标；桌面 PDFBox／PyMuPDF 回读不等于真实阅读器点击或跳转通过；链接热区极小碎片（<2pt 宽或 <3pt 高原生侧剔除）不生成 |
| 整页快照（显式 `visual` 兼容模式） | Contract v1 视觉切片 JPEG（按 ≤16,384px 高度分块共享一次 SVG 解析）＋文本层；`widthHint` 为打印内容区宽度；`fixed`/`sticky` 图层按视口处理 | 不再是默认路径；复杂 BiDi、垂直文字、伪元素、嵌入文档和跨域资源可能不完整；超大单资源超限按局部降级处理 |
| PDF 文本 | 中英等已覆盖码点可提取；CJK 使用打包 OFL 字体且 cmap 一一映射消除 20 个反查错位；缺字体时含 CJK 的 v3 文本抛错而非默认字体错映射 | 文本提取通过不等于真实阅读器鼠标／触摸选择通过；为消除别名而移除 cmap 的少数字符变体可回退系统字体显示 |
| 浏览器入口 | Tampermonkey 兼容 `GM_xmlhttpRequest` 与 Promise 式 `GM.xmlHttpRequest`（宿主只提供 Promise API 时也能正确消费）；`@noframes` 只在顶层窗口运行；系统分享兜底（MIME 支持带 charset 参数） | 未对具体浏览器版本做真机宿主认证；`@connect *` 保留以支持任意图床 CDN，权限最小化去掉未用的通知 grant |
| 本地桥与任务状态 | 仅 IPv4 回环 `127.0.0.1`，健康能力 `[1,2,3]`（`SUPPORTED_VERSIONS` 单源常量）；强制 `Content-Length` 与严格 UTF-8；错误码 400/401/409/411/413/415/500 分层明确 | 不开放 LAN，不提供远程服务；提前拒绝关闭 keep-alive；客户端按任务 JSON 的 `state` 字段判断 `CANCELLED`/`COMPLETE`，不要把 `error` 文本当机器码 |

## 独立元素与局部降级边界

浏览器采集的是实际 DOM 文本行框，不是 OCR，也不从截图猜测文字。不可见节点被排除；每行只分配给一个切片；跨页图片和装饰保留完整几何并由 Android 页面裁剪，横向画布外的元素裁剪到画布或跳过。链接与可见元素共用源坐标到页面坐标的 transform（`scale = min(contentWidth / sourceWidth, contentHeight / sourceHeight)`，高度比仅在切片高度超过内容区高度时生效；普通切片 `sourceHeight × scale ≤ contentHeight` 时即为恒定的 `contentWidth / sourceWidth`，对照 `PreparedPage.kt` `structuredTransform` INV-4；`textScaleX = 1`），多行链接逐行生成无外观 PDF 注解。超出节点、元素、字符、链接或序列化预算时会截断并显示警告（仅局部单页满额不会错误阻断后续有空位的页面切片）。结构化路径失败时默认 fail-closed 报错（抛出结构化采集错误），不自动降级为 article 正文重排；仅当调用方显式设置 `allowArticleFallbackOnError: true` 时才转入 article 并记录 `MODE_FALLBACK_EXPLICIT` 账本与告警，任何情况下都不自动退回整页快照。

以下情况需要目标设备与阅读器人工复核：复杂 BiDi 和组合字符、竖排、CSS `::before`／`::after`、Shadow DOM／iframe、跨页浮动元素、Web Font 度量差异、canvas 安全限制、未加载或需登录的资源。纯图片或局部 fallback 不被描述为独立可选择文本。

## LNA 与回环

某些浏览器会把页面到本机服务的请求纳入“本地网络访问”提示。只在确认目标为 PDF Blitzkrieg 的 `127.0.0.1:4750x` 时允许；不要为了本应用开放整个局域网或使用任意第三方远程桥。

App 的 Android 网络安全配置默认禁止所有明文流量，仅为不带子域的 `127.0.0.1` 设置回环 HTTP 例外。桥不监听局域网，也不提供按 URL 重抓网页的功能（防 SSRF）。

脚本通过 `GM_xmlhttpRequest` 或 `GM.xmlHttpRequest` 发出请求，以避开页面自身的 CORS／fetch 限制。请求默认不附带目标站 Cookie（`anonymous`／凭据策略与同源 fetch 回退对齐，减少第三方 Cookie 泄露面）。健康缓存有效时只探测缓存端口；缓存失效后在有限预算内探测 47500–47510；连续 401 报令牌不匹配而非误报无桥。无 GM 时的 `fetch` 回退仍受 CORS、HTTPS 混合内容与私有网络访问策略限制。

### 深链配对与手动配对

支持 `pdfblitzkrieg://connect` 与旧 `blitzkrieg://generate` 两个深链 scheme：

- 携带与当前一致的合法 token：直接启动本地桥（`START_ONLY`），供已配对一键拉起使用；不带 token 或 token 格式无效：不自动启动本地桥（`MANUAL_START_REQUIRED`），仅 Toast 提示用户手动点击「启动本地桥」或确认配对。非 `START_ONLY` 深链（含无令牌、无效令牌及待确认新令牌 `CONFIRM_REQUIRED`）还会在本次前台会话内（含旋转重建保存/恢复的标记）抑制 `MainActivity.onCreate`/`onResume` 的 `manual=false` 自动恢复，防止“用户此前已启用、被系统回收”的桥被无令牌/无效令牌深链拉回前台后自动开启；正常桌面图标等非深链入口进入前台时，若此前已由用户启用（`manuallyStopped=false`）且未手动停止，仍允许前台自动恢复。桥启动失败（`startForegroundService` 被拒或 `onStartCommand` 内启动异常）会将 `manuallyStopped` 重置为 `true`，避免失败后自动重启。
- 携带不同合法 token：App 弹出确认框说明来源与令牌尾号，只有用户点“替换并启动”后才 `adopt` 新 token；“保留原令牌启动”或“取消”都不会修改令牌。无确认的 Intent（包括第三方 App 显式拉起）无法改变 `TokenStore`。
- 深链 iframe 隐藏加载可能被页面 CSP `frame-src` 或无用户手势策略拦截：脚本提供回退点击/菜单指引与打开 App 提示。深链被拦截、令牌重新生成或跨端手动设置时，可在脚本菜单“设置本地桥令牌”输入，或在 App“手动配对令牌”中粘贴。错误 token 收到 401，不能通过关闭鉴权绕过。

## 真实宿主验证声明（v0.3.4）

仓库中的 DOM fixture、真实 Headless Chromium 元素级与像素验收、跨语言契约 parity（7 个真实浏览器采集契约经 JVM `ContractParser` 全过）、HTTP 合约测试、JVM 单测与已编译的 Android instrumentation 可用于复验；它们不等价于对手机端浏览器、新闻站点和油猴宿主的兼容性认证。

本版设备 instrumentation 在本环境中 `NOT_RUN`（无设备且 `/dev/kvm` 不可用），不是通过。历史 run 330 曾以桌面 Chromium 采集线上 `m.bilibili.com` 链接并经 JVM `PdfLinkPostProcessor` 写入 PDF 由 PyMuPDF 审计（67 注释、0 个 <3pt 碎片），这是桌面链路证据；真实 Android 宿主、真实搜狐全页、真实 PDF 阅读器 URI 点击与内部跳转、真机端到端以及 Edge 与系统打印同条件性能对比仍为 `NOT_RUN`，须在目标设备上确认。
