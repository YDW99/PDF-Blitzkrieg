# STATE — PDF-Blitzkrieg v0.4.0-rc.6 接手/交接记录

- 当前分支：`feat/v0.4.0`（本地跟踪 `origin/feat/v0.4.0`；上一基线为 rc.5 `6135e67`）。
- 当前阶段提交：`3d964b5`（rc.6 源码 + 测试 + 版本同步 + parity 重导；父提交 `6135e67`）。
- 远端状态：`origin/feat/v0.4.0` 仍停在 `6135e67`，本阶段提交**尚未 push**；`main` 仍为 `3146d21`。
- 工具链（本会话已补齐，均在本机 `/tmp`）：
  - JDK 17：`/tmp/toolchain/jdk17` -> `/root/.local/share/mise/installs/java/17.0.21.1+2`。
  - Android SDK：`/tmp/toolchain/sdk`（`platforms;android-35`、`build-tools;35.0.0`、`platform-tools`）。
  - Python venv：`/tmp/v040-venv`（pymupdf/fonttools/pillow/numpy/playwright）。
  - Node v24.1.0 / npm 11.4.2；`/workspace/userscript/node_modules` 已 `npm ci`。
  - Gradle 8.14.9：`/root/.local/share/mise/installs/gradle/8.14/gradle-8.14.9/bin/gradle`；Gradle 共享缓存 `/tmp/toolchain/gradle-home` 尚未预热。
  - Chrome：`/root/.cache/puppeteer/chrome/linux-160.0.8195.19/chrome-linux64/chrome`。

## 已完成（阶段 1：rc.6 代码与测试）

1. `userscript/src/structured.ts`
   - `collectCardKeepSpans` 新增 **Leg 10**：透明模块（无背景填充/边框/阴影/圆角/背景图，含短标题子块 + 正文兄弟块）整体原子保护（`atomic: true`），解决携程「企业商旅」标题与正文之间被切页。
   - 新增 **Leg 11**：独立 `img/video/canvas`（≥24px 且高度不超 0.85 页高）原子保护；已被既有 span 覆盖的图片不重复加 span。
   - 新增纯 `linear-gradient(...)` 解析：解析 `getComputedStyle` 的 `backgroundImage` 方向/to-side/角度与 stops（含缺省位置均匀分布、sRGB 预乘 alpha 插值），输出矢量色带 `rect`（轴向为精确色带，斜向为有界色块网格；带圆角裁切），不再走 `addFallback` 位图。多层/`url()`/radial/repeating/显式背景尺寸仍走原 fallback。
2. 新增测试 `userscript/test/v040-rc6.test.mjs`（4 项）：透明模块+图片保护；水平纯渐变矢量色带与中点插值；垂直多 stop 缺省位置插值；非纯渐变拒绝走 fallback。
3. 既有 3 个把 `linear-gradient` 当“复杂背景触发器”的测试夹具改为 `radial-gradient`（语义不变）。
4. 版本同步：App `versionName=0.4.0-rc.6`/`versionCode=46`；桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.6`；脚本 `package.json`/`package-lock.json`/`meta.js`/`main.ts` 均 `0.4.0-rc.6`；`dist` 与 `raw` 同步构建；profile 版本字段与 `scriptTests=358` 已更新（APK/脚本哈希与 paths 待 404 后回填）。
5. 重导 7 份 real-Chromium contract parity fixtures；fixture 08 的复杂背景改 `radial-gradient` 以保留 fallback 语义。
6. 文档「酒店推荐」仅 3 卡说明**尚未写入**（见下一步）。

## 已验证（本阶段，真实执行）

- `npm run typecheck`：exit 0。
- `npm test`：TAP `tests=358 pass=358 fail=0 skipped=0`（基线 354 + 新增 4）。
- 真实 Chrome 打开 `https://www.ctrip.com/`（viewport 1070×844）注入 `test/.build/structured-browser.js` 跑 `captureStructuredDocument`：`sourceWidth=1193`、2 页、`finalHeightPx=3043`、`coverage=1`；第 2 页（slice#1）「企业商旅」标题 `y=1` 与正文「一站式企业差旅服务」`y=61` **同页**；「酒店推荐」可见卡 3 张（与源站当前帧可见性一致）；搜索横幅区域产出 129 段矢量色带 rect。

## 下一步（按顺序）

1. 写入文档说明「酒店推荐」源站轮播当前帧仅 3 张 `visibility: visible`、第 4–6 张源站 hidden，属忠实采集、不改代码（README/SPEC/发布检查 rc.6 段）。
2. 预热 Gradle 缓存（如需离线 404）：先在线跑一次带显式超时的 Gradle 构建，使 `/tmp/toolchain/gradle-home` 可用；确认无残留 Gradle 进程。
3. 跑完整发布流水线（新编号，一条一条前台带超时）：
   - 403 benchmark：`(cd /workspace/benchmark/v040 && /tmp/v040-venv/bin/python run_benchmark_v2.py)`，留痕 `verifier/runs/403-v040-run-benchmark-v2.log/.exit`。
   - 404 clean_build：`python3 verifier/tool/clean_build.py --repo /workspace --ws /tmp/pdfb-v040-clean-ws-rc6-404 --out /workspace/verifier/runs/404-v040-clean-build-result.json --jdk /tmp/toolchain/jdk17 --sdk /tmp/toolchain/sdk --runs-dir /workspace/verifier/runs --run-id-prefix 404-v040`（默认 offline；若缓存未预热先解决缓存，不能假绿）。
   - 405 verify_release：先按 404 结果回填 profile 的 `paths.buildResult`、`paths.apk`、`script.sha256/bytes/gitBlob`、`apk.sha256/bytes`、`unitTests`、`scriptTests`，再 `/tmp/v040-venv/bin/python verifier/tool/verify_release.py --profile verifier/releases/v0.4.0-rc.1.json --out verifier/runs/405-v040-release-verification-result.json`（预期 8/9 PASS，仅 protected_117 `changed=0, missing=52`）。
   - 406 安装树门禁：`/tmp/v040-venv/bin/python verifier/tool/verify_node_modules_install.py --repo /workspace`，留痕 `406-v040-verify-node-modules-install.log/.exit`。
4. 按 404/405 实测结果更新 `docs/发布检查.md`、`verifier/README.md`、`README.md`、`SPEC.md`、`docs/契约与桥接口.md`、`docs/支持矩阵与LNA.md`、profile `containerRebuildNote` 等文档（不得编造数字），再提交。
5. 更新本 STATE.md 的提交号/结果，向用户确认后执行对外动作：推 `feat/v0.4.0` 并开 PR（不合并 `main`）→ 打 `v0.4.0-rc.6` tag 并建 prerelease（附 debug APK + `.sha256`，正文写证据边界与 G1/G5 NOT_RUN）→ 分发仓先推脚本拿固定 commit 再更新 README 指向该 commit。

## 怎么验证（零上下文复现）

```bash
cd /workspace/userscript && npm run typecheck && npm test   # 358/358
cd /workspace && git log --oneline -3                      # 期望 3d964b5 在 6135e67 之上
ls verifier/runs | tail -10                                # 确认 403–406 留痕
```
