# PDF Blitzkrieg

**把网页的文本、图片、图标与装饰按浏览器原始顺序直接变成原生 PDF：默认保留独立元素，绕过系统打印 Spooler，以并行准备、单线程写入和有界内存完成本机生成。**

## v0.3.5 范围与当前改进

当前版本：**App `0.3.5`（versionCode 14）**、**油猴脚本 `0.3.5`**、Contract v1／v2／v3。本版完整继承 v0.3.4 的 162 项改进与全部安全/架构边界，针对 v0.3.4 在真实 B站首页导出 PDF 中暴露出的排版与文本采集问题做定点修复。四项核心修复全部在脚本侧完成，原生绘制线程、`PageGeometry`、`scale = contentWidth / sourceWidth`、`textScaleX = 1` 与 PDFBox 链接全量重写＋写后等价校验零改动：

- **卡片级防拆与跨页碎条消除**：切片规划新增卡片保护区间采集（`collectCardKeepSpans`：包裹实质缩略图＋文本的 `<a>` 卡片及同形态 `article`/`li` 卡片，排除小图标导航链与多行列表容器）。封面底部播放量等叠字行底线不再能把切点拖进封面末尾几像素处；同一行卡片合并为一个不可拆区间，放不下时整组推到下一页。跨页非卡片图片在相邻切片的可见交集若不足 `max(2, min(16, 8%×图高))` 源像素，则不在该切片绘制细小残条，避免页首出现几像素宽的封面底边黑条。
- **横向文字整字截齐，不再劈开半个字**：`textNodeLines` 在祖先 `overflow` 横向裁剪框窄于文本行实际范围时，逐字符依据真实 `Range` 字框过滤，只输出完整可见字符及其真实起点位置（左裁掉的部分字符不整体右移重画），彻底消除「电视」被画成半字残字（文本层却有两个字）的现象。附带效果：CSS `text-overflow: ellipsis` 单行省略标签现在输出“可见前缀＋`…`”而非超出框宽的全文硬裁，例如 `chore: sync…`。
- **CSS `line-clamp` 截断补真实省略号 `…`**：对 `-webkit-line-clamp`／祖先高度 `overflow` 隐藏的后续行（中心点超出裁剪框）不再绘制残行，并在最后一个可见行末尾按真实字符宽度计算补入 U+2026 `…`（打包字体 `…` 前进宽恰为 `1em`），且整行宽度不超过祖先可视框右沿；视觉与文本层同时带省略号，不会再把半截句误当完整标题。CSS 自身行数截断不再触发“可见元素过多／超上限截断”误报警告。
- **悬浮底部引导按钮防遮挡与链接同步清理**：`findOverlappingFixedOverlays` 识别位于视口下半部、高度 ≤ `min(96px, 16%视口高)`、非导航／非表单／非顶栏的小型 `position:fixed` 浮层，且经 `elementsFromPoint`（带几何回退）确认遮挡普通流内容时将其省略，同时把整棵子树加入内部 `omitElements` 从文本、图片、装饰与 `<a>` 链接采集中一并排除（不留幽灵点击热区），并给出中文警告“已省略遮挡正文的悬浮固定引导条（如 App 下载悬浮按钮）”。顶部 fixed 顶栏、底部 `nav`/导航栏与表单工具条一律保留。
- **未在本版改动的低优先项（诚实说明）**：① 上一轮检查中个别右双引号 `ToUnicode` 映射为 `<0000>` 导致该 1 个字符复制为 `'9'` 的现象（全文 725 项映射中仅 2 项为空、仅影响复制/搜索、视觉正常），因原生写后校验要求 PDFBox 重写前后页面资源与内容流严格等价，本版不通过篡改 CMap/资源流绕过校验，留待源头排查；② 图片 `/FlateDecode` 无损位图导致的 30 MB 级体积优化同样涉及 PDF 后处理资源等价校验边界，本版未做有损重编码。原生绘制、契约字段与 PDFBox 后处理代码均未改动，因此既有核心/桥/App 测试与 62 项必需回归门禁全部沿用并通过。

交付文件：`PDF-Blitzkrieg-v0.3.5-调试版.apk`（22,567,205 字节，SHA-256 `c64019139fea140fe2a342a77f8cf92869bb69ec1fbcf426581845417a3a3241`）与 `Blitzkrieg-Extractor-v0.3.5.user.js`（192,197 字节，SHA-256 `29bab1da1d2d0deb6c26cf3602ba815d173a2920f6c0520ee5c5dc3e5f683e97`，Git blob `fc8864472fc3615264b3d79731789b001495b0b3`）。签名证书与 v0.3.4 相同（`e1758d37…`），已装 v0.3.4 可直接覆盖安装。

### v0.3.4 基线技术改进（已全部继承到 v0.3.5）

v0.3.4 基线版本为 App `0.3.4`（versionCode 13）与油猴脚本 `0.3.4`。当时在全项目逐行代码审查基础上实施了全部 162 项去重改进措施（bug 修复、健壮性巩固、功能完善、性能突破、冗余与注释清理、代码简化），核心边界保持不削弱：

- `:core`：Contract v1／v2／v3、独立 `LayoutElement.Text`／`Image`／`Rect`、无语义外观的外部 URI／内部 GoTo 链接、统一 `PageGeometry`、A4／Letter、横竖方向、自定义边距与物理页范围。直接 Kotlin 入口 `PdfForge.generate` 与 JSON `ContractParser.parse` 共用严格契约校验（整数版本严格校验、`JSONException` 包装为契约错误、类型错误的 `links`/`destinations` 拒绝而非静默丢弃、单元格超限显式拒绝而非静默截字）。默认 `GenerationOptions` 缺打包字体时含 CJK 结构化文本显式失败不回退错误映射。
- 字体与文本提取：打包 `Blitzkrieg Text`（SIL OFL 1.1）cmap 已清理为非规范别名剔除后的一一映射（28,614 码点对应 28,614 个独立 glyph、0 反查错位），解决 `•` 被提取为 `・`（U+30FB）等 Unicode 反查错位；`core:preBuild` 直接从元数据 JSON 读取字节数与 SHA-256 校验产物。
- 链接与 PDF 完整性：链接 fragment 按 overlap 阈值合并并裁到绘制裁剪框，页范围过滤后无目标链接不强制要求 `linkContext` 或触发多余 PDFBox 重写；`internalDestinations` 统计实际被引用的目标。PDFBox 全量重写注入无外观、零 `/BS` 与 `/Border`、`isPrinted=true` 链接保留，写后校验补充 `/UserUnit`、`/Group` 与 `/F` 标志检查，兼容 `/Filter` 单名与单元素数组等价，并支持先流式比对原始压缩字节。链接 URI 拒绝内嵌凭据（`userinfo`），描述拒绝 C0/DEL 控制字符与 NUL。
- `:bridge`：仅 `127.0.0.1`（端口 47500–47510）HTTP 桥、`X-Blitzkrieg-Token` 常量时间比较、50 MiB 请求与 5 MiB 单图上限、单活动任务与 6 分钟看门狗。强制 `Content-Length`（缺失 411）、原始字节严格 UTF-8（非法 400）、类型/JSON/契约错误 400、图片超限 413、整数不支持版本 415，畸形输入不再落入 500；提前拒绝响应关闭 keep-alive 防 body 残留污染。修复启动失败/关闭竞态与停止后重启复用已关闭 `jobs` 的问题，增加有界并发保护。
- `:app`：前台服务先 `startForeground` 再在后台线程执行孤儿清理与桥启动、非阻塞 `onDestroy`、处理 `dataSync` `onTimeout` 与后台启动受限兜底；手动停止后旋转屏幕不自动重启；深链**不会在未确认时覆盖令牌**（详见下节）；直出 PDF 任务跨旋转存活、支持按钮取消与 6 分钟看门狗并与桥共享进程级单写互斥；`OutputStore` 活动身份保护、锁外清理 I/O 与异常路径必定注销。基准测试从 App 默认 `androidTest` 移出到独立 `:benchmark:runner` 测试模块。
- `userscript/`（脚本 `0.3.4`）：默认 Contract v3 元素保真布局、`article` 正文重排、显式 `visual` 整页快照＋文本层。修复资源 token 前缀串色、行框重叠非单调切行、负 x 离屏元素整单 400、`url.href` 裸 `%`／`|` 触发原生拒绝等 P0 问题；兼容 `GM_xmlhttpRequest` 与 Promise 式 `GM.xmlHttpRequest`、请求超时不误判为手动取消、按 `state` 判定 `CANCELLED`、取消后不自动下载；补全 `oklch` 色彩转换、`<use>` 样式/viewBox/currentColor/外链与循环引用预算、`<svg>` `aria-hidden` 图形保留、透明底白图标非空白判定、16MP 高分块编码与 `<16384px` 分块切图、字符中心单调二分切片规划；取消响应可中断图片下载与视觉阶段。元数据增加 `@noframes`、移除未使用的 `GM_notification` grant 与冗余 `@connect localhost`，保留 `@connect *` 以支持任意 CDN 图床。

默认“元素保真布局”不生成整页截图。浏览器通过 TreeWalker 和 `Range.getClientRects()` 采集可见文本行框，按字符中心纵坐标单调性切分跨行段落；Android 使用真实 `Canvas.drawText()`、`drawRoundRect()` 和独立图片绘制操作。外部 HTTP／HTTPS 链接和同文档内部目标以无 appearance、零 `/BS` 与 `/Border` 的 PDF 语义注解写入，App 不访问链接目标。结构化路径失败时只降级为正文重排并显示警告，不会自动退回整页快照。

复杂 BiDi、垂直文字、CSS 伪元素、iframe／object／embed、Web Font 度量差异、部分跨域资源或登录墙仍可能造成局部差异。`fixed`／`sticky` 元素按其视口几何映射到页面固定位置处理（v0.3.5 起，会遮挡正文的底部小型 fixed 引导浮层在给出警告的前提下省略，不再永久压住卡片数据）。桌面 Chromium／PyMuPDF 提取通过都不能替代真实 PDF 阅读器中的触摸／鼠标选择验证。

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

上游 TTC SHA-256：`b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`。生成 OTF：13,253,688 字节，SHA-256 `10e864310a8b552777c3e8fca84487899a4545a130af64a69520db937183d23a`。许可随字体打包为 `assets/blitzkrieg_text_OFL.txt`。

## 使用

1. 安装 APK（minSdk 26／Android 8.0+），打开 PDF Blitzkrieg。
2. 点击“生成测试 PDF”验证核心与 Downloads 输出；生成期间按钮变为“取消正在生成的 PDF”。直出任务在屏幕旋转时继续执行，超过 6 分钟未完成会按看门狗取消清理。
3. 在油猴管理器安装本次交付的 `Blitzkrieg-Extractor-v0.3.5.user.js`（仓库内正式构建产物与 App 内嵌副本文件名仍为 `Blitzkrieg-Extractor.user.js`／`res/raw/blitzkrieg_extractor_user.js`；也可使用 App 内“分享油猴脚本”导出），也可使用公开分发仓库 README 中经回读核验的固定提交链接。**注意：公开固定提交 `3536197e4adf41e7b3ca255d4e29a17d74e7a730` 目前仍是 v0.3.0 脚本**（见下文“远端同步状态”），不是本版脚本。
4. 保持 App 的本地桥已启动；点击网页“生成 PDF”时脚本尝试通过 `pdfblitzkrieg://connect` 深链拉起 App 并带令牌参数。深链配对规则为安全确认模型：
   - 深链未带 token、或 token 与 App 当前 token 相同：直接启动本地桥，不打扰用户（保留一键配对体验）。
   - 深链携带的是另一个格式合法的新 token：**弹模态对话框展示来源与新旧令牌尾号**，只有用户点击“替换并启动”后才写入新 token；点“保留原令牌启动”则保持旧 token 启动；点“取消”两者都不动。**未确认前绝不改变持久化 token**。
   - 深链携带非法格式 token：提示格式无效并忽略，绝不替换当前 token。两个深链 scheme（`pdfblitzkrieg://connect` 与旧 `blitzkrieg://generate`）均保留兼容。
5. 若浏览器拦截深链（CSP `frame-src` 或外部协议策略），脚本提供菜单与点击兜底指引；也可手动打开 App 复制令牌在脚本菜单“设置本地桥令牌”，或在 App 中点击“手动配对令牌”粘贴脚本侧令牌。App 内也有“重新生成令牌”按钮。
6. 默认菜单为“使用元素保真布局（默认）”；“打印选项（纸张／方向／边距／页范围）”可设置 A4／Letter、横竖方向、默认／无／自定义边距及最终物理页范围。也可显式选择“使用整页快照（兼容模式）”或“使用正文重排（文章模式）”。结构化失败时仅降级为正文重排并显示警告。
7. 生成期间再次点击网页按钮可取消：脚本按任务 `state == "CANCELLED"` 显示正常取消而非红色失败，取消已请求后即使后端随后 COMPLETE 也不会自动下载。
8. 需要回收空间时点击“清理临时文件”：后台线程执行，按活动输出身份保护正在写入文件，不清空 `filesDir`、偏好设置或已提交 PDF。

**签名与升级矩阵（重要）：**

v0.3.5 debug APK 的签名证书 SHA-256 为 **`e1758d37cef7a95d888580b0f522524c2481bb764e1dbd5d4093d3344a91f436`**，与 v0.3.4 相同（该密钥库是在 v0.3.4 构建时因沙箱容器重启丢失旧临时密钥库后生成的，因此从 v0.3.3 及更早版本升到 v0.3.4／v0.3.5 都需先卸载一次，但从 v0.3.4 升到 v0.3.5 可直接覆盖）。

| 设备上已装版本 | 原证书 SHA-256 | 能否 `adb install -r` 直接覆盖 v0.3.5 | 处理方式 |
|---|---|---|---|
| v0.3.4 | `e1758d37cef7a95d888580b0f522524c2481bb764e1dbd5d4093d3344a91f436` | **能**（同证书，`versionCode` 13→14，保留 App 内令牌与设置） | 直接 `adb install -r` |
| v0.3.1 / v0.3.2 / v0.3.3 | `21d8e1cccd1052832f4e50160197ec6f4efaef673ee0e6f2647fe5c1acbfacd5` | **否**（与 v0.3.4/v0.3.5 证书不同） | 先卸载再安装 |
| v0.3.0 | `99d340dbe5b8b3eb2f2b1a0be54ca173eea140241ab68ddefdac8b602f1ac48d` | **否** | 先卸载再安装 |
| v0.2.0 / v0.1.6 / v0.1.5 | `c0fcb58d…` / `aa1687c2…` / `a79bcbb3…` | **否** | 先卸载再安装 |

直接覆盖（从 v0.3.4）：
```bash
adb install -r PDF-Blitzkrieg-v0.3.5-调试版.apk
```
从 v0.3.3 或更早版本升级：
```bash
adb uninstall dev.pdfblitzkrieg
adb install PDF-Blitzkrieg-v0.3.5-调试版.apk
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
# JVM 单元测试（Core、Bridge、App 均有真实单测）与仪器测试 APK 编译
gradle :core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest
gradle :core:assembleDebugAndroidTest :app:assembleDebugAndroidTest :benchmark:runner:assembleDebug

# 有真机或模拟器时执行 L3 仪器测试（也可用验收器加 --require-device 强制阻断）
gradle :core:connectedDebugAndroidTest :app:connectedDebugAndroidTest
# 独立基准仪器测试（可选，按需指定 -e class）：
# dev.pdfblitzkrieg.benchmark.runner/androidx.test.runner.AndroidJUnitRunner（targetPackage=dev.pdfblitzkrieg）

# 脚本与 Chromium 验证
cd userscript && npm run typecheck && npm test && python3 test/e2e/run_fixture.py

# 统一干净构建与配置驱动验收（本版实际入口）
python3 verifier/tool/clean_build.py --ws /tmp/<全新空目录> --out /tmp/build-result.json \
  --runs-dir verifier/runs --run-id-prefix <全新三位数字前缀>
python3 verifier/tool/verify_release.py --profile verifier/releases/v0.3.5.json \
  --build-result /tmp/build-result.json --out verifier/runs/<全新编号>.json
```

- **统一验收器结论**：`PASS_LOCAL_ONLY_DEVICE_NOT_RUN`（`allChecksPassed=true`，9/9 检查通过，`deviceInstrumentation="NOT_RUN"`），完整机器可读报告见 `verifier/runs/350-v035-release-verification-result.json`（`.log`/`.exit` 为同名前缀 `350-v035-release-verification`）。含义：本地 JVM 单测、脚本单测与类型检查、干净构建脚本重建、六方字节一致、APK 签名/包信息/ZIP CRC、字体端到端审计、历史证据保全与验收工具自测全部通过；**L3 设备 instrumentation 因本环境无设备未执行，不冒充通过**。
- **测试统计（来自干净构建工作区原始 XML 与 TAP 日志，SHA-256 绑定构建清单）**：
  - Core JVM：11 个 suite／87 项（失败 0、错误 0、跳过 1）（唯一跳过项为 ADR-001 明确白名单 `RobolectricPdfSpikeTest.pdfDocumentBytesRoundTripThroughIndependentPdfBox`）。
  - Bridge JVM：3 个 suite／25 项（失败 0、错误 0、跳过 0）。
  - App JVM：1 个 suite／4 项（失败 0、错误 0、跳过 0）。
  - 跨语言契约门禁 `ContractParityTest` 包含在 Core JVM 内：7 份真实 Chromium 采集契约 JSON 全部通过 `ContractParser.parse`，未跳过。`requiredTestCases` 共 62 个指定必需行为用例经校验 0 缺失、0 跳过。
  - 用户脚本：typecheck（`tsc --noEmit`）0 错误；Node/TAP `139/139` 通过（fail 0、skipped 0，较 v0.3.4 新增 9 项 v0.3.5 布局回归用例）。测试 bundle 输出到 `userscript/test/.build/`，`dist/` 只含正式脚本。
- **干净构建与脚本六方一致性**：在 `/tmp` 非 FUSE 全新目录 `/tmp/pdfb-v035-clean-ws` 执行单独 Gradle `clean` 后，以 `--no-build-cache --no-daemon` 执行精确 7 个任务，`BUILD SUCCESSFUL in 1m 52s`，`190 actionable tasks: 190 executed`。日志 `345-v035-gradle-build-and-unit-tests.log`（SHA-256 `2ce497afb47fccc395fe85b9ec2233133f4df78759649ca0681336917f9e3578`）与 `build-result.json` 记录的输入 manifest（87 个文件）双向核对 `repo == ws == inputManifest` 全部相等。脚本六方字节一致（干净工作区 `dist`/`raw`、仓库 `dist`/`raw`、交付脚本、APK 内嵌 `res/raw/blitzkrieg_extractor_user.js`）：192,197 字节，SHA-256 `29bab1da1d2d0deb6c26cf3602ba815d173a2920f6c0520ee5c5dc3e5f683e97`。
- **交付产物**：APK `22,567,205` 字节，SHA-256 `c64019139fea140fe2a342a77f8cf92869bb69ec1fbcf426581845417a3a3241`，debug 证书 SHA-256 `e1758d37cef7a95d888580b0f522524c2481bb764e1dbd5d4093d3344a91f436`；脚本 SHA-256 `29bab1da1d2d0deb6c26cf3602ba815d173a2920f6c0520ee5c5dc3e5f683e97`，Git blob `fc8864472fc3615264b3d79731789b001495b0b3`。
- **真实 Chromium 定点复现与回归证据（v0.3.5）**：
  - 编号 `346`（`346-v035-bilibili-layout-chromium.log`，exit 0）：在真实 Chromium 中搭建复刻 B站首页结构的夹具（横向裁切 tab、封面内播放量叠字、`-webkit-line-clamp: 2` 标题、跨页临界卡片行、悬浮粉色 `App内打开` 链接按钮），13/13 断言全过——0 张卡片被切片边界切开、0 行受保护区间被切、下一页顶部 0 个细碎图条、所有文本行绘制宽度不超出其横向裁剪框（无半字）、`电视` 输出完整字符、所有 line-clamp 标题带 `…` 且隐藏后缀不泄漏、悬浮 `App内打开` 文本与链接同时省略并输出警告、常规导航链接与引号标题完好。
  - 编号 `348`（`348-v035-browser-reports-summary.json`，`allPassed=true`）：`visual`、`structured`、`covers`、`workflow` 四个浏览器验证脚本报告全部 `status:"passed"`（含独立跨页 70px 图像两页互补几何精确性验证）。
  - 编号 `349`（`349-v035-chromium-e2e-final.log`，exit 0）：最终干净源码上的 `test/e2e/run_fixture.py` 真实 Chromium G3 全部断言通过（含 CSS ellipsis 标签输出 `'chore: sync…'` 且宽度不越界）。
- **本轮失败尝试留痕（全部原样保留）**：`343-v035-chromium-e2e`（exit 1）暴露了首版省略号宽度按字符类型粗估导致 Latin 前缀多删字符（未包含旧断言子串），随后改为按缓存 `charBox` 真实字宽计算并在 `344` 首轮通过；`347-v035-browser-verifiers`（exit 1）因当时 `playwright-cli` 默认浏览器会话未打开而失败，打开会话后以全新编号 `348` 重跑全过。`343`、`347` 与 `344` 的 `.log`/`.exit` 及汇总文件均未删除或覆盖；所有历史基线文件（`evidence-baseline.json` 中 655 个文件）经哈希逐一核验 0 修改、0 缺失，`117` 文件哈希与无末尾换行状态不变。

真实站点与宿主证据分层说明：
- **本地 Chromium 实跑（非 mock）**：`run_fixture.py` 在真实 Chromium 中验证了 12 图 token 颜色逐一正确、`aria-hidden` SVG/色块像素可见且文本不进文本层、透明底白图标非空白、`<use>` 非零 viewBox/百分比/currentColor/循环引用、fixed 顶栏映射与跨 16,384px 分块边界颜色带对齐；4 个浏览器验证脚本（visual、structured、covers、workflow）在本轮均退出码 0 且报告 `status:"passed"`。跨语言 `ContractParityTest` 的 7 份输入全部由真实 Chromium 采集产生。
- **历史线上站点证据（run 330，非本轮重跑）**：此前已有桌面 Chromium 访问 `m.bilibili.com` 采集 58 个独立 URI（含 logo/search/tab）送入 JVM `PdfLinkPostProcessor` 出 PDF 并由 PyMuPDF 审计（67 链接、0 个 <3pt 碎片、最小高 10.66pt、异链显著重叠 0）的记录，属于桌面 Chromium＋JVM 链路证据，不是手机端阅读器点击通过证明。
- **仍未执行（`NOT_RUN`）**：本环境 Android 真机/模拟器 L3 `connectedDebugAndroidTest`（无 `/dev/kvm`、无连接设备）、真实 Android Tampermonkey／Via／X 浏览器宿主、真机端到端生成、真实 PDF 阅读器内 URI 点击与 GoTo 跳转、真机内嵌 `PDFTextStripper` 提取验证。搜狐全页在本环境重定向到 `/limit/` 未完成。Android Edge 与系统打印同条件性能对比未执行，不能声称已超越系统打印。

### 远端同步状态

因 GitHub MCP 插件不可用，**v0.3.4 与本轮 v0.3.5 改动均仅在本地交付，未向 GitHub 推送**：公开仓固定脚本提交 `3536197e…` 仍是 v0.3.0 脚本，私有仓本地最后回读 `main`（`10dca08…`）也早于 v0.3.1–v0.3.5。后续重连 GitHub 插件再同步时，应使用分离的 `push-plan`（`state: "planned"`）与 `push-result`（记录完成 commit 与回读结果）文件，并用 `python3 verifier/tool/verify_remote_sync.py` 在固定 commit 上校验私有全量文件、公网脚本 commit、README 指针、117 blob 与受保护引用一致。

## 隐私与安全边界

桥只监听回环，不监听局域网；token 使用 `MessageDigest.isEqual` 常量时间比较；不记录请求正文；`sourceUrl` 仅作为元数据保存，不会触发重新抓取；App 无遥测。油猴的 `@connect *` 仅用于读取当前网页引用的跨域图片资源（油猴不支持动态扩域，删成仅回环会使图床图片全部失败），本地桥固定回环访问由代码中的 `127.0.0.1` 约束；脚本自身不再声明未使用的 `GM_notification` 权限。链接 URI 禁止 `userinfo` 内嵌凭据、非 HTTP/HTTPS scheme 与 NUL/C0/DEL 控制字符；链接本身 App 从不预取或访问。

详见 `docs/契约与桥接口.md`、`docs/支持矩阵与LNA.md`、`docs/发布检查.md` 和 `benchmark/README.md`。
