> **版本说明（v0.4.0-rc.18，2027-01-02）**：当前候选版本为 App `0.4.0-rc.18`（versionCode 58）与油猴脚本 `0.4.0-rc.18`（Contract 仅 v4）。最新已发布 prerelease 仍为 `v0.4.0-rc.9`；`rc.10`–`rc.18` 均为本地候选未发布。rc.9 及更早段落保留为历史批次；本文 v0.3.x/v0.3.5 与 v0.4.0-rc.1–rc.5 正文段作为历史基线原样保留（段内“当前”均指对应历史批次）；最新 rc.18 实测证据缺口与运行编号见下方“当前候选版本”段落。

# Verifier 索引

- **v0.4.0-rc.18 PR #7 SonarCloud 质量门修复（2027-01-02，`feat/v0.4.0`，提交 `__RC18_SONAR_HEAD__`）**：门禁唯一失败条件 `C Reliability Rating on New Code`（要求 ≥ A）对应的 8 条 Reliability/Medium（全在生成的 `res/raw/blitzkrieg_extractor_user.js`）逐条确认为真问题并在源码修复：`structured.ts` 字号改 `Number.parseFloat`；`clipPathIsFullRect` 的 `inset(... round ...)` 空白归一化后 `split(" round ")` 去回溯；`parseCssColorRgba` 去 `\s*`（`/^rgba?\(([^)]*)\)$/i`）；两处渐变角度正则 `\d+(?:\.\d*)?`；删除 `rawStops` 循环冗余 `i = j - 1`；`raster-capture.ts` 两处 `sliceFrameIndex`（`number|null`）恒真 `!== undefined` 判断删除。`main` 同文的旧 `/^rgba?\(\s*([^)]*)\)$/` 两条未改（避免变为新代码问题）。TAP 397/397（复跑）、`tsc --noEmit` PASS、`:app:assembleDebug` 与 JVM 单测（Core 142 skip1 / Bridge 43 / App 8）BUILD SUCCESSFUL；脚本 **610,989 B** / SHA-256 `922740c810e70997504e7445f7e168de86feace00d7d144bc4a1e73ce106c246` / blob `a7b0f225670e39f03f26e8afea4881a0b40a6dc3`；APK **20,597,594 B** / SHA-256 `d71feebbd84631587e47d1ee83064ddfa7493244ef0dc20767051d7b239e7445`（证书同 rc.18，仅 v2 签名，versionCode 58）。clean_build / verify_release / benchmark / 安装树门禁 / OSV-STR 仍 NOT_RUN（无 ≥426 新编号）。
- **v0.4.0-rc.18 语义保真报告 OP-1.1~1.8 落地（2027-01-02，`feat/v0.4.0`）**：代理对安全截断；移除错误 `sortedSet` 排除（与空白页/`<tr>` 保护捆绑）；空白页提前记 `BLANK_PAGE`（M6/warn/恒带正宽高 bbox/2000 上限/计数守恒），`attStatus` 纳入 `emptyPages===0`；标题先可见过滤再限 2000 且用 `innerText`；滚动续页账本/恢复/克隆测量；链接 pt 阈值对齐、`<base>` 修正、预算分母；`<tr>` 原子软保护；下拉静态文本互斥。TAP 397/397（本轮无新增用例），JVM Core 142(skip1)/Bridge 43/App 8；脚本 611,031 B / SHA-256 `90b3a112…b3930`，APK 20,597,594 B / SHA-256 `accabd35…e46451`（均为 SonarCloud 修复前；修复后指纹见上一条），versionCode 58。clean_build/verify_release/benchmark/安装树门禁/OSV-STR/真机均 NOT_RUN（无 ≥426 新编号）。
- **v0.4.0-rc.17 GitHub 分支表表头错位修复（2027-01-01，`feat/v0.4.0`）**：横向滚动轨道线性化排除 table/role=table 结构，修复 GitHub branches 页横向溢出表格被误当卡片轮播、表头折叠错位问题。真实 Chromium 900px 视口复验表头与数据列对齐；TAP 397/397，JVM Core 142(skip1)/Bridge 43/App 8；脚本 602,684 B / SHA-256 `91a8ca8c…9c2cb5f`，APK 20,595,726 B / SHA-256 `88d883b7…ca1a8ef`，versionCode 57。
- **v0.4.0-rc.16 rc.15 残余缺陷报告有效方案（2027-01-01，`feat/v0.4.0`）**：行带切分修复 #216/#219 跳行；切片规划 `hardCapHeight` + Kotlin 恒定 `widthScale` 左对齐（超 0.2% 兼容兜底保留）；缺字/异常 advance/实色底 fallback/`root-scroll` 包含块/`document.fonts.ready` 有界等待；安全支持 `mailto:`/`tel:` 并收紧注入校验、可见 `aria-hidden` 跑马灯链接与 `pointer-events:none` 可见链接、同页锚点忽略 query、零尺寸 `<a id>` 合法。真实 Chromium 夹具与 CSS Zen Garden #219/#216 实采验证。脚本 602,253 B / SHA-256 `83b7bbe1…d75d6`，TAP 396/396，JVM Core 142(skip1)/Bridge 43/App 8；本机 APK 20,595,602 B / SHA-256 `36ac9a98…fe211`，versionCode 56。
- **v0.4.0-rc.15 五份 PDF 保真度报告缺陷修复（2027-01-01，`feat/v0.4.0`）**：BODY 自身 100vh `overflow:auto` 滚动壳按 `root-scroll` 展开（#219 实采 38/38 链接、3,835 非空白字符）；复杂/透明背景 fallback 下补画不透明 `background-color` 矢量底层（#189 6 个黑底矩形）；Structured/Visual/表单/advance 测量 paint 全部禁用 `liga/clig/dlig/hlig` 连字；空值输入框保留静态 placeholder；href 内部空格归一化为 `%20`（Font Awesome 恢复 9 个 Google Maps 链接、链接 51→60）。`mailto:`/`tel:` 仍按安全契约拒绝。脚本 596,919 B / SHA-256 `0013fa0f…ea0a19`，TAP 391/391，JVM Core 140(skip1)/Bridge 43/App 8；APK 20,593,354 B / SHA-256 `5b0e4b82…1d41a2`，versionCode 55。
- **v0.4.0-rc.14 滚动容器彻底展开开关（2027-01-01，`feat/v0.4.0`）**：菜单开关 `thoroughScrollContainerExpansion` 默认关闭；开启后语义模式原地展开内部 `overflow:auto/scroll` 面板（展开到 `scrollHeight`、拉高背景壳、下推底部装饰、采集后还原 DOM，warnings 记录数量）。脚本 594,944 B / SHA-256 `41792005…5346da`，TAP 387/387，JVM Core 139(skip1)/Bridge 43/App 8；本机 APK 20,593,010 B / SHA-256 `310e8c1e…3a0e68`，versionCode 54。
## 当前候选版本：v0.4.0-rc.18／versionCode 58／油猴脚本 0.4.0-rc.18（本机构建，完整流水线待重跑）

- **PR #7 全量审查修复批次（2027-01-01，`feat/v0.4.0` 提交 `cc22af8`，仅推分支、未发布）**：按 PR #7 全量代码审查报告修复 9 项——P1-1 共享 URL 逐组件归一化（`normalizeHttpUrl`，`toNativeUri`/`safeSourceUrl` 复用，保留合法 `%HH`、控制/空格/凭据/超长拒绝）；P1-2 语义采集 fixed/sticky 转换前与栅格 fixed 层测量统一在 `scrollTo(0,0)` 执行并在 finally 还原初始滚动；P2-3 `OutputStore.commit` 先解析 FileProvider URI 再置 finished，失败时删除已改名 PDF、关闭流、注销/释放 permit 后重抛；P2-4 续页克隆可下钻单子元素 wrapper 并只裁剪完全位于折线下的后代，无法安全裁剪时写 `CONTINUATION_UNSUPPORTED` loss，裁剪跨折线叶子记 `SCROLL_PANEL_OVERFLOW_DROPPED`；P2-5 面板筛选改为单次全量扫描，跳过的超溢面板一律写 `SCROLL_PANEL_OVERFLOW_DROPPED`（保留 6×+400px 续页上限为有意产品边界，越界不静默丢弃，loss 记录尺寸与上限）；P2-6 `double` 文本装饰绘制两条分离线段（总高不低于 0.9px，不改 solid 厚度）；P2-7 移除图片 fallback 等待计时器上的 `unref()`（旧 6 项 `cancelledByParent` 消失）；P2-8 viewport-sequence 逐帧收集 fixed 层文本/标题并映射到所属分页本地坐标；P3-9 `classifyFontFamily` 按 CSS fallback 顺序逐项判定。脚本 **584,633 B**、SHA-256 **`1f3fa90470cfd9380b016911977fa6cb47422d3dc637c56eef878c1d1d2a72a3`**、git blob `d1d7d35bec9e855acb1476ffe0e355f98e8e7262`（`dist`==`raw`）；版本仍为 `0.4.0-rc.13`（versionCode 53，不 bump）。新增回归：`userscript/test/v040-round10-review-fixes.test.mjs` 8 项（TAP **383/383**（0 fail / 0 skipped / 0 cancelled））、`core/.../UrlNormalizationFixtureTest.kt` 2 项、`app/.../OutputStoreTransactionTest.kt` 2 项（app 新增 test-only Robolectric 4.14.1 依赖，与 core 同版本，已更新 `app/gradle.lockfile`）；增量 Gradle BUILD SUCCESSFUL：Core 139（1 skip ADR-001）/ Bridge 43 / App 8。`clean_build`/`verify_release`/`benchmark`/安装树门禁/OSV-STR 本轮未重跑（`verifier/runs` 最新仍 425，`benchmark-v2.json` 最新仍 rc.12，活跃 profile `paths` 仍为 423/424），发布前须以 ≥426 新编号整套重跑并回填。
- **v0.4.0-rc.13 快照批次（2027-01-01，`feat/v0.4.0` head `b25bf6b`，仅推分支）**：CSS Zen Garden #110 保真修复（全局堆叠上下文绘制顺序、`fontFamily`/`textDecorationStyle`/`strokeStyle` 可选契约字段、monospace/serif 字体分类、`matrix[0]=1` 字宽拟合、行内真实空格 glyph、`abbr` 点状下划线）与 `overflow:auto` 续页（第 1 页保留 1316px 布局，第 2 页克隆隐藏 Requirements/footer，移动端 393px 视口不再误展开）。脚本 **574,340 B**、SHA-256 **`c575ce77a8bbc2ebbcb0551c55c3183cfb79a580d9abb3388191d1fe458be425`**、git blob `d9c9bcc9004b73b2b80fb6e45a194782bd605bd7`（`dist`==`raw`）；快照 APK **20,723,271 B**、SHA-256 `96aa8170…1a837`、证书 `b2e7505f…19d93ea`（与 rc.12/rc.9 不同，需先卸载旧 debug 包）、`versionCode='53' versionName='0.4.0-rc.13'`；快照记录 TAP **375/375**（本环境 Node 22.24.0 干净克隆复跑 **369 pass / 0 fail / 6 cancelled**，均在 `v040-round4-fixes.test.mjs`，待复核）、增量 Gradle Core 135（skip 1）/Bridge 43/App 6。
- **rc.13–rc.18 证据缺口（重要）**：`rc.10`–`rc.18` 均**未新增任何 `verifier/runs` 编号留痕**；最新运行编号仍为 rc.10 的 `422`（benchmark）/`423`（clean_build）/`424`（verify_release）/`425`（安装树门禁）；`benchmark-v2.json` 最新为 `version=0.4.0-rc.12`（9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`，非原始证据包重跑）。活跃 profile `verifier/releases/v0.4.0-rc.1.json` 的 release/script/apk 字段已为 rc.18，但 `paths.buildResult` 仍指向 `423-v040`（rc.10 证据），**rc.18 发布前必须用新编号（≥426）整套重跑 benchmark / clean_build / verify_release / 安装树门禁 / OSV-STR 并回填 profile 与文档**。

- **固定准出结论：证据不足，暂不能准出/关单。** G1（v0.3.34 真机 PDF）`NOT_RUN`、G5（跨阅读器真机矩阵）`NOT_RUN`、Android `instrumentation` `NOT_RUN`、原始 17 线上样本重跑 `NOT_RUN`；本地 benchmark 样本全部为**非原始证据包重跑**。
- **v0.4.0-rc.10 图标字体栅格化与表单外观修复批次（历史批次，`feat/v0.4.0`，本地验证完成待发布确认）**：针对 rc.9 在「已登录账号 + Edge 浏览器翻译」SonarCloud Issues PDF 中暴露的缺陷——可见图标字体文本（Material Symbols Rounded PUA / Echoes，均在 aria-hidden span）被文本过滤丢弃、`...` 省略号丢失留下空白药丸、只读 `<input>`（Priority）AcroForm 外观 pt/px 混用裁顶且 widget 矩形退化为内容框。修复：`collectTextIconFamilies`/`isIconTextNode`/`drawTextIcon` 将可见图标字体文本节点栅格化为 `img://text-icon-*` PNG、`visibleAriaHiddenPunctuationText` 保留可见 aria-hidden 纯标点、`collectLayoutFormFields` 改用 `visibleAncestorClipBox` 输出完整控件框、Android `writeTextAppearance` 修正位图像素单位。TAP **367/367**（新增 rc.10 2 项）；`422` benchmark（exit 0，9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`423` clean_build（`localOk=true`，113 输入，414,928 ms，APK `1cbf47bb…57e3a13`/20,579,846 B，脚本 `7df1a1b1…4b35e1b`/543,276 B，证书同 rc.9 `86ad86e4…227412b`）、`424` verify_release（**8/9 PASS**，工具自测 48/48，TAP 367/367，唯一 `protected_117` `changed=0, missing=52`）、`425` 安装树门禁（exit 0，69 包）。真实源站复采 23 个图标/3 个省略号/表单框 173×36，模拟 Edge 翻译 43 个节点包裹后一致；Kotlin Priority 外观专项测试通过；OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15 pass + 5 na + 2 fail）。
- **v0.4.0-rc.9 语义模式嵌套 SPA 外壳保真修复批次（历史批次，`feat/v0.4.0`，2026-12-31 已发布 prerelease）**：修复 SonarCloud Issues 实采 PDF 缩为 623px 窄条、右侧元数据列缺失——`isPageScrollContainer` 同时识别纵向/横向大滚动壳，`expandScrollContainers` 将页面滚动壳与大型 `overflow` 裁切祖先壳一并 pin 到完整 scroll extent、放宽高度/overflow，展开期间复位 `scrollLeft`/`scrollTop` 并在 `restore()` 还原。TAP **365/365**（新增嵌套壳 jsdom 回归）；`417` benchmark（exit 0，9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`419` clean_build（`localOk=true`，113 输入，403,589 ms，APK `4497deef…e80922b`/20,577,598 B，脚本 `04bd8686…7ed1f73`/531,954 B，新证书 `86ad86e4…227412b`）、`420` verify_release（**8/9 PASS**，工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`）、`421` 安装树门禁（exit 0，69 包）。真实源站 623×900 复采 `sourceWidth=1280`、1 页高 1258，5 条 issue 与右侧 `es2015`/`L6696`/`5min effort`/`11 hours ago` 元数据全部进入契约；OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15 pass + 5 na + 2 fail）。 发布记录：已推 `feat/v0.4.0` 至 `bd558866d2f62ddbee974fd2ea79a31007eb5be1`；annotated tag `v0.4.0-rc.9`（对象 `84a259f93642036697628f58da92b98a93d1d7f2`）；prerelease id `505858605`（`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.9`，APK 20,577,598 B SHA `4497deef…e80922b` 与 103 B `.sha256` 回读一致；另附 `Blitzkrieg-Extractor.user.js`（531,954 B，SHA-256 `04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`）与同名 95 B `.sha256` 已补传并公开回读）；分发仓 `scriptCommit` `eb29ab36065996fd8fadfafdc51e1979024ada40`、README 提交 `0a5cef75a20c3819b1115794475132f194b63f87`（S1/S2 脚本 blob 一致，Raw/jsDelivr 一致）；`main` 仍 `3146d21`、PR #7 open/unmerged、`rc.1`–`rc.8` 未动。
- **v0.4.0-rc.8 SonarQube Cloud 实采修复批次（历史批次，`feat/v0.4.0`，已发布 `v0.4.0-rc.8` prerelease 与分发仓 `scriptCommit` `169b813…`）**：`clipPathIsFullRect` 识别全矩形 `clip-path: polygon(...)` / `inset(0)` 为无裁剪（深色按钮背景恢复、不再误入 complex 位图黑屏拒绝）；关闭 `<details>` 内容按 `::details-content` 语义排除（FAQ 答案不再重叠）；元素最小可见尺寸 2.5px→0.5px（2px 汉堡线恢复）。TAP **364/364**；`413` benchmark（exit 0，9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`414` clean_build（`localOk=true`，113 输入，246,075 ms，APK `c6e1bfe1…1ee1598d`/20,577,198 B，脚本 `006dfbcb…65c4311`/529,616 B，新证书 `9036804b…586ac3c`）、`415` verify_release（**8/9 PASS**，工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`）、`416` 安装树门禁（exit 0，69 包）。670px 源站复采确认修复；OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15 pass + 5 na + 2 fail）。
- **v0.4.0-rc.7 保真度补强批次（历史批次，`feat/v0.4.0`，已发布 `v0.4.0-rc.7` prerelease 与分发仓 `scriptCommit` `eb4780b…`）**：`linearGradientRects` 支持最多 8 层纯 `linear-gradient(...)`（逐层 `background-clip`/边框内缩、纯色层单 rect、半透明 `#AARRGGBB`、底→顶顺序，非纯线性层仍回退位图），携程 AI行程助手/旅游地图多层渐变卡由 666×148 位图 fallback 改为矢量；`collectPoolCandidates` 保留窗口内软 keep-span 边界防止密集文本行底边挤出模块边界。TAP **361/361**；有效流水线 `408` benchmark（exit 0，9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`410` clean_build（`localOk=true`，113 输入，230,681 ms，APK `a89be197…656bf03` / 20,576,554 B，脚本 `f8b8ca61…4c077` / 527,038 B，新证书 `f50f4b91…967aa7`）、`411` verify_release（**8/9 PASS**，工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`）、`412` 安装树门禁（exit 0，69 包）；`407`/`409` 为容器缺 PDFBox/离线单测运行依赖失败留痕并保留。真实线上携程 `sourceWidth=1193`、2 页、「企业商旅」标题与正文同页，page1 fallback 6→4、rect 484→613。OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15 pass + 5 na + 2 fail）。
- **v0.4.0-rc.6 定向改善批次（历史批次，`feat/v0.4.0`，已经用户确认发布 `v0.4.0-rc.6` prerelease 与分发仓 `scriptCommit` `6b0b9c3f…`）**：① `collectCardKeepSpans` 新增 Leg 10 透明模块（短标题+正文兄弟块、无填充/边框/阴影/圆角）整体原子保护 + Leg 11 独立 `img/video/canvas`（≥24px）原子保护，解决携程「企业商旅」标题与正文被切页并保护图片不被拦腰切断；② `structured.ts` 将纯 `linear-gradient(...)` 按 `getComputedStyle` stops 精确插值输出为矢量色带 `rect`（轴向色带/斜向网格、sRGB 预乘 alpha 插值、圆角与祖先裁剪），不再进入 SVG 克隆位图 fallback；多层/`url()`/radial/repeating/显式 background-size 仍走原位图 fallback；③「酒店推荐」仅 3 卡经实测为源站轮播当前帧仅 3 张 `visibility: visible`、第 4–6 张源站自身带 `pas_hidden` 且 `visibility: hidden`，属忠实采集，不改代码仅在文档注明。版本四字段同步 `0.4.0-rc.6`/`versionCode=46`。本轮新跑 benchmark `403-v040-run-benchmark-v2`、clean_build `404-v040`、官方 `verify_release` `405-v040` 与安装树门禁 `406-v040-verify-node-modules-install`；TAP **358/358**；真实线上携程采集 `sourceWidth=1193`/2 页/「企业商旅」标题与正文同页、横幅渐变产出 129 段矢量 rect。**安全扫描如实披露**：重扫 OSV 于 2026-12-31 新增 4 条 `ws@8.23.1`（`benchmark/package-lock.json` 中 puppeteer-core 开发依赖，`build-or-test`）公告，`cleanRuntime=true`/`runtimeFindingCount=0`，但 `cleanExecutableScopes=false`/`executableFindingCount=4`，STR 22 条 **15 pass + 5 na + 2 fail**（SD-10/A06）；本轮未升级 benchmark 开发依赖（超出三处定向改善范围）。
- **PR #7 第八轮审查修复批次说明（历史批次，`feat/v0.4.0`，仅推分支）**：本轮处理第八轮筛选报告 CodeRabbit review `6557378709`（基线 `511e83f`，基线 SonarCloud Check `163127976385` success）**10 条新评论全部采纳**（`#154`–`#163`，P1 4 / P2 6，0 误报）：默认 scope 一致性（`#156`）、栅格遮蔽只改 `-webkit-text-fill-color`/`caret-color` 保留 `currentColor` 外观（`#159`）、表单字段祖先 overflow 裁剪交集（`#160`）、`test_tool.py` 彻底临时目录化 + 独立硬失败安装树门禁 `verify_node_modules_install.py`（`#163`，前置 `cd userscript && npm ci`）、导航剩余超时预算（`#155`）、重建后 `chromeBrowserWs` 更新（`#157`）、三处缩放公式补全高度比（`#158`）、固定链接坐标/逐页 `goto` 断言加严（`#161`/`#162`）、非 `START_ONLY` 深链前台自动恢复抑制与 `start()` 失败 `manuallyStopped=true`（`#154`）。本轮新跑 benchmark（`387-v040-run-benchmark-v2`）、干净构建（`388-v040`）、官方验收（`389-v040`）与显式安装树门禁（`390-v040-verify-node-modules-install`），重导 parity、重跑 GAV 导出与真实 OSV 重扫。验证完成后经用户授权已发布 **`v0.4.0-rc.3` prerelease**（APK 资产与本轮 `388` 本地产物同字节上传）并将分发仓同步至 `scriptCommit` **`26857cb49683f5fa5e463a42a46e85a7119f3840`** 与 README 提交 **`f1a83a2770a425005e7aade705ea8f26f50cfa3f`**；**`v0.4.0-rc.1`/`v0.4.0-rc.2` tag/prerelease 资产与主仓 `main` 全部未动**；活跃 profile 仍绑定本轮本地干净构建 `388`/`389`（验收证据留痕不变）。历史 `352`–`386`（含第七轮 `384`–`386`）留痕原字节保留。 **后续第 9 轮用户定向语义改进（仅推分支、未发新 tag）**：模式弹窗改 DOM 复选框「下次不再弹出」（`choiceSource="saved-preference"` 三端同步、非模态限制横幅、菜单恢复开关）+ 弹性超页恢复并激进升级为分层 DP（普通 +30% / 卡片 +45%），本地新跑 `391` benchmark、`392` clean_build、`393` verify_release、`394` 安装树门禁；活跃 profile 现绑定 `392`/`393`。已发布 `rc.3` tag/资产与分发仓 `26857cb4…` 全部未动。 **后续真机反馈 ④⑤ 修复（仅推分支）**：初始 `text`/`dropdown` `/AP` 改由内嵌 OTF 3x 绘制+`LosslessFactory` 透明 SMask 嵌入（`needAppearances=false`、去 `/MK`、边框宽 0，样式 `fontSize`/`color`/`align` 三端同步），表单控件原子软保护+中心归属、段落防孤行转软保护、普通弹性 +40% 与碎页拒绝；本地新跑 `395` benchmark、`396` clean_build、`397` verify_release、`398` 安装树门禁，活跃 profile 绑定 `396`/`397`（113 输入）。已发布 `rc.3` tag/资产与分发仓未动。
- 活跃可运行 profile：**`verifier/releases/v0.4.0-rc.1.json`**（仍绑定 rc.10 干净构建 **`423-v040`**、官方验收 **`424-v040`** 作为 `paths` 历史证据；`protectedEvidence` 不变；`unitTests` Core **142**（skip 1）/Bridge **43**/App **8**，skip 白名单仅 ADR-001，`scriptTests` TAP **397/397**，`minTests=48`；`inputManifest` **113** 文件含全部 5 个 `gradle.lockfile`、`userscript/package-lock.json` 与 `userscript/node_modules/.package-lock.json`）。重跑请换 **≥426** 新文件名（`≤425` 不要覆盖）。profile 版本字段已同步为 `versionName=0.4.0-rc.18`、`versionCode=58`、脚本 `@version`/`script.version` 均 `0.4.0-rc.18`（桥 `EXPECTED_SCRIPT_VERSION` 与 `SCRIPT_VERSION` 同步 `0.4.0-rc.18`）；`paths.buildResult=/workspace/verifier/runs/423-v040-clean-build-result.json`（rc.10 历史证据，rc.18 未重跑）、`paths.apk=/workspace/pdf-blitzkrieg-0.4.0-rc.18-debug.apk`、脚本 SHA-256 `90b3a112…b3930`（611,031 B）、APK SHA-256 `accabd35…e46451`（20,597,594 B）、证书 SHA-256 `f4454d9c…92ba`（与 rc.16 起相同的 debug 密钥库，仅 v2 签名）。
- **上一轮 `rc.2` 发布前批次（`362`–`366`）完整重跑说明（历史保留）**：`clean_build.py`（`362-v040`，`ws=/tmp/pdfb-v040-clean-ws-362`，`localOk=true`，总耗时 306,161 ms，Gradle 构建步 210,161 ms，105 个输入 manifest 双向一致）、官方 `verify_release.py`（`363-v040`，8/9 PASS，仅 `protected_117` 报 `changed=0, missing=52`）、`run_fixture.py`（`364-v040` exit 0，27/27 PASS，文件字节未改仅运行时指定 Chrome 路径）、4 个 `verify-*.js`（`365-v040-verify-js` exit 0，4/4 passed）、`run_benchmark_v2.py`（`366-v040-run-benchmark-v2` exit 0，含 W2 spike `W2_GO`、样本 9/9、负面 4/4、模式面 4/4，探针 6/6 与加严 `.stack`、A1–A4 视觉契约规则校验全过、双光栅器 MAD=0.0），以及离线严格锁 12 任务（`:app:assembleDebug` + 6 个 debug/release JVM 测试任务全绿：Core 125×2 / Bridge 39×2 / App 5×2 + core/bridge/app `:assembleDebugAndroidTest` + `:benchmark:runner:assembleDebug` + `:licensesCheck`）一次 `BUILD SUCCESSFUL`、OSV 实扫（`cleanRuntime=true`、`cleanExecutableScopes=true`）、STR 22（`0 fail`）与 REUSE（通过）。本轮新构建 debug 脚本 SHA-256 `99b7e19917b84bfc64c0fab49941bb9b8923da73ad68a2f52eb8b14817b69063`（439,195 B，git blob `62747ce318af01d202870c2ce1dad9af89450bfa`）；隔离构建 APK SHA-256 `17e1f48dca50acf20cdc678c1fd6a75020ae3897244d435284a97f78b4efede4`（20,548,014 B，未上传、未替换 prerelease 资产），证书 SHA-256 `a10ddef04c3834053cd303256b73db292c4a509f3bbe3478b117f7fc6ae0387d`（本审查修复容器新 debug 密钥库，与上一轮 `b75d14c0…` 不同，覆盖安装前需先卸载不同证书旧包）。
- **上一轮发布容器（首轮 prerelease 快照，历史保留）**：`359-v040`（`localOk=true`，脚本 SHA `d0167b91…` / 417,077 B，APK `0d417159…` / 20,540,078 B，证书 `b75d14c0…`，Core 115/Bridge 32/App 4，TAP 255）、`360-v040`（verify_release 8/9 PASS）、`361-v040`（run_fixture 27/27）——已上传到 GitHub prerelease 的 APK 即对应这批产物，其字节未被本次审查修复改动。
- **实测官方 `verify_release.py` 最新结果（`424-v040`，本轮）**：报告 `verifier/runs/424-v040-release-verification-result.json`，`result="FAIL"`（exit 1），**9 项检查中 8 项 PASS**（`build_result_and_clean_provenance, apk_archive_and_hash, script_header_and_six_way_bytes, junit_xml_exact_and_skips, script_node_tap_tests, apk_signature_badging_manifest, font_and_shared_constants, verifier_tool_self_tests`，其中工具自测 **48/48** PASS、`ran=48`、TAP 367/367），`deviceInstrumentation="NOT_RUN"`。唯一失败项报 **`baselineChanged=0, baselineMissing=52`**（`baselineFilesVerified=655`）。历史 `368`/`371`/`374`/`377`/`380`/`383`/`386`/`389`/`420` 等报告原样保留。
  - **52 缺失的精确构成与原因**：`evidence-baseline.json` 的 655 个键中，**603 个被 `git ls-files` 跟踪**（本机 603/603 大小与 SHA-256 完全一致，0 改动）；其余 **52 个从未提交进 git 历史**（`git rev-list --all --objects` 路径命中 0，`git ls-files` 不含）：15 个是被 `.gitignore` 忽略的 `benchmark/results/**/*.pdf`，37 个是早期 `verifier/runs/` 图片/PDF/日志（原作者机器本地产物，上游曾清理临时负载）。因此在任何 fresh git clone 上，原封不动的 `verify_release.py` 遍历 655 项都会得到 `missing=52`、`changed=0`。我们**不修改 `verify_release.py` 或 `evidence-baseline.json`、不伪造这 52 个字节**，而是如实保留 `FAIL` 记录并写进 README/SPEC/PR。
  - `in117`（`verifier/runs/117-v016-portal-contract.json`，158,687 B，`0c8c0239…`）与冻结文件 `verifier/v1..v6`、`verify_artifact.py`、`verify_release.py`、`clean_build.py`、`evidence-baseline.json`、`releases/v0.3.*.json` 以及所有 ≤386 已跟踪历史运行留痕全部 **`git diff` 为 0**（本轮合法修改审查涉及的源码/测试、`bench_common.py`/`run_benchmark_v2.py`/`test_bench_helpers.py`、`test_tool.py` 与新增 `verify_node_modules_install.py`、重生成 bundle、重导 parity、重跑 GAV 导出与真实 OSV 扫描结果、文档与活跃 profile，并新增 `387`–`390` 留痕；`verify_release.py`/`clean_build.py`/`fingerprint.py`/`cve_scan.py`/`security_audit.py`/`export_runtime_gavs.py` 本轮未改）。
- **本轮运行留痕编号（全部为新编号，未覆盖任何旧文件；`≤377` 均原样保留）**：
  - `352-v040-*`：第一次干净构建通过（`localOk=true`），当时 `npm test` 尚未显式指定 TAP reporter（Node 24 默认输出 `ℹ` spec 汇总，官方 `parse_tap_summary` 无法读 `ℹ`）；随后在 `userscript/package.json` 将 `test` 脚本改为 `node --test --test-reporter=tap` 后以新前缀重跑。`352` 全套文件原样保留。
  - `354-v040-*` / `355-v040-release-verification-result.json`：第二次干净构建与官方验收（均通过各自本地门禁/8-9 检查），当时尚未修复浏览器回归发现的 SVG 图标误杀；原样保留不覆盖。
  - （前容器历史凭证，原样保留非当前 Release 产物）`356-v040` / `357-v040` / `358-v040`：首个容器修复图标误杀后的干净构建、官方验收与 E2E 留痕（APK `03a3a8fd…`、证书 `80a84faf…`），随后环境容器整体被平台重建。
  - `359-v040-*`：**当前 Release 绑定的干净构建**（新替换容器内从零重建环境重跑：`359-v040-clean-build-result.json`，`localOk=true`，总耗时 287,593 ms，Gradle 步 204,593 ms，`ws=/tmp/pdfb-v040-clean-ws-359`；TAP **255/255**；JVM Core 115(skip 1)/Bridge 32/App 4；脚本六方 SHA-256 `d0167b91aee9e911a4048e001525ba0c907396175941af0bbee4e910dc2ba10d`，417,077 B，git blob `a037bb6f9920481a9d9b15555c45a06e20c55fef`；APK **20,540,078 B**，SHA-256 `0d417159ae56de0df03651a15f92148380a321ffdf21853355619514d11387ee`，证书 `b75d14c0a8e774f032f3449f5ccf9c588eb2224ac58ce1f98a6b2e65e00921d7`）。
  - `360-v040-release-verification-result.json`：新容器官方 `verify_release.py` 原样执行结果（**8/9 PASS**，唯一失败为 `protected_117_and_historical_files_untouched` 的 `changed=0, missing=52`，`deviceInstrumentation="NOT_RUN"`，整体 `result="FAIL"`、exit 1，原因同上）。
  - 留痕追加：第二轮 `369`–`371`、第三轮 `372`–`374`、第四轮 `375`–`377`、第五轮 `378`–`380`、第六轮 `381`–`383` 与历史全部原样保留；第七轮 `384`–`386` 与本轮第八轮新增 `387-v040-run-benchmark-v2.log`/`.exit`（exit 0）、`388-v040-clean-build-result.json` 与 `388-v040-*`（`localOk=true`，112 inputs）、`389-v040-release-verification-result.json`（8/9 PASS，`changed=0, missing=52`）、`390-v040-verify-node-modules-install.log`/`.exit`（exit 0，`npm ci` 后真实安装树硬门禁通过）全部原样保留；后续 rc.6/rc.7/rc.8 的 `403`–`416`（含 `407`/`409` 环境失败）同样原样保留；rc.9 新增 `417-v040-run-benchmark-v2.log`/`.exit`（exit 0，`version=0.4.0-rc.9`）、`418-v040-userscript-*`（工具通道中断仅留 typecheck/test/build 步骤日志，3 步 exit 0）、`419-v040` clean_build（`localOk=true`，113 inputs，403,589 ms）、`420-v040-release-verification-result.json`（8/9 PASS，`changed=0, missing=52`）、`421-v040-verify-node-modules-install.log`/`.exit`（exit 0，69 包）。 rc.10 新增 `422-v040-run-benchmark-v2.log`/`.exit`（exit 0，`version=0.4.0-rc.10`）、`423-v040` clean_build（`localOk=true`，113 inputs，414,928 ms，Core 135）、`424-v040-release-verification-result.json`（8/9 PASS，`changed=0, missing=52`）、`425-v040-verify-node-modules-install.log`/`.exit`（exit 0，69 包）。
  - `361-v040-run-fixture.log` / `.exit`：新容器 `run_fixture.py`（文件字节未改，仅运行时内存指定 Chrome 路径）执行结果，**exit 0、27/27 PASS**，捕获 3 个非空 SVG 图标；同容器 4 个 `verify-*.js` 全部 `passed`、W2 spike 新测为 `W2_GO`、benchmark-v2 新测 9/9+4/4+4/4（`benchmark-v2.json`）。
- **合规与基准补充（不进 `verify_release.py` 9 项内，单独实测）**：`benchmark/v040/run_benchmark_v2.py` 一键运行 exit 0（凭证 **`387-v040-run-benchmark-v2`**，样本 9/9、负面集 4/4、模式/受信任面 4/4，探针 6/6，`cdpSessionRebuilds=0`；本轮 run `387` 实测 A7 拼接回渲染 vs 参考序列 `mad255=0.0010421777777777778`（**非零精确值，单位 [0,255] 像素均值绝对差**，`deltaGt8Ratio=0.0`），A7 `pdfAudit` 双光栅器 `worstMADNormalized=6.539154684095861e-06`、`worstDeltaGt8Ratio=0.0`；历史值分开保留不混写：第七轮 run `384` 该项 `mad255=0.0`（精确零），第六轮 run `381` 为 `0.001042488888888889`（`#149`）；A1–A4 另过 `visualContractValidUnderV4Rules` 且 `worstMADNormalized=0.0`）；W2 CDP spike `W2_GO`（仅桌面 Chrome CDP 面）；`security_audit.py` STR 22 条 `17 pass / 5 na / 0 fail`；`export_runtime_gavs.py` 重导出 50 个 GAV 后 `cve_scan.py --runtime-gavs ... --fail-on-executable-vuln` 通过（`runtimeGavsSha256` 重绑为 `0edc7f3876f4b365e4fe5fb93c1994543210e9556150612b9a10e0f0444954ab`；runtime=0，可执行 scope 0 漏洞，`executableFindingCount=0`；`metadata-or-internal-tooling` 65 条残余作为门禁外残余披露：44 条 `_internal*` 含 UTP host plugins、21 条纯 `*DependenciesMetadata`）；`licensesCheck` 通过；`reuse lint` 通过；Python 工具自测 **48/48**（`test_tool.py` 21 + `test_cve_security.py` 27，0 skipped）与 benchmark helper 单测 **26/26** OK（venv python）。

### 当前活跃验收工具（`verifier/tool/`）补充模块（v0.4.0-rc.1 新增，审查修复已加固）

| 模块 | 职责与设计要点 |
|---|---|
| `cve_scan.py` | 真实 OSV 扫描器：收集各模块 `gradle.lockfile` 与 npm `package-lock.json`（校验 `integrity`），走代理 + 硬超时 + 有限重试调 OSV `querybatch` + 漏洞详情。scope 口径不变（`--runtime-gavs` 命中 `runtime`，其余非 `_internal` 归 `build-or-test`，npm `dev` 也归 `build-or-test`）。**证据绑定（`#75`/`#76`/`#86`/`#87`/`#88`）**：每个 Gradle 与 npm lockfile 及 `--runtime-gavs` 文件只读一次原始 bytes，解析与 SHA-256 均基于同一份 bytes（报告写 Gradle `lockFileSha256`、npm `npmLockFileSha256`/`npmLockFiles` 与 `runtimeGavsSha256`；相对 `--runtime-gavs` 路径一律按 `--repo` 解析不看 cwd，`runtimeGavsSource` 记录 repo 相对路径、仓外记录规范化绝对路径）；`dependency-inventory.json` 同时保存生成时的 `lockFileSha256`、`npmLockFileSha256`、`npmLockFiles` 与 `runtimeGavsSha256`/`runtimeGavsSource`（`#105`）；发现规则抽为 `discover_lockfiles()` 与审计共用（`#106`），并输出 `excludedResidualRisk` 披露对象（`#104` 策略 B，明确包含 UTP host plugins 在测试宿主可执行的残余风险）。**防假绿门禁**（`NO_INPUT`/`RUNTIME_GAVS_INVALID`/`RUNTIME_SCOPE_UNKNOWN`/`NPM_INTEGRITY_MISSING` 写 `status=FAILED` 且全 false 并非零退出）保持不变 |
| `verify_node_modules_install.py` | `#163` 显式真实仓库 npm 安装树硬门禁（独立于冻结的 `verify_release.py`）：前置要求 `cd userscript && npm ci`；若 `userscript/node_modules/.package-lock.json`/`package-lock.json` 缺失、符号链接、`check_node_modules_lock_consistency` `checked != True`、`packagesChecked <= 0` 或清单遗漏锁文件，抛 `RuntimeError` 并 CLI **exit 1**（输出 `status="FAILED", pass=False`，绝不把 `checked: false` 当通过）。`test_tool.py` 只保留临时目录夹具并在模拟无 `node_modules` 干净检出中子进程自测通过；本模块在 `npm ci` 后对本仓库实测通过（run `390`） |
| `security_audit.py` | W17 STR 22 条合规审计：逐条由源码/配置/Manifest XML/JUnit 引用/`cve-scan.json`+`dependency-inventory.json` 谓词计算 `pass`/`na`/`fail`，输出 `benchmark/v040/results/security-audit.json`；明文配置检查按 Manifest `android:networkSecurityConfig` 实际引用 XML（防路径穿越）判定，`sbomInventoryPresentWithHash` 实算 `inventorySha256`、核对当前锁哈希匹配，并要求清单记录的生成时 Gradle 与 npm 锁哈希与 `cve-scan.json` 逐项相等（名称相同哈希不同必失败）；A08/SD-10/A06 共用的 `lock_hashes_match_now` 先按 `discover_lockfiles` 比对当前磁盘 Gradle 与 npm 锁文件**集合**与报告集合/map 键完全相等（防新增锁文件绕过），再校验 `lockFileSha256`/`npmLockFileSha256` 逐项哈希；`check_sbom_inventory` 亦支持 `runtime_gavs_sha256` 第 4 参数绑定清单生成时 runtime GAV 哈希；A06 `runtimeClasspathsCleanProvenByResolvedSet` 还要求 `check_runtime_gavs_source_hash`（按 `runtimeGavsSource` 相对 repo 路径或绝对路径读取当前文件重算 SHA-256 与报告 `runtimeGavsSha256` 一致）；须在 `cve_scan.py` 成功刷新结果后运行；本版实测 `passCount=17, naCount=5, failCount=0`（`noFailCompliant=true`） |

> **历史验证运行编号补充（第 9 轮语义改进）**：benchmark `391-v040-run-benchmark-v2`（exit 0，A7 `mad255=0.0010421777777777778` 精确记录）、clean_build `392-v040`（`localOk=true`，112 inputs）、`verify_release.py` `393-v040`（8/9 PASS，`ran=48`，唯一 `protected_117` `changed=0, missing=52`）、安装树门禁 `394-v040-verify-node-modules-install`（exit 0）；benchmark helper 单测现为 **27/27**。活跃 profile `verifier/releases/v0.4.0-rc.1.json` 已绑定 `392`/`393`（本地构建脚本 SHA `3ce503d6630e8847…`、APK SHA `c754d28c52e28b76…`）；已发布 `rc.3`（Release `503713579`）与 `rc.1`/`rc.2` 资产均未动。

> **历史验证运行编号补充（④⑤ 真机反馈修复批次）**：benchmark `395-v040-run-benchmark-v2`（exit 0，A7 `mad255=0.0` 精确记录）、clean_build `396-v040`（`localOk=true`，**113** 个输入——新增测试文件计入扫描目录）、`verify_release.py` `397-v040`（8/9 PASS，`ran=48`，唯一 `protected_117` `changed=0, missing=52`）、安装树门禁 `398-v040-verify-node-modules-install`（exit 0）；benchmark helper 单测现为 **28/28**。活跃 profile 绑定 `396`/`397`（脚本 SHA `e6369e822e09e6cc…`、本地 APK SHA `5a555b7c2b1bf511…`）；已发布 `rc.1`/`rc.2`/`rc.3` 资产与分发仓均未动。复现重跑请用 **≥399** 编号。

### 复现命令（v0.4.0-rc.18 当前候选；完整重跑使用 ≥426 新编号）

```bash
# 0. 环境（JDK 17、SDK 35 含 build-tools 34.0.0 与 35.0.0、Node >=22.12（实测 24）、Gradle 8.14.9、内嵌字体已生成并过哈希门禁）
#    verify_release.py 进程内运行 font_audit（依赖 PyMuPDF/fitz 与 fontTools），请用装有这些包的 /tmp/v040-venv/bin/python 执行第 2 步
export JAVA_HOME=/tmp/toolchain/jdk17
export ANDROID_HOME=/tmp/toolchain/sdk ANDROID_SDK_ROOT=/tmp/toolchain/sdk
export GRADLE_USER_HOME=/tmp/toolchain/gradle-home
export PATH="$JAVA_HOME/bin:/root/.local/share/mise/installs/gradle/8.14/gradle-8.14.9/bin:$PATH"

# 0b. npm 依赖前置（userscript/node_modules/.package-lock.json 属于 inputManifest 的 112 个输入之一；未安装时 test_tool.py 自测本身仍可通过，但 clean_build / 显式安装树门禁需先安装）
(cd /workspace/userscript && npm ci)
#     显式真实安装树一致性门禁（#163，独立 runner，硬失败：缺 node_modules / 隐藏锁或版本不一致均 exit 1）
(cd /workspace && python3 verifier/tool/verify_node_modules_install.py --repo /workspace)

# 1. 干净隔离构建（--ws 必须为仓库外的新建空目录/不存在目录；--run-id-prefix 必须未被占用，本仓库已用至 425（422 benchmark / 423 clean_build / 424 verify_release / 425 安装树门禁有效），重跑请换 >=426 新编号）
python3 verifier/tool/clean_build.py \
  --repo /workspace --ws /tmp/pdfb-v040-clean-ws-new403 \
  --out /workspace/verifier/runs/403-v040-clean-build-result.json \
  --jdk "$JAVA_HOME" --sdk /tmp/toolchain/sdk \
  --runs-dir /workspace/verifier/runs --run-id-prefix 403-v040

# 2. 正式验收（用 venv python 以便进程内 import font_audit/fitz；若新建了 clean build 需先按新构建更新 profile 的 APK/脚本哈希与 paths）
/tmp/v040-venv/bin/python verifier/tool/verify_release.py \
  --profile verifier/releases/v0.4.0-rc.1.json \
  --out /tmp/v040-verify-release-rerun-new.json

# 3. 一键重建基准（A1–A7 + probe-color + 4 项负面集 + 双光栅器/双提取器 PDF 审计，桌面 Chrome 160 CDP；用子 shell 避免 cd 改变后续工作目录）
(cd /workspace/benchmark/v040 && /tmp/v040-venv/bin/python run_benchmark_v2.py)
(cd /workspace/benchmark/v040 && /tmp/v040-venv/bin/python -m unittest test_bench_helpers.py -v)

# 4. 安全与供应链门禁（从仓库根目录执行；先导出 runtime GAV → cve_scan → security_audit）
#    第一步：导出运行时 GAV 清单（#125 可执行步骤，默认离线 --offline；需要联网解析时加 --online）
#    export_runtime_gavs.py 通过临时 Gradle init script 注册 exportRuntimeGavs 任务，遍历 :app/:core/:bridge/:benchmark:runner/:benchmark:inspector
#    的 debugRuntimeClasspath 与 releaseRuntimeClasspath 的 resolutionResult.allComponents，去重排序输出 JSON 字符串数组 "group:name:version"，
#    原子写入仓库内 benchmark/v040/results/runtime-gavs.json（与下方 --runtime-gavs 同一文件）。不修改 build.gradle.kts、不新增仓库。
#    完整性闸门（#150/#153）：脚本遍历 resolutionResult.allDependencies，任一 UnresolvedDependencyResult 即抛 GradleException 非零退出，Python 不写/不覆盖 out 文件；
#    因此重导出成功后必须紧接着重跑下方 cve_scan.py（刷新 runtimeGavsSha256、清单与 OSV 结论）与 security_audit.py，不允许拿旧 cve-scan.json 的 cleanRuntime 结论配新脚本。
#    旧第 5 轮 run 378 为历史留痕（verifier/runs/378-* 原样保留、不修改），其历史上下文不作为第七轮 cleanRuntime 依据；本轮 cleanRuntime 以新 GAV 重扫的 cve-scan.json 为准。
#    必须重生成条件：任何 build.gradle.kts / settings.gradle.kts / gradle.lockfile 依赖变化后，必须先重跑本导出脚本，再重跑 cve_scan.py 与 security_audit.py
#    （dependency-inventory.json 与 cve-scan.json 绑定 runtimeGavsSha256；不重生成清单会导致 STR A08 哈希校验失败，旧清单还会把新增运行时依赖错归 build-or-test）。
(cd /workspace && python3 verifier/tool/export_runtime_gavs.py --repo /workspace --out benchmark/v040/results/runtime-gavs.json)
#    说明：cve_scan.py 的相对 --runtime-gavs 一律按 --repo 解析（与 security_audit.py 一致，不看进程 cwd），报告 runtimeGavsSource 记为仓库相对路径（仓库外则记规范化绝对路径）；security_audit.py 按该路径与 runtimeGavsSha256 校验当前文件哈希
(cd /workspace && python3 verifier/tool/cve_scan.py --repo /workspace --out benchmark/v040/results/cve-scan.json \
  --inventory-out benchmark/v040/results/dependency-inventory.json \
  --runtime-gavs benchmark/v040/results/runtime-gavs.json --proxy http://127.0.0.1:18080 --fail-on-executable-vuln)
(cd /workspace && python3 verifier/tool/security_audit.py)
(cd /workspace/verifier/tool && python3 -m unittest discover -s . -p "test_*.py" -v)   # 48 个测试（test_tool.py 21 + test_cve_security.py 27；仅临时目录，无 node_modules 也可跑）
(cd /workspace/verifier/tool && python3 -m unittest test_tool.py -v)                    # 只跑 21 个 test_tool.py 自测（仅操作临时目录，不含嵌套环境外的仓库 node_modules 读取）
```

> 以下工具表、旧复现命令与 `v0.3.x` 各段均为历史记录（其中“当前版本”指 v0.3.x 历史批次），原文保留，不适用于当前 v0.4.0-rc.1 产物。**`v1`–`v6` 子目录与根 `verify_artifact.py` 作为历史版本的冻结快照原路径、原字节保留**，只用于复核对应历史批次，不要照抄旧脚本里的 Usage 路径运行。

### 历史验收工具说明与复现示例（v0.3.x 基线保留原文）

| 模块 | 职责与设计要点 |
|---|---|
| `logged_run.py` | 运行留痕器：默认 `O_EXCL` 语义拒绝覆盖已有 `.log`/`.exit`；启动前先把 `.exit` 原子写成 `RUNNING`；`Popen` 启动失败也原子写入 `127`；超时会杀整个进程组并返回 `124`；日志保留 `UTC start:`/`COMMAND:`/`UTC end:`/`EXIT_CODE=` 协议。run_id 严格校验禁止 `/` 与 `..` 路径穿越 |
| `process_utils.py` | 子进程硬超时执行器：独立会话、超时 `SIGKILL` 整个进程组并按 `/proc` PPID 链清理逃逸孙进程、最终 `wait` 回收，不依赖固定 PID 复用 |
| `fs_utils.py` | 树哈希/类型感知比较（区分同名文件与目录）、`assert_not_symlink_root`（在 `resolve()` 前检查符号链接）、带进程级截止时间的 `io_with_deadline`、基于 `renameat2(RENAME_EXCHANGE)`（不支持时带唯一 UUID 备份与校验回滚）的原子目录替换、基于 `fcntl.flock` 的构建互斥锁（替代 `ps | grep` 猜测） |
| `fingerprint.py` | 全量构建输入清单：覆盖 `app/src`、`core/src`、`bridge/src`、`benchmark/android`、`userscript/src`（含 `meta.js` 与内嵌 raw 资源）、各模块与 `benchmark/runner` Gradle 文件、`settings.gradle.kts`、`gradle.properties`、5 个 `gradle.lockfile` 以及 `userscript/package-lock.json` 与 `userscript/node_modules/.package-lock.json`（#131）等；显式排除机器本地的 `local.properties`；扫描根或子项出现 symlink 直接拒绝。另提供 `check_node_modules_lock_consistency(repo)` 做**锁文件与实际包版本一致性检查**：校验 npm ci 隐藏锁与 `package-lock.json` 中非 link、非可选包的 version/integrity 一致，并检查实际 `node_modules/<pkg>/package.json` 存在且 `version` 与锁一致（#151；注意其范围是元数据与包版本一致性核验，不是逐文件内容哈希完整性证明——逐文件完整性仍依赖按锁重跑 `npm ci`；`clean_build.py` 完整复制 `node_modules` 到隔离工作区且不跑 `npm ci` 改写，两份锁文件哈希与包版本检查共同把构建与 repo 安装树状态绑定） |
| `export_runtime_gavs.py` | 运行时 GAV 清单导出器（#125）：用临时 init script 的 `exportRuntimeGavs` 任务读取 5 个模块 `debugRuntimeClasspath`/`releaseRuntimeClasspath` 的 `resolutionResult.allComponents.moduleVersion`，排序去重写 `runtime-gavs.json`（默认 `--offline`，`--online` 可联网）；依赖声明或锁文件变化后必须先运行本脚本再运行 `cve_scan.py`/`security_audit.py` |
| `clean_build.py` | 干净隔离构建编排：非 FUSE `/tmp` 全新工作区（不存在或为空目录）、`flock` 全局构建锁；分开执行 Gradle `clean` 与带 `--no-build-cache` 的构建/测试调用；在干净副本跑 `npm run typecheck` → `npm test` → `npm run build` 后才生成双向 `inputManifest`，并同步 `app/src/main/res/raw`；输出 `build-result.json`（记录 argv、退出码、XML 与 APK 哈希、步骤日志 SHA-256） |
| `verify_release.py` | 配置驱动的产物验收器：每个检查独立捕获异常并支持惰性计算详情（缺文件也输出完整 JSON `FAIL` 而不崩溃）；校验 `REPO == ws == inputManifest` **双向集合与哈希完全相等**；交付脚本、`dist`、`raw`、干净构建新产出、APK 内嵌 `res/raw` **六方字节一致**；JUnit XML 集合与哈希绑定构建清单、精确总数/跳过白名单与必需测试方法 0 跳过校验；Node TAP 失败与跳过计数；`apksigner` 返回码与钉死证书 SHA-256、`aapt2 badging`/`xmltree` 包名/版本/SDK/scheme/FileProvider；字体 `font_audit` 端到端检查；117 与 655 个历史基线文件哈希保全；验收工具自测门禁；无设备时 `deviceInstrumentation` 明确输出 `"NOT_RUN"`、总体结果为 `PASS_LOCAL_ONLY_DEVICE_NOT_RUN`（绝不冒充设备通过） |
| `font_audit.py` | 独立字体审计：fontTools `bestCmap` 映射一一对应（0 重复 glyph）+ MuPDF/FreeType 实际嵌入 PDF 后 `get_text()` 码点逐一回环一致（已在旧 OTF 上红灯验证能抓出 `•`→`・` U+30FB 错映射） |
| `verify_remote_sync.py` | 未来远端同步回读校验器（离线函数，本工具自身不访问 GitHub）：要求主仓所有文件在**同一目标 commit** 回读、117 等不变量精确匹配、公网脚本固定 commit 与 README 引用一致、`dependabot` 等受保护引用不变、远端无根 APK/`local.properties` 等禁传文件。已含正反例单元自测 |

### 历史复现命令（v0.3.4 示例原文）

```bash
# 1. 全局串行构建工具（沙箱内多进程共用时，所有 Gradle 经包装器 flock 排队并限制内存）
python3 verifier/tool/clean_build.py   --ws /tmp/pdfb-v034-clean-ws   --out /tmp/pdfb-v034-build-result.json   --runs-dir verifier/runs   --run-id-prefix <全新的三位数字前缀>   # 绝不复用已有编号；本版有效记录编号见下节

# 2. 发布产物严格验收（--require-device 在连接真机/模拟器时强制 L3 instrumentation 必须执行并通过）
#    注意：当前 v0.3.15 profile 为 record-only（profileKind="record-only"），verify_release.py 会明确拒绝执行；
#    以下可运行示例沿用历史 v0.3.4 路径，新版本发布时需先构建 APK 并生成包含 paths/tools/... 的可运行 profile。
python3 verifier/tool/verify_release.py   --profile verifier/releases/v0.3.4.json   --build-result /tmp/pdfb-v034-build-result.json   --out verifier/runs/<全新编号>-v034-release-verification.json

# 3. 验收工具自身单元测试（18 项，覆盖陈旧 .exit、启动失败 127、超时杀孙进程、symlink、额外源码、skip 等）
cd verifier/tool && python3 -m unittest test_tool.py -v
```

### v0.3.4 历史有效证据与测试统计（非 v0.3.15 验收证据）

- **统一验收器结论**：`PASS_LOCAL_ONLY_DEVICE_NOT_RUN`（`allChecksPassed=true`，`deviceInstrumentation="NOT_RUN"`），完整机器可读报告见 `verifier/runs/341-v034-release-verification-result.json`（同名/日志凭证见 `verifier/runs/` 相邻编号记录）。含义：本地 JVM 单测、脚本单测与类型检查、干净构建脚本重建、六方字节一致、APK 签名/包信息/ZIP CRC、字体端到端审计、历史证据保全与验收工具自测全部通过；**L3 设备 instrumentation 因本环境无设备未执行，不冒充通过**。
- **测试统计（来自干净构建工作区原始 XML 与 TAP 日志，SHA-256 绑定构建清单）**：
  - Core JVM：11 个 suite／87 项（失败 0、错误 0、跳过 1）（唯一跳过项为 ADR-001 明确白名单 `RobolectricPdfSpikeTest.pdfDocumentBytesRoundTripThroughIndependentPdfBox`，在验收器中按精确 `Class#method` 白名单放行，任何额外 skip 都会判失败）。
  - Bridge JVM：3 个 suite／25 项（失败 0、错误 0、跳过 0）（含真实本地 socket 的 400/411/413、keep-alive 复用与早拒关闭、start-stop-start 重启、过载恢复测试）。
  - App JVM：1 个 suite／4 项（失败 0、错误 0、跳过 0）（纯 JVM 深链配对策略、ASCII 令牌校验与分享块/页预算测试；App 不再是 `NO-SOURCE`）。
  - 跨语言契约门禁 `ContractParityTest` 包含在 Core JVM 内：真实 Chromium 采集并导出的 7 份契约 JSON 全部通过 `ContractParser.parse` 且链接/fragment 数一致，未跳过。`requiredTestCases` 共 62 个指定必需行为用例经校验 0 缺失、0 跳过。
  - 用户脚本：typecheck（`tsc --noEmit`）0 错误；Node/TAP `130/130` 通过（fail 0、skipped 0）。测试 bundle 输出到 `userscript/test/.build/`，`dist/` 只含正式脚本。
- **干净构建与脚本六方一致性**：在 `/tmp` 非 FUSE 全新目录执行单独 Gradle `clean` 后，以 `--no-build-cache --no-daemon` 执行 7 个精确任务（精确任务名匹配，非前缀匹配），`BUILD SUCCESSFUL in 1m 56s`，190 个 actionable tasks（190 executed、0 up-to-date）。日志 `335-v034-gradle-build-and-unit-tests.log`（SHA-256 `ac431b453ad8fb8a9b081083611e87b97c32772e4ea53b8ed444d71c87351e27`）与 `build-result.json` 记录的输入 manifest 双向核对 `repo == ws == inputManifest`。正式构建在干净工作区执行了 `npm run build` 后，`dist` 脚本、`app/src/main/res/raw`、仓库两处副本、交付脚本及 APK 内嵌 `res/raw/blitzkrieg_extractor_user.js` 六方字节一致：180,092 字节，SHA-256 `174b6d17b1575dd05b70d334415980dc1a5ecd658074c45b2945b2ff38e794f4`。
- **交付产物**：APK `22,564,321` 字节，SHA-256 `21643c293b00862df9818daddf392d159c73d580735d0435f535bb0156e2a8f9`，debug 证书 SHA-256 `e1758d37cef7a95d888580b0f522524c2481bb764e1dbd5d4093d3344a91f436`；脚本 SHA-256 `174b6d17b1575dd05b70d334415980dc1a5ecd658074c45b2945b2ff38e794f4`，Git blob `216e0f92ab203f9a22eafe25fc723460234bfaa1`。
- **失败尝试留痕**：`334-v034-userscript-*`（typecheck `.exit=1`）是首次干净构建尝试的真实失败记录——FUSE 不保存 `.bin` 符号链接导致 `node_modules/.bin/tsc` 复制为含相对路径 `require('../lib/tsc.js')` 的普通文件，在新目录找不到 `lib/tsc.js`；在 `clean_build.py` 中改为按各包 `package.json` 的 `bin` 字段重建真实 symlink 后，以全新编号前缀 `335-v034` 重跑成功。`334` 日志与 `.exit` 原样保留，未覆盖或删除。所有 v0.3.4 前已有历史证据（`evidence-baseline.json` 中 655 个文件）经哈希逐一核验 0 修改、0 缺失。

### 设备、真实宿主与性能边界（v0.3.4）

- 本沙箱容器无可用 Android 真机/模拟器（`/dev/kvm` 不存在，`adb devices` 无在线设备），L3 Android `PdfDocument` instrumentation 在本环境中 **`NOT_RUN`**。Core、App（含深链确认与手动停止旋转回归）、桥及独立 `:benchmark:runner` 测试 APK 均已编译打包成功并通过 CRC 检查。
- 生产代码已修复旧仪器测试中陈旧的小写 `"complete"`、`min` 缩放坐标与图标外采样点断言，但修复后的断言**仍需在连接设备后通过 `:core:connectedDebugAndroidTest`、`:app:connectedDebugAndroidTest` 或 `--require-device` 实跑裁决**，不能以编译通过代证。
- 真实 Android Tampermonkey／X 浏览器宿主、真实 PDF 阅读器内 URI 点击与 GoTo 跳转、真机端到端生成、Android Edge 与系统打印同条件性能对比均为 **`NOT_RUN`**。
- 桌面 Chromium 采集与站点行为验证是独立证据层：历史 run 330 已采集桌面 Chromium 访问 `m.bilibili.com` 的真实链接并经 JVM `PdfLinkPostProcessor` 写入 PDF 由 PyMuPDF 审计；本环境线上搜狐重定向至 `/limit/` 仍无法完成整页验收。桌面 Chromium／mock 桥／PyMuPDF 均不等价于手机端真实阅读器点击。

---

## 历史档案：v0.3.0 及更早版本（冻结快照，原样保留）

以下内容完整保留自历史版本索引。其中的版本号、测试统计（如 Core 54 项、Bridge 16 项、脚本 85 项、App `NO-SOURCE`、证书 `99d340…`）、证书覆盖安装说明与文件指针均**仅描述对应历史版本**，不代表当前 v0.3.4 状态。

> 当时 v0.3.0／versionCode 9 的本地结论为 `PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY`（口径同下述非设备证明约束）。

### 当时 v0.3.0 的有效证据（历史归档，非当前版本证明）

- `214-v030-reference-package-xml-completion-full-verify-rerun.log`：官方 `platform-35_r02.zip`（64,273,788 字节，SHA-256 `0988cacad01b38a18a47bac14a0695f246bc76c1b06c0eeb8eb0dc825ab0c8e0`）CRC 通过；归档 11,162 文件与参考树全部哈希匹配；完整 `package.xml` 补齐后参考树为 14,000 项。`OFFICIAL_REFERENCE_COMPLETE=PASS`。
- `221-v030-platform35-resumable-repair.log`／`.exit`／`.diff`：持久 Platform 35 暂存同步与全量比较通过、带备份替换成功、退出码 0。当前成功标记为 `STAGING_COMPARISON=PASS`、`REPLACEMENT=PASS`、`POST_REPLACEMENT_REQUIRED_FILES=PASS`、`REPAIR_COMPLETE=PASS`。
- `187-v030-environment-preflight.log`／`.exit`：Temurin JDK `17.0.21.1` 的 java、javac、jlink、jmod 正常；Platform 35 两端均 14,000 项，结构差异 0，11,163 个文件哈希全执行且内容差异 0，固定哈希检查通过，`RESULT=PASS`，退出码 0。
- `219-v030-userscript-current-source-rebuild.log`／`.exit`：当前源码 `npm ci`、类型检查、85／85 测试、正式构建通过；构建前后源码指纹一致且非空；交付哈希与大小固定匹配。最终脚本 111,373 字节，SHA-256 `5f97420adb895831e53b0a135cc4f8001be9a1330343f37a517988bc133ac21b`。
- `structured-browser.json`：本地 Headless Chromium 的 Contract v3 结构化证据；独立 rect／text／image、普通图片、SVG 图标和局部 fallback，跨页图片同一 ref 和源几何，隐藏文本排除、DOM 顺序，无默认整页截图。
- `v030-workflow.json`：默认结构化 v3、正文、显式 v1 整页快照与失败警告降级；四种模式共享打印选项，包含 URI／GoTo 链接和内部目标检查。桥为 mock HTTP，不是 Android 设备或真实 Tampermonkey 证明。
- `169-v030-final-clean-build.log`／`.exit`：最终干净构建成功，`BUILD SUCCESSFUL in 10m 16s`，157 个 actionable tasks（154 执行、3 个全新空构建目录上的 clean 任务 UP-TO-DATE）。命令含 `--no-build-cache --no-daemon` 和进程内 Kotlin 编译。源码与脚本指纹前后不变。
- `170-v030-final-artifact-verification.log`／`.exit`：严格验收通过，退出码 0。APK 22,508,533 字节，SHA-256 `38dc4354c16e4c82a4b77ac2ae2795c78e8db8ec340c71d21b3a818d7f9ded7c`；v2 签名、zipalign、包信息、ZIP CRC、OTF／OFL、四份脚本一致和静态安全边界通过。
- `241-v030-release-evidence-summary.json` 及同名 `.log`／`.exit`：从最终交付文件和日志独立重算的发布汇总与断言。

### 当前测试与编译统计

- Core JVM：8 个 suite、54 项，失败 0、错误 0、跳过 1。跳过项是既有 `RobolectricPdfSpikeTest`，不算通过。验收器要求的 13 个核心几何、页范围与链接测试均出现在 XML 中。
- Bridge JVM：2 个 suite、16 项，失败 0、错误 0、跳过 0。
- App 本地 JVM：`NO-SOURCE`，suites／tests 为 0，不计作通过项。
- 用户脚本：85／85 通过。
- 测试 XML 验收不仅读取项目根目录拷贝，还与 `/tmp/blitzkrieg-v030-workspace` 中的本次隔离构建原 XML 做逐字节比较，防止 FUSE 目录列表瞬态导致旧文件被误用。
- `app-debug.apk`、`core-debug-androidTest.apk` 和 `app-debug-androidTest.apk` 均已构建；debug APK 的 v2 签名、zipalign 和包信息验证通过。

### 失败与中断记录索引

以下均不是成功证据，文件名或日志明确保留原始状态：

- Platform 35 早期：`184`（参考 14,000 对持久 6,109 项，缺失 7,893 项，因结构差异跳过哈希）、`185`（cp EAGAIN／超时与异常 0 记录）、`186`（人为停止 143）、`190`／`193`／`195`（终止记录）、`196`（人工停止，无正式 `.exit`）、`204`（沙盒重启前复制至 5,500 文件，未替换正式目标）。
- 参考源恢复：`207`（`SDKMANAGER_EXIT=124`，不作为安装成功）；`209`（把 `package.xml` 和 ZIP 目录项的模型算错）、`210`（脚本误读已关闭 ZIP）、`211`（发现参考 `package.xml` 截断）、`213`（脚本多余 `file/..` 断言失败）均保留。最终参考完整性以 214 为准。
- 停止与包装器治理：`201`（SIGTERM 未使旧循环退出）、`202`（强制停止 0）、`217`（包装器把空指纹当相等并误写 0，218 明确拒绝采用）、`237`（主动终止卡在 FUSE `android.jar` 的旧构建并归档部分日志）。通用执行器 225／226／227 自测了正常退出和超时 124。
- 构建失败归档：`169-v030-final-clean-build-failed-aapt2-attempt1.log`（AAPT2 link 超时）、`169-v030-final-clean-build-failed-self-check-attempt2.log`（互斥检查误匹配父命令）、`169-v030-final-clean-build-failed-platform-tools-attempt3.log`（platform-tools 自动下载解压损坏）、`169-v030-final-clean-build-aborted-fuse-android-jar-attempt4.log`（AAPT2 读取 FUSE `android.jar` 卡死后主动终止）。235／236 证明持久 platform-tools 37.0.3 安装及 `adb version` 成功。
- 最终验收失败归档：`170-v030-final-artifact-verification-failed-marker-attempt1.log`（验收器 `sdk.dir=` 常数漏写）与 `170-v030-final-artifact-verification-failed-xml-listing-attempt2.log`（瞬态 0 XML 列表）。标准 `170` 当前文件只属于最后一次成功。

### 设备、真实宿主与性能边界

- v0.3.0 的设备 instrumentation 只完成源码和测试 APK 编译：`structuredLayoutWritesSelectableTextAndIndependentImages()`、几何／页范围／链接、清理和 UI 测试均未执行。`V030_STRUCTURED_AND_CLEANUP_DEVICE_EXECUTION=NOT_RUN`。
- x86_64 模拟器因无硬件加速失败见 122，ARM64 跨架构拒绝见 123；这些失败不算设备执行。
- 真机、真实 Tampermonkey／X 浏览器、真实搜狐／哔哩哔哩、真实 PDF 阅读器选择／URI／GoTo 均为 `NOT_RUN`。搜狐本环境为 `NOT_RUN_LIMIT_PAGE`。
- Android Edge 与系统打印同条件性能对比、设备性能对比均为 `NOT_RUN`。不能把合成 PrintManager、桌面 Puppeteer、Chromium、JVM 或 mock 桥结果写成真实 Edge 或“性能领先”。
- 已知低优先级未处理：URI embedded credentials、description 控制字符。
- v0.1.5 的 103／104 历史像素与提取证据哈希复核通过，但 `HISTORICAL_FONT_EVIDENCE` 明确不是 v0.3.0 设备回归；真实阅读器选择仍是 `NOT_RUN`。

## 历史 v0.2.0 证据

v0.2.0 的当前文档已归档到发布检查重写前的历史版本；旧证据为：

- `129-v020-userscript-clean-build.log`：v0.2.0 类型检查、38／38 测试和构建。
- `130-v020-final-clean-build.log`：v0.2.0 干净构建，157 个任务。
- `131-v020-final-artifact-verification.log`：v0.2.0 APK 验收。`130-*` 中另有 v0.2.0 的慢 I/O、工具缺失、依赖缺失、测试中止、`Block.Layout` 编译遗漏和命令证据不足记录，不计为通过。
- v0.2.0 的设备测试同样未执行；不能作为 v0.3.0 当前版本通过依据。

## 历史 v0.1.6 证据

- `116`：确定性本地 Chromium 封面回归；不是实站验证。
- `117`：旧版视觉文本行框、隐藏文本排除、跨切片唯一和截断警告。本地完整原文件为 158,687 字节，SHA-256 `0c8c0239b388bafe9f17bb7766dc7a1a7308ee935fe16c86671835a73898923e`，Git blob `9176905431945f86e9d444d4e7d5d293671e90ec`，无末尾换行。
- `118`：旧版默认视觉、主动正文和视觉失败警告降级；桥为 mock HTTP。
- `119`：v0.1.6 类型检查、33／33 单元测试和正式构建。
- `124`／`125`：旧版 JVM 测试和干净构建成功。
- `126`／`127`：保留旧验收器字体哈希口径失败及文件系统瞬态 `BlockingIOError`，不算验收通过。
- `128`：旧版最终 APK 和本地证据验收通过；当时设备测试为 NOT RUN。

## 历史 v0.1.5 证据

- `076`／`077`：旧版本地视觉与工作流。
- `089`：保留“文”被提取成“⽂”的失败证据，未用 Unicode 归一化掩盖。
- `090`–`097`：字体根因探针，不冒充正式 AssetManager 实现。
- `098`–`102`：正式打包字体的编译、JVM 和脚本回归；保留失败记录。
- `103-v0.1.5-bundled-font-instrumentation.log`：旧版 Android 10／API 29 两项 instrumentation 通过。
- `104-v0.1.5-bundled-font-independent-verification.json`：旧版独立提取、PDF 哈希和像素对拍；真实阅读器选择为 `NOT RUN`。
- `105`–`115`：旧版构建、验收与失败记录；最终旧版结果以 114／115 为准。

## 大型文本证据的无损保留

- `084-v0.1.5-emulator-restart.log` 原始大小为 6,251,422 字节，原始 SHA-256 为 `45b5ecb798528dab39aad0c074003a4063b7b676ddbae9c27e7599131a44d7ec`。
- 远端保留 `084-v0.1.5-emulator-restart.log.gz.b64` 及同名 `.json` 清单：原始日志经确定性 `gzip.compress(data, compresslevel=9, mtime=0)` 压缩，再以 100 列 Base64 文本保存。
- 还原时移除 Base64 文本空白并解码，再执行 gzip 解压；必须同时断言原始大小和 SHA-256。清单还记录 gzip 大小、SHA-256 与编码文件 SHA-256。
- `.gitignore` 只忽略原始大日志路径，编码文本与清单均纳入版本控制。

## 执行口径

- 验收证据只接受当前指定 run 的真实 `.exit` 与日志共同支持的结果；被后续实例污染的共享退出文件、仅有部分日志或被标记为 rejected 的记录一律不用。
- `PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY` 不是设备通过证明。编译、Robolectric 操作历史、桌面 PDFBox、桌面 Chromium、mock 桥和单元测试均不能替代真机、Edge、Tampermonkey 或真实阅读器。
- `pdftotext` 只证明特定文本对象可提取。PNG／JPG／PDF 设备证据默认不提交远端；保留 JSON／日志中的大小与 SHA-256 供本地复核。旧版本记录继续保留，不构成当前代码回归证明。

> **冻结历史脚本注意**：以下 v3–v6 目录与根 `verify_artifact.py` 为各版本当时的验收快照，保留原路径与内容以便审计对应批次；它们在后续审查中被发现存在部分静态断言误判/漏检或单向比对局限，当前版本统一由 `verifier/tool/` 修正。不要把下列历史通过记录当作 v0.3.4 的验收证据。

- v3（2026-12-25）：针对 GitHub 仓库页问题 PDF 的根因修复验收标准与脚本，见 `verifier/v3/acceptance.md`；只覆盖本轮 UTF-8 解码、隐藏文本过滤、SVG 图标、统一分页缩放、文字绘制与发布同步门禁，不改动 v1/v2 历史目录。
- v4（2026-12-25T15:47:00Z）：完整继承 v3 产品门槛 G1–G5 与远端 G6，仅修正 `verifier/v4/verify_v031.py` 两处静态断言（排除注释中的 `parseBody()`、改为核验 `local.properties` 不在远端同步映射而非禁止本地构建存在该文件）；v3 脚本失败留痕于 317，318 为并行批次在编辑落盘前启动旧脚本的失败留痕，顺序执行的 v4 有效验收记录为 319。真机／真实阅读器／真实宿主／Edge 对照与 G6 远端同步不在本地通过声明内。
- v5（2026-12-26）：B站首页 `COS indirection changed` 根因修复验收，见 `verifier/v5/acceptance.md` 与 `verifier/v5/verify_v032.py`；只覆盖 COS 解引用语义等价、防篡改保留、真实 PDF 语料压力与 v0.3.2 干净构建交付，不改动 v1–v4 目录。
- v6（2026-12-26）：超链接完整复刻修复验收，见 `verifier/v6/acceptance.md` 与 `verifier/v6/verify_v033.py`；覆盖 font-size:0 误杀修复、overflow 热区裁剪、碎片/重叠清理、线上 B站链接（桌面 Chromium 采集 + JVM 原生 PDFBox 后处理 + PyMuPDF 审计，非真机点击）全链路、v0.3.3/脚本 0.3.2 干净构建，不改动 v1–v5 目录。
