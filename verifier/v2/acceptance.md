# PDF Blitzkrieg v0.3.0 发布恢复验收标准（v2）

创建时间：2026-12-14（Asia/Shanghai）

本版只裁决 v0.3.0 的本地发布闭环，不把历史结果或编译成功冒充真机、Edge、Tampermonkey 或真实阅读器验证。

1. 恢复现场：完整读取两份上传指南与原始开发计划；核对远端 main、117 和本地 168／169／172／173；不得假设旧后台任务结果。
2. 环境预检：无残留 Gradle／Java 构建进程；使用完整 Temurin JDK 17，java、javac、jlink 与 jmod 均存在且可执行。
3. SDK 完整性：持久 Platform 35 与已验证源副本按相对路径、文件类型、文件内容和符号链接目标逐项一致；Build Tools 34／35、android.jar、core-for-system-modules.jar、apksigner、zipalign 可用；local.properties 指向持久 SDK。
4. 最终干净构建：实际命令含 --no-build-cache，从 clean 执行 Core／Bridge／App JVM 测试、字体校验、debug APK、Core／App 测试 APK；退出码为 0，日志含 BUILD SUCCESSFUL，测试 XML 无失败／错误，既有跳过单独披露。
5. 最终产物：由本次构建生成 v0.3.0／versionCode 9 APK；严格验收退出码为 0；APK ZIP、v2 签名、zipalign、包名、SDK、OTF／OFL、四份脚本字节一致均通过。
6. 文档与边界：发布文档只填写有证据的大小、哈希、测试数和任务数；URI embedded credentials、description 控制字符不得写成已处理；真机、真实阅读器、Edge 同条件性能比较保持 NOT_RUN。
7. GitHub：私有源码顺序同步并逐文件回读 blob；公开仓只含脚本和必要 README，脚本固定提交先生成再更新安装链接；117 只有取得权威完整原始文件才可 fix-forward 到指定 size／SHA-256／blob；不得修改 dependabot、sync-payload 或改写历史。
8. 验证留痕：每次验收记录时间、实际命令、退出码和关键值到 verifier/runs/；失败记录保留。验收标准变化时新增版本目录，不覆盖旧版。

完成定义：1—6 全部通过后才可进行 7 的发布同步；没有真实设备与宿主时，只能宣布本地发布候选闭环，不得宣布全部项目目标或性能领先已经完成。
