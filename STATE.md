# STATE — PDF-Blitzkrieg v0.4.0-rc.6 接手/交接记录

- 当前分支：`feat/v0.4.0`（本地跟踪 `origin/feat/v0.4.0`；基线为 rc.5 `6135e67`）。
- 当前 HEAD：见 `git log -1 --oneline`（核心与发布提交链：`3d964b5` 代码/测试/版本同步 → `c52c3bd` STATE → `b90ffa0` 403 → `952c1ff` 404+profile → `4496d26` 405+OSV 刷新 → `19b4271` 406 → `43b3025` 文档 → `4f96334` 发布回填（tag `v0.4.0-rc.6` 钉在 `43b3025`）→ 本 STATE 收尾提交）。
- 远端状态：`origin/feat/v0.4.0` 已非强推推送至 `43b3025`（随后文档回填提交将分支 HEAD 再前移一次）；PR #7 保持 open/unmerged；`main` 仍为 `3146d21`；已发布 annotated tag `v0.4.0-rc.6`（tag 对象 `ae23247e061240cda324fb1400e6d8da7a262f19`，指向 `43b30250a7e741be052d2bb83c29acda0971d647`）与 GitHub prerelease `v0.4.0-rc.6`（release id `504718948`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.6`，APK 20,575,522 B SHA `8d176332290b92f0ff73b9e4d1a7f895617a0053348a51e2d4a1103d11e76c47` 与 103 B `.sha256` 已回读核验）；分发仓 `scriptCommit` `6b0b9c3fc83557dbcf9eda8131b3f10412d9c8ee`（仅脚本），README 提交 `3153eca53363a25f3a27e28c9e2ec6878281db2d`（固定指向该 `scriptCommit`，jsDelivr/Raw 下载回读通过）；`rc.1`–`rc.5` 全部未动。
- 工具链（本会话已补齐，均在本机 `/tmp`）：
  - JDK 17：`/tmp/toolchain/jdk17` -> `/root/.local/share/mise/installs/java/17.0.21.1+2`。
  - Android SDK：`/tmp/toolchain/sdk`（`platforms;android-35`、`build-tools;35.0.0`、`platform-tools`）。
  - Python venv：`/tmp/v040-venv`（pymupdf/fonttools/pillow/numpy/playwright）。
  - Node v24.1.0 / npm 11.4.2；`/workspace/userscript/node_modules` 已 `npm ci`（hidden lock 根版本 `0.4.0-rc.6`）。
  - Gradle 8.14.9：`/root/.local/share/mise/installs/gradle/8.14/gradle-8.14.9/bin/gradle`；共享缓存 `/tmp/toolchain/gradle-home` 已预热（在线需 JVM proxy `127.0.0.1:18080`，离线 404 已成功）。
  - Robolectric `android-all-instrumented` 14/15 已缓存于 `/root/.m2/repository`。
  - 内嵌字体已由 `core/tools/build_visual_text_font.py` 从系统 `Noto Sans CJK` 生成，字节/SHA 与 metadata 完全一致（`c8b30cd0…952f93`，13,253,900 B，文件 gitignore 不入库）。
  - Chrome：`/root/.cache/puppeteer/chrome/linux-160.0.8195.19/chrome-linux64/chrome`。

## 已完成（代码 + 验证 + 流水线 + 文档）

1. **rc.6 改动一**（`userscript/src/structured.ts`）：`collectCardKeepSpans` 新增 Leg 10 透明 title+body 模块整体原子保护（解决携程「企业商旅」标题与正文跨页）与 Leg 11 独立 `img/video/canvas`（≥24px、高≤0.85 页高）图片保护；已被既有 span 覆盖的图片不重复添加。
2. **rc.6 改动二**（`userscript/src/structured.ts`）：`parsePureLinearGradient`/`linearGradientRects` 将纯 `linear-gradient(...)` 按 `getComputedStyle` stops 精确插值输出矢量色带 `rect`（轴向/斜向、圆角裁剪、sRGB 预乘 alpha），不再走 `addFallback` SVG 克隆位图；多层/`url()`/radial/repeating/显式 background-size/clip/mask/blend 仍走原 fallback；body/html 路径未改。
3. **rc.6 改动三**：文档注明「酒店推荐」仅 3 卡为源站当前帧 3 张 visible / 3 张 hidden 的忠实采集，不改代码（已写入 README、SPEC、docs/发布检查.md、verifier/README.md）。
4. 新增 `userscript/test/v040-rc6.test.mjs` 4 项；3 个旧测试夹具与 fixture 08 的复杂背景触发器由 `linear-gradient` 改 `radial-gradient`（保持 fallback 语义）；7 份 real-Chromium parity fixtures 重导。
5. 版本同步 `0.4.0-rc.6`/`versionCode=46`：App `app/build.gradle.kts`、`MainActivity.kt`、桥 `JobStore.EXPECTED_SCRIPT_VERSION`、`ErrorSanitizer.kt`、`BridgeW17SecurityTest.kt`、脚本 `package.json`/`package-lock.json`/`meta.js`/`main.ts`、`dist`/`raw`、benchmark summary version、profile、文档、测试断言。
6. 流水线（全部前台带超时、新编号、已留痕并提交）：
   - **403 benchmark**：`verifier/runs/403-v040-run-benchmark-v2.log/.exit`，exit 0，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A7 `mad255=0.0`、`pdfAudit worstMADNormalized=0.0`，`benchmark/v040/results/benchmark-v2.json` 已更新提交。
   - **404 clean_build**：`verifier/runs/404-v040-clean-build-result.json` 等，`localOk=true`，`ws=/tmp/pdfb-v040-clean-ws-rc6-404`，113 输入，总耗时 229,918 ms（Gradle 构建步 130,422 ms），TAP 358/358，Core 134(skip1)/Bridge 43/App 6；脚本 `522,429 B` SHA `a279bdc0…d129f7`（blob `3fc8ba73…e199c6`）；APK `20,575,522 B` SHA `8d176332…e76c47`；**新容器 debug 证书 `327dd143ad3afab3a8fa52ebdc399afedffab40f68763dd9084781f9b7173c7a`**（与 rc.5 不同，覆盖旧包需先卸载）。profile 已绑定 404 产物指纹。
   - **405 verify_release**：`verifier/runs/405-v040-release-verification-result.json`，`result="FAIL"`、exit 1、device `NOT_RUN`；**8/9 PASS**（工具自测 48/48 `ran=48`），唯一失败 `protected_117` `changed=0, missing=52`（基线既有约束）。首次运行因版本号改动使 package-lock 哈希变化触发工具自测失败，已按流程重跑 `cve_scan.py`/`security_audit.py` 刷新 `benchmark/v040/results/{cve-scan,dependency-inventory,security-audit}.json` 后重跑通过 8/9。
   - **406 安装树门禁**：`verifier/runs/406-v040-verify-node-modules-install.log/.exit`，exit 0，`checked=true`，`packagesChecked=69`。
7. 真实线上验证：Chrome 实开 `https://www.ctrip.com/`（1070×844）→ `sourceWidth=1193`、2 页、`finalHeightPx=3043`、`coverage=1`；第 2 页「企业商旅」y=1 与正文「一站式企业差旅服务」y=61 **同页**；「酒店推荐」3 张可见卡；搜索横幅区域 129 段矢量色带 rect。
8. **安全扫描如实披露（非编造）**：本日 OSV 新增 4 条 `ws@8.23.1`（`benchmark/package-lock.json` 的 puppeteer-core 开发依赖，`build-or-test`）公告，`cleanRuntime=true`/`runtimeFindingCount=0`，但 `cleanExecutableScopes=false`/`executableFindingCount=4`；`security_audit.py` STR 22 条 `15 pass + 5 na + 2 fail`（SD-10 `osvCleanExecutableScopes`、A06 `executableScopeCveZero`）。`metadata-or-internal-tooling` 65 条沿用策略 B 披露。本轮按“不扩大范围”未升级 benchmark 开发依赖；已在文档明确写出。

## 发布执行记录（已完成，经用户确认）

- 2026-12-31 已执行全部对外动作：
  - 推送 `feat/v0.4.0` 到 origin（`6135e67..43b3025`，非强推）；现有 PR #7（`feat/v0.4.0 -> main`）保持 open、未合并 `main`（`3146d21`）。
  - 创建并推送 annotated tag `v0.4.0-rc.6`（tag 对象 `ae23247e061240cda324fb1400e6d8da7a262f19`，指向 `43b30250a7e741be052d2bb83c29acda0971d647`）。
  - 创建 draft release 上传资产、API 下载字节回读核对后转正式 prerelease：release id `504718948`，URL `https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.6`，`draft=false`、`prerelease=true`，资产 `PDF-Blitzkrieg-v0.4.0-rc.6-debug.apk`（20,575,522 B，digest `sha256:8d176332…e76c47`）与 `PDF-Blitzkrieg-v0.4.0-rc.6-debug.apk.sha256`（103 B）；正文含“证据不足，暂不能准出/关单”、G1/G2/G5/instrumentation `NOT_RUN`、非原始证据包重跑、STR `ws@8.23.1` 披露、证书变更需卸载旧包。
  - 分发仓 `YDW99/PDF-Blitzkrieg-Userscript` 两次提交：`scriptCommit = 6b0b9c3fc83557dbcf9eda8131b3f10412d9c8ee`（仅改脚本，522,429 B SHA `a279bdc0…d129f7`，API 回读一致）；README 提交 `3153eca53363a25f3a27e28c9e2ec6878281db2d`（仅改 README，固定指向 `6b0b9c3…`；S1/S2 下脚本 blob 不变，Raw 与 jsDelivr 固定提交地址下载 HTTP 200、SHA 一致）。
  - 主仓文档/STATE 已回填上述 release/tag/分发仓提交；`rc.1`–`rc.5` 资产与旧 `scriptCommit` 全部未动。

## 后续可选事项（非 rc.6 范围）

- 浏览器 E2E `run_fixture.py`/`verify-*.js` 本轮未重跑（历史凭证保留）。
- 如需 STR 0 fail，需另行决定是否更新 benchmark 开发依赖 `ws`（`benchmark/package-lock.json`，当前 4 条新 OSV 公告导致 STR 2 fail；超出 rc.6 三处定向改善范围）。

## 怎么验证（零上下文复现）

```bash
cd /workspace && git log --oneline -10
cd /workspace/userscript && npm run typecheck && npm test   # TAP 358/358
python3 - <<'PY'
import json
d=json.load(open('/workspace/verifier/runs/404-v040-clean-build-result.json'))
print(d['localOk'], d['inputCount'], d['apk'])
PY
cat /workspace/verifier/runs/406-v040-verify-node-modules-install.exit   # 0
python3 -c "import json;d=json.load(open('/workspace/verifier/runs/405-v040-release-verification-result.json'));print(d['result'],[c['name'] for c in d['checks'] if not c['pass']])"
```
