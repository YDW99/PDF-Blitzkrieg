License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)

# ADR-002：开源许可与 CLA 策略

- 状态：已采纳（2026-12-28）
- 关联：`LICENSE`、`LICENSES/MPL-2.0.txt`、`LICENSES/CC-BY-4.0.txt`、`NOTICE`、`REUSE.toml`、`.license-policy.yaml`、`CONTRIBUTING.md`、`TRADEMARK.md`

## 背景

仓库包含 Android 端（Kotlin：`:core`、`:bridge`、`:app`、`:benchmark:*`）、
油猴脚本（TypeScript 源码，构建为单文件 UserScript）、以及文档与验收器。
需要选择一种对「浏览器端采集脚本 + Android 本地转换 App」都合适的许可证，
同时保证依赖许可证可审计、贡献者权利清晰、项目名称不被改版分发滥用。

## 决策

1. **全仓库代码采用 MPL-2.0**（文件级弱著佐权）。修改本项目的源文件再分发时，
   这些文件需继续以 MPL-2.0 开放；可与闭源/其它许可代码组合。相比 GPL，更适合
   油猴脚本在第三方网站上下文执行、以及 App 与系统/专有组件共存的形态。
2. **文档与契约说明采用 CC-BY-4.0**（`docs/**`、`README.md`、`CONTRIBUTING.md`、
   `TRADEMARK.md`），便于转载与引用。JSON/资源/配置/冻结验收器按 `REUSE.toml`
   归为 MPL-2.0。
3. **名称与 Logo 保留商标权**（`TRADEMARK.md`），MPL-2.0 不授予商标许可；
   修改版分发须使用不同名称，预留中性备用名 "PDF Blitz"。
4. **不要求 CLA，采用 DCO（inbound = outbound）**：贡献即按 MPL-2.0 授权，
   提交需 `Signed-off-by`。这降低了个人贡献者门槛，也避免贡献者把代码授权给
   无法再分发的第三方。
5. **依赖许可证门禁**：`.license-policy.yaml` 的 `permit` 列表为唯一策略源，
   `gradle licensesCheck`（基于 `com.github.jk1.dependency-license-report` 扫描
   生产运行时 classpath）与 `reuse lint` 在 CI 中强制执行。当前 allowlist：
   Apache、MIT、BSD、MPL、ISC、CC-BY、Bouncy Castle（MIT 风格）。测试专用依赖
   （JUnit 4 / EPL-1.0、Robolectric / MIT、org.json / Public Domain）不进入
   生产运行时 classpath，不在分发物中，故不列入 permit 也不放宽策略。
6. **历史验收器冻结**：`verifier/v1..v6` 与 `verifier/verify_artifact.py` 不改写
   SPDX 头，由 `REUSE.toml` 以 `precedence = "override"` 标注为 MPL-2.0，避免
   破坏历史证据链。

## 可选升级项：CLA

当前**不设立 CLA**。若未来出现以下任一情况，再评估引入轻量 CLA（如仅授予
维护者再许可权的非排他许可）：

- 需要把代码以非 MPL-2.0 的许可证（例如 Apache-2.0）再分发或用于双许可；
- 需要接收无法按 MPL-2.0 授权的企业贡献；
- 需要集中管理商标授权与商业授权。

升级前已合并的贡献仍为 MPL-2.0，CLA 只能覆盖此后的贡献。

## 变更记录

- 2026-12-28：首次采纳；落地 `LICENSE`、`LICENSES/`、`NOTICE`、`REUSE.toml`、
  `.license-policy.yaml`、`CONTRIBUTING.md`、`TRADEMARK.md`、SPDX 文件头与 CI
  门禁（`licensesCheck` + `reuse lint`）。