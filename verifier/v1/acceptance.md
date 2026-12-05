# PDF Blitzkrieg v0.1 验收标准（v1）

1. 原始开发计划 419 行完整读取；v0.1 主链路覆盖阶段 0、1、2、3、4、6、7。阶段 5 属可选 v0.2 路径，不阻塞主链路。
2. core 内强制并行准备、显式有界背压、唯一 writer 单线程；core/bridge 不得引用 PrintManager 或 PrintDocumentAdapter。
3. Contract v1 支持标题、富文本段落、图片、简单表格；未知大版本拒绝；请求体与单图限制生效。
4. 实际 Android PdfDocument 生成 50 页 PDF；独立 PDFBox 读回页数和结构，PdfRenderer 逐页渲染。
5. RenderTaskRegistry 在成功、失败、取消后均清空；强制 GC 回归测试有明确非数学证明说明。
6. 桥只绑定 127.0.0.1，顺序探测 47500–47510；401/413/415/500 合约测试通过；任务可轮询。
7. App 可启动/停止前台桥、查看和复制 token、生成测试 PDF、接收 ACTION_SEND、响应 blitzkrieg://generate；输出到 Downloads（API 29+）或应用专属目录。
8. 油猴脚本可构建，5 组 DOM fixture 测试通过，覆盖端口探测、token、图片处理与主要错误提示。
9. benchmark 提供 core、桥 E2E、PrintManager（仅 benchmark）、Puppeteer 四路数据结构和运行入口；无设备数据时不得编造结果。
10. debug APK 实际构建成功；apksigner 验签、aapt 读取包信息；如模拟器可用则安装、冷启动、桥健康检查及 PDF 生成通过。
11. 所有验证命令、退出码和关键输出追加到 verifier/runs/；发现缺陷后修复并复验。
