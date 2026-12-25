# PDF Blitzkrieg v0.3.1 验收标准（v4，替代 v3 可执行脚本定义）

创建时间：2026-12-25T15:47:00Z（Asia/Shanghai 2026-12-25 23:47）

本目录**完整继承 `verifier/v3/acceptance.md` 的 G1–G5 产品验收门槛与 G6 远端同步门槛**，未放宽任何产品要求；仅修正 `verify_v031.py` 两处静态检查实现：

1. G1 静态检查排除 Kotlin 注释，只禁止代码调用 `session.parseBody`（v3 脚本把源码注释里的 `parseBody()` 误命中为调用）。
2. G6 本地不变量改为“仓库根无 APK 产物，且 `local.properties` 不在远端同步映射 245 内、不在本轮推送集合内”。本地允许存在指向沙箱 SDK 的 `local.properties` 供本地构建使用，严禁上传远端（v3 脚本错误要求本地文件系统不存在该文件）。

v3 下执行记录保留在 `verifier/runs/317-v031-v3-script-run-failed.*`（RC=1，真实留痕，不删除、不冒称通过）。318 记录因把脚本编辑与运行放在同一并行批次、脚本在落盘前启动而重复 317 结果，亦原样保留；顺序重跑的有效 v4 验收记录为 319。v4 脚本额外修正 embedded script 直接从 ZIP 读取字节计算 SHA-256，避免隐式换行假设。真机、真实阅读器、真实宿主与 Edge 性能对照继续 `NOT_RUN`。
