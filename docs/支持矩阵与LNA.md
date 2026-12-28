License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)

> **版本说明（v0.3.34，2026-12-28）**：当前版本为 App `0.3.34`（versionCode 43）与油猴脚本 `0.3.34`。本文档正文主体写于 v0.3.5，作为架构与流程基线保留；v0.3.6–v0.3.34 的增量与修复清单以根目录 `README.md` 的「v0.3.34 范围与当前改进」为准。文中如出现 `0.3.5` 版本号、旧哈希、旧版 verifier release profile 或旧签名证书 `e1758d37…`，均属 v0.3.5 历史记录，不适用于当前版本（v0.3.6–v0.3.34 debug 证书 `f4454d9c…92ba`；v0.3.15／0.3.16／0.3.17／0.3.18／0.3.19／0.3.34 APK 均已在构建环境生成并验签）。

# 支持矩阵与本地网络访问（LNA）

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
| PDF 链接 | 逐行 fragment（重叠按较高阈值合并防紧行距粘连大热区），链接热区裁到绘制裁剪框；外部仅绝对 HTTP／HTTPS，内部目标 GoTo；链接描述 500 字符内按码点安全截断并拒绝 NUL/C0/DEL 控制符；链接 URI 拒绝 `userinfo` 内嵌凭据及非法 `java.net.URI` 字符（脚本侧预清洗编码或局部跳过＋警告） | App 不访问、预取或验证链接目标；桌面 PDFBox／PyMuPDF 回读不等于真实阅读器点击或跳转通过；链接热区极小碎片（<2pt 宽或 <3pt 高原生侧剔除）不生成 |
| 整页快照（显式 `visual` 兼容模式） | Contract v1 视觉切片 JPEG（按 ≤16,384px 高度分块共享一次 SVG 解析）＋文本层；`widthHint` 为打印内容区宽度；`fixed`/`sticky` 图层按视口处理 | 不再是默认路径；复杂 BiDi、垂直文字、伪元素、嵌入文档和跨域资源可能不完整；超大单资源超限按局部降级处理 |
| PDF 文本 | 中英等已覆盖码点可提取；CJK 使用打包 OFL 字体且 cmap 一一映射消除 20 个反查错位；缺字体时含 CJK 的 v3 文本抛错而非默认字体错映射 | 文本提取通过不等于真实阅读器鼠标／触摸选择通过；为消除别名而移除 cmap 的少数字符变体可回退系统字体显示 |
| 浏览器入口 | Tampermonkey 兼容 `GM_xmlhttpRequest` 与 Promise 式 `GM.xmlHttpRequest`（宿主只提供 Promise API 时也能正确消费）；`@noframes` 只在顶层窗口运行；系统分享兜底（MIME 支持带 charset 参数） | 未对具体浏览器版本做真机宿主认证；`@connect *` 保留以支持任意图床 CDN，权限最小化去掉未用的通知 grant |
| 本地桥与任务状态 | 仅 IPv4 回环 `127.0.0.1`，健康能力 `[1,2,3]`（`SUPPORTED_VERSIONS` 单源常量）；强制 `Content-Length` 与严格 UTF-8；错误码 400/401/409/411/413/415/500 分层明确 | 不开放 LAN，不提供远程服务；提前拒绝关闭 keep-alive；客户端按任务 JSON 的 `state` 字段判断 `CANCELLED`/`COMPLETE`，不要把 `error` 文本当机器码 |

## 独立元素与局部降级边界

浏览器采集的是实际 DOM 文本行框，不是 OCR，也不从截图猜测文字。不可见节点被排除；每行只分配给一个切片；跨页图片和装饰保留完整几何并由 Android 页面裁剪，横向画布外的元素裁剪到画布或跳过。链接与可见元素共用源坐标到页面坐标的 transform（`scale = contentWidth / sourceWidth`、`textScaleX = 1`），多行链接逐行生成无外观 PDF 注解。超出节点、元素、字符、链接或序列化预算时会截断并显示警告（仅局部单页满额不会错误阻断后续有空位的页面切片）。结构化路径失败时只明确警告并降级正文重排，不自动退回整页快照。

以下情况需要目标设备与阅读器人工复核：复杂 BiDi 和组合字符、竖排、CSS `::before`／`::after`、Shadow DOM／iframe、跨页浮动元素、Web Font 度量差异、canvas 安全限制、未加载或需登录的资源。纯图片或局部 fallback 不被描述为独立可选择文本。

## LNA 与回环

某些浏览器会把页面到本机服务的请求纳入“本地网络访问”提示。只在确认目标为 PDF Blitzkrieg 的 `127.0.0.1:4750x` 时允许；不要为了本应用开放整个局域网或使用任意第三方远程桥。

App 的 Android 网络安全配置默认禁止所有明文流量，仅为不带子域的 `127.0.0.1` 设置回环 HTTP 例外。桥不监听局域网，也不提供按 URL 重抓网页的功能（防 SSRF）。

脚本通过 `GM_xmlhttpRequest` 或 `GM.xmlHttpRequest` 发出请求，以避开页面自身的 CORS／fetch 限制。请求默认不附带目标站 Cookie（`anonymous`／凭据策略与同源 fetch 回退对齐，减少第三方 Cookie 泄露面）。健康缓存有效时只探测缓存端口；缓存失效后在有限预算内探测 47500–47510；连续 401 报令牌不匹配而非误报无桥。无 GM 时的 `fetch` 回退仍受 CORS、HTTPS 混合内容与私有网络访问策略限制。

### 深链配对与手动配对

支持 `pdfblitzkrieg://connect` 与旧 `blitzkrieg://generate` 两个深链 scheme：

- 不带 token 或 token 与当前一致：直接启动本地桥，供已配对一键拉起使用。
- 携带不同合法 token：App 弹出确认框说明来源与令牌尾号，只有用户点“替换并启动”后才 `adopt` 新 token；“保留原令牌启动”或“取消”都不会修改令牌。无确认的 Intent（包括第三方 App 显式拉起）无法改变 `TokenStore`。
- 深链 iframe 隐藏加载可能被页面 CSP `frame-src` 或无用户手势策略拦截：脚本提供回退点击/菜单指引与打开 App 提示。深链被拦截、令牌重新生成或跨端手动设置时，可在脚本菜单“设置本地桥令牌”输入，或在 App“手动配对令牌”中粘贴。错误 token 收到 401，不能通过关闭鉴权绕过。

## 真实宿主验证声明（v0.3.4）

仓库中的 DOM fixture、真实 Headless Chromium 元素级与像素验收、跨语言契约 parity（7 个真实浏览器采集契约经 JVM `ContractParser` 全过）、HTTP 合约测试、JVM 单测与已编译的 Android instrumentation 可用于复验；它们不等价于对手机端浏览器、新闻站点和油猴宿主的兼容性认证。

本版设备 instrumentation 在本环境中 `NOT_RUN`（无设备且 `/dev/kvm` 不可用），不是通过。历史 run 330 曾以桌面 Chromium 采集线上 `m.bilibili.com` 链接并经 JVM `PdfLinkPostProcessor` 写入 PDF 由 PyMuPDF 审计（67 注释、0 个 <3pt 碎片），这是桌面链路证据；真实 Android 宿主、真实搜狐全页、真实 PDF 阅读器 URI 点击与内部跳转、真机端到端以及 Edge 与系统打印同条件性能对比仍为 `NOT_RUN`，须在目标设备上确认。
