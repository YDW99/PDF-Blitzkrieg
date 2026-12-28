# PDF Blitzkrieg

把网页「打印」成结构化 PDF 的本地工具：**油猴脚本负责浏览器端采集，Android App 负责本地排版生成**。
脚本把网页拆解为有顺序的文本行、图片/图标/伪元素盒、链接热区与装饰，交给本机 Android 桥接服务；
App 用重建的 `Blitzkrieg Text` OTF 逐字排版写入 PDF，全程不依赖云服务。

- 当前版本：**App `0.3.34`（versionCode 43） / 油猴脚本 `@version 0.3.34`**
- 源码仓库：`YDW99/PDF-Blitzkrieg`；公开分发仓库：`YDW99/PDF-Blitzkrieg-Userscript`
- 许可证与开源合规文件随下一提交落地（MPL-2.0 / CC-BY-4.0 / 商标声明）

## 一、v0.3.34 交付与哈希

| 交付物 | 大小 | SHA-256 |
|---|---:|---|
| `Blitzkrieg-Extractor-v0.3.34.user.js` | 328,530 B | `2f367e10635b9a92ca14b82d6cb127448b67e6c559399b870944b3c7ca6a8858` |
| `PDF-Blitzkrieg-v0.3.34-debug.apk` | 22,607,673 B | `6b70eb8dc3565d66fb96e8a611caee3b5790ba69819e085e1ecb90412bbd0521` |

- 内嵌字体：`assets/blitzkrieg_text.otf` 13,253,900 B，SHA-256 `c8b30cd0cb45d723cbfc9937871d13e9f0bbdcbcde064c679791042331952f93`。
- debug 证书 SHA-256：`f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`（v0.3.6–v0.3.34 同一证书，可互相覆盖安装）。
- 验证状态：`npm run typecheck` 通过；`node scripts/build-test.mjs && node --test test/*.test.mjs` **234/234**；`npm run build` 后 `dist/` 与 `app/src/main/res/raw/` 逐字节一致；`gradle --offline -q assembleDebug` 退出码 0；`aapt2`/`apksigner`/内嵌脚本/字体哈希核对通过。Kotlin 单测自 v0.3.17 起未重跑（v0.3.16 基线 96/99，含 2 个预存失败）；设备/instrumentation/性能 `NOT_RUN`。

## 二、版本演进（v0.3.21–v0.3.34）

v0.3.21–v0.3.34 均为纯油猴脚本修复（Android 端只同步版本号），由真机样本/错误截图驱动。

| 版本 | versionCode | 核心修复 |
|---|---:|---|
| v0.3.21 | 30 | 空片合并守卫；水合门禁（8s 预算、占位符告警）；图标字体按私用区字体族自取 + 探针画布验证 |
| v0.3.22 | 31 | `aria-hidden` 全局陷阱检测（≥85% 可见文字落在真实渲染的大尺寸 aria-hidden 容器时忽略过滤并告警） |
| v0.3.23 | 32 | lichess 棋盘 `cg-board::before` 背景图记为 `fit:cover` 图像；行文本几何去首尾空白；行内伪元素图标按字形宽度贴行首/行尾 |
| v0.3.24 | 33 | 动态条目整块保留；卡片软保护（>42% 页高高卡可切）；隐藏页眉恢复 |
| v0.3.25 | 34 | 隐藏页眉恢复同时 `transition:none !important`；断言并入 `v0324-fixes.test.mjs` P3 |
| v0.3.26 | 35 | 纯色 absolute/fixed 伪元素盒按矢量矩形记录；Leg7 页脚整块保留 |
| v0.3.27 | 36 | Leg8 链接簇与主播行整块；Leg6 动态行扩展；Leg9 大棋盘卡片原子块 + 有限弹性页 |
| v0.3.28 | 37 | 链接型页脚识别；末页/弹性页允许超 14% 并整页等比缩放；行盒安全边距上下扩 2px |
| v0.3.29 | 38 | 分页前瞻模拟；原子/短卡最后保护（宁可提前收尾留白） |
| v0.3.30 | 39 | 元素自身 `overflow:hidden` 不再裁剪自身 border/background |
| v0.3.31 | 40 | 无文字图标按钮按单行 60px 行盒垂直居中；绝对定位纯色伪元素计入 margin 与底部锚定 |
| v0.3.32 | 41 | 固定高度内部滚动组件（<60% 视口）不再展开；flex 裸文本节点计入布局并应用 relative 偏移 |
| v0.3.33 | 42 | `cleanLinkDescription` 清洗控制字符（含 CR）与 `Contract.kt validateLayout` 对齐（修复 "Invalid structured link"） |
| v0.3.34 | 43 | `visibleAriaHiddenTickerText` 保留小型定位轮播内可见 aria-hidden 文本；`findDuplicateFixedOverlays` 跳过与正文重复的顶部 fixed 克隆 |

## 三、架构与目录

| 路径 | 说明 |
|---|---|
| `core/` | Kotlin 核心：契约、排版、`PdfForge`/`PdfWriter`、链接后处理、内嵌字体与第三方声明 |
| `bridge/` | 本机 HTTP 桥（NanoHTTPD）：鉴权、`ContractValidator`、`JobStore`（`EXPECTED_SCRIPT_VERSION` 与脚本版本对齐）、输出 Provider |
| `app/` | Android 应用（minSdk 26 / targetSdk 35）：前台服务、分享入口、配对策略、Token 存储 |
| `userscript/` | TypeScript 源码、构建/校验脚本、32 个 `*.test.mjs`、`dist/` 产物 |
| `benchmark/` | 基准工具与历史结果 |
| `verifier/` | 发布验收工具、`releases/v0.3.*.json` 记录、`runs/` 历史证据 |
| `docs/` | 契约与桥接口、支持矩阵与 LNA、发布检查、ADR |

## 四、构建与测试

```bash
# 油猴脚本（userscript/）
npm ci && npm run typecheck
node scripts/build-test.mjs
node --test test/*.test.mjs          # 234/234
npm run build                        # dist/ 与 app/src/main/res/raw/ 逐字节一致

# Android（仓库根目录，JDK 17）
gradle :core:testDebugUnitTest
gradle assembleDebug
```

## 五、诚实边界与已知限制

- Kotlin JVM 单测自 v0.3.17 起未重跑；v0.3.16 基线为 96/99（2 个预存失败）。
- Android 设备/instrumentation、真实阅读器交互、原生打印能力矩阵、benchmark 性能对比均为 `NOT_RUN`。
- 历史验收证据冻结在 `verifier/v1..v6` 与 `verifier/runs/`。