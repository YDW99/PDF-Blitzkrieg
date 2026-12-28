# PDF Blitzkrieg

把网页「打印」成结构化 PDF 的本地工具：**油猴脚本负责浏览器端采集，Android App 负责本地排版生成**。
脚本把网页拆解为有顺序的文本行、图片/图标/伪元素盒、链接热区与装饰，交给本机 Android 桥接服务；
App 用重建的 `Blitzkrieg Text` OTF 逐字排版写入 PDF，全程不依赖云服务。

- 当前版本：**App `0.3.34`（versionCode 43） / 油猴脚本 `@version 0.3.34`**
- 源码仓库（私有，本仓库）：`YDW99/PDF-Blitzkrieg`
- 公开分发仓库（脚本 + 固定提交链接）：`YDW99/PDF-Blitzkrieg-Userscript`
- 许可证：代码 **MPL-2.0**，文档 **CC-BY-4.0**，名称与 Logo 保留商标权（见下文「许可证与合规」）

---

## 一、v0.3.34 当前交付与哈希

| 交付物 | 大小 | SHA-256 | 说明 |
|---|---:|---|---|
| `Blitzkrieg-Extractor-v0.3.34.user.js` | 328,619 B | `f00d5b9248e8a81b5488496ca266ba9950a33a554316ec95ac9bdad14af68345` | **开源合规构建**：在 v0.3.34 原构建上仅新增 `@license MPL-2.0` 与 SPDX 注释行（见下） |
| `PDF-Blitzkrieg-v0.3.34-debug.apk` | 22,607,677 B | `a1abded8bf7077726b309ca043869e8b9a6cab33ec2ee160185e15c94f94f7bf` | debug 构建，内嵌脚本与上表 script 逐字节一致；证书 `f4454d9c…92ba` |
| 原 v0.3.34 交付脚本（未加许可头） | 328,530 B | `2f367e10635b9a92ca14b82d6cb127448b67e6c559399b870944b3c7ca6a8858` | 首轮同步到两仓的 v0.3.34 原样字节 |
| 原 v0.3.34 交付 APK（未加许可头） | 22,607,673 B | `6b70eb8dc3565d66fb96e8a611caee3b5790ba69819e085e1ecb90412bbd0521` | 与上表逻辑完全一致，仅脚本多两行注释 |

- 内嵌字体：`assets/blitzkrieg_text.otf` 13,253,900 B，SHA-256 `c8b30cd0cb45d723cbfc9937871d13e9f0bbdcbcde064c679791042331952f93`（自 v0.3.8 起未变）。
- debug 证书 SHA-256：`f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`（v0.3.6–v0.3.34 同一证书，可互相覆盖安装；从 v0.3.5 及更早升级需先卸载）。
- 开源合规构建说明：`userscript/src/meta.js` 增加 `// @license MPL-2.0`，脚本头增加两行 SPDX/版权注释；未改任何逻辑，重跑 `typecheck`、`build-test.mjs`、`node --test` 仍 **234/234 通过**，`app/src/main/res/raw/blitzkrieg_extractor_user.js` 与 `dist/Blitzkrieg-Extractor.user.js` 逐字节一致；APK 已用同一工作区离线重建并核验签名/内嵌脚本/字体。
- 验证状态：本地验证 `npm run typecheck` 通过、`build-test.mjs && node --test test/*.test.mjs` **234/234**、`gradle --offline -q assembleDebug` 成功、`aapt2`/`apksigner`/内嵌哈希核对通过；Kotlin 单测自 v0.3.17 起未重跑（v0.3.16 时 96/99，含 2 个预存失败），设备/instrumentation/真实宿主/性能基准均为 `NOT_RUN`。

## 二、版本演进（v0.3.21–v0.3.34）

v0.3.21–v0.3.34 均为纯油猴脚本修复（Android 端只同步版本号），由真机样本/错误截图驱动：定位根因 → 改 `userscript/src/*.ts` → 新增 `test/v03xx-fixes.test.mjs` → 全量测试 → `npm run build` → Gradle 构建 debug APK → 核对后交付。

| 版本 | versionCode | 核心修复 |
|---|---:|---|
| v0.3.21 | 30 | 空片合并守卫（<min(44px, 8% 理想页高) 并入上一片）；水合门禁（`countUnhydratedPlaceholders`、8s 预算、可见告警）；图标字体只加载私用区实际用到的字体族，2.5s 预算失败则 GM/fetch 自取 woff2，探针画布验证真实出像素 |
| v0.3.22 | 31 | `aria-hidden` 全局陷阱：≥85% 可见文字落在真实渲染的大尺寸 `aria-hidden` 容器时，本次采集忽略其文本/链接过滤并告警（修复正文全丢）；局部装饰/轮播非活动项仍排除 |
| v0.3.23 | 32 | lichess 棋盘 `cg-board::before` 绝对定位背景图记为 `fit:cover` 图像；行文本几何去首尾空白与 `baseText` 对齐；`[data-icon]::before/::after` 行内图标按字形宽度贴行首/行尾 |
| v0.3.24 | 33 | 动态条目整块保留；卡片软保护（短卡原子、>42% 页高高卡可无安全断点内部切页）；隐藏页眉（`translateY(-100%)`）临时恢复并采集后还原 |
| v0.3.25 | 34 | 隐藏页眉恢复时同时 `transition:none !important` 停用过场（修复页眉未回到视口）；无独立测试文件，断言并入 `v0324-fixes.test.mjs` P3 |
| v0.3.26 | 35 | 纯色 absolute/fixed 伪元素盒（汉堡三横杠）按矢量矩形记录；Leg7 页脚整块保留 |
| v0.3.27 | 36 | Leg8「更多」链接簇与主播行整块；Leg6 动态行向上覆盖负边距图标/卡片 padding；Leg9 大方形棋盘卡片升级原子块 + 有限弹性页 |
| v0.3.28 | 37 | 链接型页脚识别；末页/弹性页允许超理想高度 ≤14% 并整页等比缩放；行盒安全边距上下扩 2px |
| v0.3.29 | 38 | 分页前瞻模拟（≤+14% 延伸仅在减少页数/避免切卡时采用）；原子/短卡最后保护（宁可提前收尾留白） |
| v0.3.30 | 39 | 元素自身 `overflow:hidden` 只裁剪后代、不再裁剪自身 border/background（激活标签橙色下划线恢复） |
| v0.3.31 | 40 | 无文字图标按钮按单行 60px 行盒垂直居中；绝对定位纯色伪元素计入四边 margin 与底部锚定（汉堡横杠间距恢复） |
| v0.3.32 | 41 | 固定高度内部滚动组件（高度 < 视口 60%）不再当整页滚动壳展开，文本按祖先 overflow 裁剪；flex 容器裸文本节点计入布局并应用 `position:relative` 偏移 |
| v0.3.33 | 42 | `cleanLinkDescription` 清洗 `<0x09/0x0B–0x1F/0x7F`（含 CR `0x0D`），与 Android `Contract.kt validateLayout` 对齐（修复 "Invalid structured link"） |
| v0.3.34 | 43 | `visibleAriaHiddenTickerText`：仅保留小型定位轮播项内被裁切的可见 aria-hidden 文本（搜狐天气/公告）；`findDuplicateFixedOverlays`：顶部小型 fixed 克隆且正文存在完全相同内容时整棵跳过并告警（忽略重复吸顶栏） |

更早版本（v0.3.4–v0.3.20）：逐字绝对定位、删除线/下划线原生绘制、伪元素 iconfont 栅格化、链接热区/绘制 z 序/shadow DOM 媒体/滚动动画/CSS `d:` 图标/圆角底与 alpha 等；细节见 `docs/`、`verifier/releases/` 与历史提交。

## 三、架构与目录

| 路径 | 说明 |
|---|---|
| `core/` | Kotlin 核心：契约解析/校验、页面排版（`PagePreparer`/`StructuredPagePreparer`）、`PdfForge`/`PdfWriter`、链接后处理、内嵌字体 `core/src/main/assets/blitzkrieg_text.otf` 与第三方声明 |
| `bridge/` | 本机 HTTP 桥（NanoHTTPD）：鉴权、`ContractValidator`、`JobStore`（`EXPECTED_SCRIPT_VERSION` 与脚本版本对齐）、输出 Provider |
| `app/` | Android 应用（minSdk 26 / targetSdk 35）：前台服务、分享入口、配对策略、Token 存储、APK 同步版本号 |
| `userscript/` | 油猴脚本 TypeScript 源码（`src/`）、构建/校验脚本（`scripts/`）、测试（`test/`，32 个 `*.test.mjs`）、`dist/` 构建产物 |
| `benchmark/` | 基准工具：`inspector`（Java 依赖报告/检查）、`runner`（`com.android.test` 仪器基准）、`puppeteer` 采集脚本、历史结果 |
| `verifier/` | 发布验收：`tool/verify_release.py`（活跃）、冻结的 `v1..v6`、`releases/v0.3.*.json` 记录、`runs/` 历史证据 |
| `docs/` | 契约与桥接口、支持矩阵与 LNA、发布检查、ADR（含 `ADR-002-开源许可与CLA策略.md`） |
| `.github/workflows/license-compliance.yml` | CI 合规门禁：`gradle licensesCheck` + `reuse lint` |

## 四、构建与测试

环境：JDK 17、Android SDK（platform 35 / build-tools 35.0.0）、Gradle 8.11.1、Node 22。

```bash
# 油猴脚本（userscript/）
npm ci
npm run typecheck
node scripts/build-test.mjs          # 生成只跑测试的产物
node --test test/*.test.mjs          # 234/234
npm run build                        # 写 dist/ 与 app/src/main/res/raw/（必须逐字节一致）

# Android（仓库根目录，首次构建需联网解析依赖）
gradle :core:testDebugUnitTest
gradle assembleDebug
gradle licensesCheck                 # .license-policy.yaml 依赖许可证 allowlist 门禁
```

CI 环境缺少 Android SDK 缓存时由 `gradle/actions/setup-gradle` 提供 Gradle；本地离线时使用 `gradle --offline`。

## 五、许可证与合规

- 代码：**Mozilla Public License 2.0**（`LICENSE`、`LICENSES/MPL-2.0.txt`）。修改本项目源文件再分发时，这些文件需继续以 MPL-2.0 开放。
- 文档（`docs/**`、本 README、`CONTRIBUTING.md`、`TRADEMARK.md`）：**CC-BY-4.0**（`LICENSES/CC-BY-4.0.txt`）。
- 名称与 Logo："PDF Blitzkrieg" 为保留商标；改版分发请使用不同名称（预留备用名 "PDF Blitz"）。细则见 `TRADEMARK.md`。
- 贡献：采用 DCO（`git commit -s`），当前**不要求 CLA**；贡献即按 MPL-2.0 授权。详见 `CONTRIBUTING.md`。
- 依赖清单：`NOTICE`；第三方组件完整声明见 `core/src/main/assets/third_party_notices.txt` 与内嵌字体 OFL 文本 `assets/blitzkrieg_text_OFL.txt`。
- 合规文件：`LICENSE`、`LICENSES/`、`NOTICE`、`REUSE.toml`（REUSE 3.3 标注）、`.license-policy.yaml`（permit: Apache / MIT / BSD / MPL / ISC / CC-BY / Bouncy Castle）、`CONTRIBUTING.md`、`TRADEMARK.md`、`docs/ADR-002-开源许可与CLA策略.md`。
- 门禁：每个源码文件带 SPDX 头（`// SPDX-License-Identifier: MPL-2.0`）；油猴元数据 `@license MPL-2.0`；CI 执行 `gradle licensesCheck`（扫描 31 个生产运行时依赖，全部命中 allowlist）与 `reuse lint`。

## 六、同步状态

| 仓库 | 可见性 | v0.3.34 状态 |
|---|---|---|
| `YDW99/PDF-Blitzkrieg`（本仓库） | 私有 | `main` 已同步 v0.3.21–v0.3.34 全部源码/测试/文档/verifier 记录，并完成 MPL-2.0 开源合规落地 |
| `YDW99/PDF-Blitzkrieg-Userscript` | 公开 | 已推送 v0.3.34 脚本（固定提交链接、哈希与安装方式见其 README） |

## 七、诚实边界与已知限制

- Kotlin JVM 单测自 v0.3.17 起未重跑；v0.3.16 基线为 96/99（2 个预存失败：`PagePreparerEdgeTest.linkFragmentsAndDestinationsAreClippedToVisibleContentTransform`、`StructuredPagePreparerTest.uniformScaleIsIndependentOfSliceHeight`）。
- Android 设备/instrumentation、真实阅读器文本选择/链接点击、原生打印能力矩阵、benchmark 真实 Edge 同条件性能对比均为 `NOT_RUN`。
- `core/tools/` 字体构建脚本依赖上游 Noto/Source Han 字体；OTF 为二进制可复现产物。
- 历史验收证据冻结在 `verifier/v1..v6` 与 `verifier/runs/`；新验收逻辑只改 `verifier/tool/`。