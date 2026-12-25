# PDF Blitzkrieg v0.3.2 B站首页 `COS indirection changed` 根因修复验收标准（v5）

创建时间：2026-12-26（Asia/Shanghai）

本标准只裁决本轮 B站首页实测失败（`COS indirection changed at page 6 resources/Font/.../Resources/XObject/.../Resources/Pa...`）的根因修复与本地交付。不覆盖 v1–v4 历史目录；GitHub 远端同步不在本轮用户新任务范围内，GitHub MCP 插件断连状态另记。真机 Android `PdfDocument`、真实阅读器与真实宿主继续 `NOT_RUN`。

## 一、根因

原生 `android.graphics.pdf.PdfDocument` 生成的 PDF 经 `PdfLinkPostProcessor` 用 PDFBox 全量保存以添加链接注释。原生 `COSArray` 中的元素可能是指向非字典值（数字、名称、字符串、数组等）的间接引用 `COSObject`；PDFBox `COSWriter.visitFromArray` 字节码在非加密、非增量保存时对非字典目标调用 `accept()` **直接内联值**，不再写间接引用（字典/流目标仍保留间接引用）。

原校验器数组分支用 `expected.get(index)`／`actual.get(index)` 获取**未解包的原始元素**，并在第 266–268 行要求两侧同时是 `COSObject` 或同时不是 `COSObject`，于是把合法的间接化差异误报为内容篡改并中止输出、回滚文件。字典分支用 `getDictionaryObject` 只解包一层且把 `COSNull` 转成 Java `null`，`COSObject` 链式引用与 `COSArray.get` 的解包层级不一致；数值比较还要求 `javaClass` 相同且 `toString` 字符串完全相同。

## 二、可执行门槛

- **V5-G1 红灯复现**：在改实现前运行 `PdfLinkPostProcessorTest`，`multiHopIndirectReferencesAndArrayItemsDoNotFailSemanticEquivalence` 与 `semanticEquivalenceUnwrapsChainsAndStillRejectsRealChanges` 必须失败，且失败原因为 `COS indirection changed at ...`（留痕 `verifier/runs/323-*`）。
- **V5-G2 绿灯与防篡改**：修复后：
  - 数组含指向非字典值的 `COSObject` 一侧、直接值另一侧通过；数组指向间接数组（`/Pattern/.../PArr`）路径通过；
  - `COSObject` 链完全解包，`null` 与 `COSNull` 等价，整数 1 与浮点 1.0 等价；
  - 真实篡改必须继续拒绝：不同数值、不同解码流字节、链接 PDF 资源字典新增键，均抛 `IOException`；循环 `COSObject` 引用抛 `IOException` 而非 `StackOverflowError`。
  - Core 与 Bridge JVM 测试全部通过（Core ≥58 项含 2 个新增测试，Bridge 18 项）。
- **V5-G3 真实 PDF 语料库压力验证**：对沙箱内 4 份 App 历史生成 PDF（B站 17/9/18 页、搜狐 34 页，共 78 页）每页注入 1 个链接后执行 `PdfLinkPostProcessor.process` 成功，并经独立桌面 PDFBox 2.0.31 重载核对页数与注释数（本地留痕，不将二进制 PDF 入库）。
- **V5-G4 干净构建与产物**：App `versionCode=11`、`versionName="0.3.2"`（`AppUiTest` 同步 0.3.2）；在 `/tmp` 全新隔离源码副本执行 `--no-build-cache clean` + Core/Bridge/App JVM 测试 + `:app:assembleDebug` + Core/App `assembleDebugAndroidTest` 退出码 0；`zipalign`、`apksigner`、ZIP CRC 通过。油猴脚本无变更，APK 内嵌脚本与 v0.3.1 脚本 SHA-256（`ad5cfbf33b1a12a86a574050130eb0a534f35682ad87a194abb61bf5aeb561d5`）一致；交付 APK 在产物库持久化并下载逐字节一致。
