# PDF Blitzkrieg

把网页「打印」成结构化 PDF 的本地工具：**油猴脚本负责浏览器端采集，Android App 负责本地排版生成**。
脚本把网页拆解为有顺序的文本行、图片/图标/伪元素盒、链接热区与装饰，交给本机 Android 桥接服务；
App 用重建的 `Blitzkrieg Text` OTF 逐字排版写入 PDF，全程不依赖云服务。

- 当前候选版本（预发布 `v0.4.0-rc.18`，**未合并 `main`**）：**App `0.4.0-rc.18`（versionCode 58） / 油猴脚本 `@version 0.4.0-rc.18`（`SCRIPT_VERSION` 与桥 `EXPECTED_SCRIPT_VERSION` 同步为 `0.4.0-rc.18`） / Contract 仅 v4（`supportedVersions=[4]`）**；远端 `main` 当前仍是 v0.3.34 基线（`3146d21`）。
- 源码仓库（公开，本仓库）：`YDW99/PDF-Blitzkrieg`
- 公开分发仓库（脚本 + 固定提交链接）：`YDW99/PDF-Blitzkrieg-Userscript`
- 许可证：代码 **MPL-2.0**，文档 **CC-BY-4.0**（见下文「许可证与合规」）

---

## 预发布范围、实测证据与固定结论（v0.4.0-rc.1 起持续累积，当前候选 v0.4.0-rc.18）

> **当前分支状态：`v0.4.0-rc.18` 候选（`feat/v0.4.0`）与首轮发布快照的区别（重要，务必区分）**
> - **`v0.4.0-rc.18` 当前候选（`feat/v0.4.0`，代码 head 见 §1.29 与 `STATE.md`，仅推分支；未打 tag/未发 prerelease/未同步分发仓）**：按《语义保真优化报告》落地 OP-1.1~1.8（见 §1.29）；并完成 PR #7 的 SonarCloud 质量门修复（8 条 Reliability/Medium，源码修复后重建脚本，见 §1.30，修复提交 `__RC18_SONAR_HEAD__`）；`versionCode=58`；脚本 610,989 B / SHA-256 `922740c8…06c246`；APK 20,597,594 B / SHA-256 `d71feebb…e7445` / 证书 `f4454d9c…92ba`（与 rc.16 起相同，可从 rc.16+ 覆盖安装；仅 v2 签名，minSdk 26 可安装）。
> - **`v0.4.0-rc.10`–`v0.4.0-rc.17` 迭代快照（本地候选，未发布）**：rc.11（versionCode 51，`5d3b6e2`）Apple iPhone Duo 长页语义保真与纯绝对定位页；rc.12（52，`4a3bef1`）CSS Zen Garden #110 滚动面板展开；rc.13（53，`b25bf6b`）#110 保真与 `overflow:auto` 续页及 PR #7 审查修复（`cc22af8`）；rc.14（54）滚动容器彻底展开开关；rc.15（55，`7c7e4d3`）五份 PDF 保真度报告修复；rc.16（56，`4ed85ad`）残余缺陷有效方案；rc.17（57，`e51ed83`）GitHub branches 表头错位修复。详见 §1.20–§1.28。
> - **发布状态**：最新已发布 prerelease 仍为 `v0.4.0-rc.9`（2026-12-31）；`rc.10`–`rc.18` 均为本地候选，未创建 tag/Release、未同步分发仓；`verifier/runs` 最新编号仍为 rc.10 的 `423`–`425`，rc.18 发布前须用新编号（≥426）整套重跑。
> - **首轮已发布 `rc.1` 快照（原样保留）**：tag `v0.4.0-rc.1`（commit `8845f989`）、GitHub prerelease（release id `502092547`，脚本 SHA-256 `d0167b91…`、debug APK SHA-256 `0d417159…`、证书 `b75d14c0…`）以及分发仓旧 `S1` 提交（`64a5a67dfe4d3b0694df6940833560c70a0ef2d2`）本身未改写（分发仓 `main` 最新 HEAD 已因 `rc.3` 同步前移，历史提交均可回溯）。
> - **上一轮已发布 `rc.2` 审查修复预发布快照（原样保留未动）**：首轮审查修复实施 **54 条 CodeRabbit + SonarCloud 处置**，对应脚本 SHA-256 `99b7e19917b84bfc64c0fab49941bb9b8923da73ad68a2f52eb8b14817b69063`（**439,195 B**）。已发布 `v0.4.0-rc.2` tag（对象 `c0edbee6…` 指向 `5aeffa33`）与 GitHub prerelease（release id `503124733`，资产 APK `20,548,014 B` / SHA `27a8fadacb06ea0b3e8d925b778764b70da3cd7108595c6b5b40822a605a6755`）以及分发仓 `scriptCommit` `999df0a485b657fb9648845c627c6236718c2087`（当时 README 提交 `7036791c1cb1cad3769269f9df1186de6cdcd0f0`）**全部保持上一轮发布字节，未移动/未重发/未覆盖**（这些历史提交仍可回溯，当前分发仓 `main` 已前移指向 `rc.3`）。
> - **本轮已发布 `rc.3` 审查修复预发布快照（经用户明确授权发布并同步分发仓，PR #7 仍不合并）**：GitHub 预发布 tag **`v0.4.0-rc.3`**（annotated tag，钉在本分支含第八轮修复代码 `a6e5516e05519dad950a9a85822987d7ef8311f6` 与发布文档回填的发布提交，完整 SHA 见 Release `target_commitish` 与 PR #7 正文）与 Release `https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.3`；资产 `PDF-Blitzkrieg-v0.4.0-rc.3-debug.apk` **20,562,642 B**、SHA-256 `f9dff3261e8e23f6259e318c7008b5ceaa5136b2a79b28640c996b670a3331cf`（与下方实测本地干净构建 APK 同字节上传并回读核验）。分发仓已两次提交同步：Commit 1 脚本固定提交 `scriptCommit` **`26857cb49683f5fa5e463a42a46e85a7119f3840`**（脚本 **489,564 B**、SHA-256 `00bf62a2e5276290bfb43c10a035b59db9084efd13d2f8692ac92491c3f09325`、Git blob `e717c98e8eea86322ada7594db6ce63bb5dabb54`，与 `rc.3` APK 内嵌脚本逐字节一致），Commit 2 README 固定指向 `S1`（提交 **`f1a83a2770a425005e7aade705ea8f26f50cfa3f`**，分发仓 `main` HEAD）。`rc.1`/`rc.2` tag 与资产、`main` 分支全部未动。
> - **第三轮审查修复（历史记录，提交 `06ee967`）**：第二轮 10 项在 `7e125b4`，第三轮 12 项（`#67`–`#76`、`OD-2`、SonarCloud `javascript:S1226`）在 `06ee967` 落地并推送。
- **第四轮审查修复（历史记录，提交 `d7d0a73`）**：第四轮筛选报告 CodeRabbit 17 项全采纳（`#77`–`#92`、`OD-3`）+ Sonar S-2/S-3 改代码与 S-1 保留说明已落地；SonarCloud 质量门随后在 `d7d0a73` 转为 **success**（Check `162960870052`），质量门 B 评级问题关闭。
> - **第五轮审查修复（历史轮次记录，非当前 head；最终第五轮提交 `349ffa0`）**：第五轮 CodeRabbit 新增 20 条中 **19 条采纳修复**（`#93`–`#98`、`#100`–`#112`），**1 条暂缓（`#99`）**（保留 30 轮非确定性交错测试并注明测试债）。第五轮分支脚本 **463,702 B**、SHA-256 `eb9167bfb74a7f41271d469e4da2a0e38636d23008883e4bba041291ae51aab7`、Git blob `6db2d66920d7ae1eb9258aa1fd698ca55fb10e24`；第五轮当轮实测对应 benchmark `378`、干净构建 `379-v040` 与官方验收 `380-v040`（历史报告在 `verifier/runs/` 原样保留，未改）。**下方第 2 节实测表已更新为后续轮次新跑结果，不再对应第五轮 `379`/`380` 指纹**。第五轮期间平台会话快照保护自动生成过备份提交 `9a69bbc` 与 `a109d5c`（保留在历史中，未强推改写）；第六轮修复后续推至 `8ec03c3`，当前 head 以本节最新轮次记录与分支为准。
> - **第七轮审查修复（历史轮次记录，提交 `511e83f`）**：处置 SonarCloud `8ec03c3` 上 Reliability C 门禁阻塞（`#S-1` 死分支 `fi === undefined`）与 CodeRabbit 新增 17 条评论去重后的 **16 个独立问题全部采纳**（P1 10 / P2 6；`#150` 与 `#153` 同根因合并；另 Sonar 6 条 `var` 为 esbuild 对 `const` 的降级产物不改生成物、2 条既有复杂度旧债暂缓、Sonar 范围排除需后台预览不在本轮盲配）。当前分支脚本 **488,394 B**、SHA-256 `2ebaa923e7e0036c49d962224fec5c4d548b7eea9a263e327a0ca39a725ec191`、Git blob `91eef9deb93471d35c4e4ca6bd4297b0479280ad`；本轮新跑 benchmark **`384-v040`**、干净构建 **`385-v040`** 与官方验收 **`386-v040`**（对应第七轮当时快照，下方第 2 节已更新为第八轮）。本地干净构建 APK **未上传到任何 GitHub Release**；**未移动 tag、未改 prerelease、未更新分发仓**。包内 `versionName` 与脚本 `@version` 仍为 `0.4.0-rc.1`（`versionCode=44`），通过 SHA-256 区分。
> - **第八轮审查修复（历史轮次记录，提交 `cc22af8`，仅推分支、未发新 tag/prerelease）**：第八轮筛选报告（评审对象 `511e83f`，CodeRabbit review `6557378709`）CodeRabbit 新增 **10 条评论 0 误报全部采纳**（P1 4 / P2 6，对应 `#154`–`#163`；SonarCloud 在基线 `511e83f` 上 Check `163127976385` 已为 success）。当前分支脚本 **489,564 B**、SHA-256 **`00bf62a2e5276290bfb43c10a035b59db9084efd13d2f8692ac92491c3f09325`**、Git blob `e717c98e8eea86322ada7594db6ce63bb5dabb54`；本轮新跑 benchmark **`387-v040`**、干净构建 **`388-v040`**、官方验收 **`389-v040`** 与显式 npm 安装树门禁 **`390-v040`**（下方第 2 节实测表对应本轮）。验证完成后经用户授权，该同字节 APK 已上传至 **`v0.4.0-rc.3` prerelease** 并同步分发仓至 `scriptCommit = 26857cb4…`；**`v0.4.0-rc.1`/`v0.4.0-rc.2` tag 与 prerelease 资产、`main` 分支全部未动**。包内 `versionName` 与脚本 `@version` 仍为 `0.4.0-rc.1`（`versionCode=44`），通过 SHA-256 区分。
> - **语义模式弹性分页与弹窗记忆批次（上一轮分支提交 `d3bcf1f`，仅推分支）**：用户明确要求恢复并激进优化弹性超页、把模式问卷改为可勾选“下次不再弹出”，并要求直接对照源码与 v0.3.34 比对（不依赖 URL A/B）。已完成两项改造并全量重跑本地验证（TAP **348/348**、离线 Gradle 12 任务全绿、benchmark **`391-v040`**、clean_build **`392-v040`** `localOk=true`、官方 `verify_release.py` **`393-v040`**、安装树门禁 **`394-v040`**；本地构建脚本 **500,796 B** SHA-256 **`3ce503d6630e8847…`**）。**已发布 `v0.4.0-rc.3`（tag 钉在 `01c5f29b`、Release `503713579`）tag 与资产全部未动**（`rc.3` APK 仍是 `388` 构建的 `f9dff3261e8e23f6…`，脚本仍是 `00bf62a2e5276290…`），分发仓 `scriptCommit` 仍为 `26857cb4…`，本轮新构建未上传任何 Release。
> - **真机反馈 ④⑤ 修复批次（已随 `v0.4.0-rc.4` prerelease 发布）**：针对真机实测 `rc.3` 出现的「④ 分页变碎/卡片切断/空白多/页数多」与「⑤ 表单框文字/下拉框变丑、位置不对、边框怪」做根因修复，并全量重跑本地验证（TAP **351/351**、离线 Gradle 12 任务全绿 Core **134**、benchmark **`395-v040`**、clean_build **`396-v040`** `localOk=true`、官方 `verify_release.py` **`397-v040`**、安装树门禁 **`398-v040`**）。本地构建脚本 **501,973 B** SHA-256 `e6369e822e09e6cc…`、本地 APK **20,571,406 B** SHA-256 `5a555b7c2b1bf511…`（均未上传）。已发布 `v0.4.0-rc.3` tag（仍指 `01c5f29b`）与资产、分发仓 `scriptCommit`（`26857cb4…`）全部未动。
> - **`v0.4.0-rc.4` 内部灰度预发布（历史发布记录）**：在「弹窗下次不再弹出 + 弹性超页」之上包含真机反馈 ④⑤ 修复（AcroForm 初始矢量字体绘制透明 `/AP`、`NeedAppearances=false`、表单控件防切与中心归属、弹性 +40% 填充优化）。Release tag `v0.4.0-rc.4` 为本提交 annotated tag；APK 与油猴脚本使用本地干净构建 `396-v040` 的同字节产物（APK 20,571,406 B SHA-256 `5a555b7c2b1bf511…`，脚本 501,973 B SHA-256 `e6369e822e09e6cc…`，内嵌脚本与 APK `raw` 一致）。已同步分发仓 `YDW99/PDF-Blitzkrieg-Userscript`（两次提交固定 `scriptCommit`）。`rc.1`/`rc.2`/`rc.3` tag 与 prerelease 资产未动，主仓 `main` 未动，PR #7 保持 open/unmerged。
> - **`v0.4.0-rc.5` 预发布（历史预发布版本，含携程横向截断修复与四处版本号同步）**：用户实测 `rc.4` 在 `https://www.ctrip.com/` 生成 PDF「不完整、右边被截断」，反推源 `sourceWidth=1070` 并用本机 Chrome 实开携程桌面首页复现根因（内层 App 滚动壳 `l=77, cw=993, sw=1116` 在展开时被钉宽 993 且 `capturePageWidth` 漏识别已展开壳，宽度从展开前的 1193 掉回视口 1070，导致 `1070–1175` 右列被裁）。已修复并补回归测试，**四处版本字段同步改为 `0.4.0-rc.5`（`versionCode=45`）**：App `versionName`/`versionCode`、桥 `JobStore.EXPECTED_SCRIPT_VERSION`、脚本 `package.json`/`package-lock.json` 与 `meta.js @version`、`main.ts SCRIPT_VERSION`（即契约 `meta.scriptVersion`）。Android「应用信息」、App 页脚和油猴列表均直接显示 **`0.4.0-rc.5`**。本地验证：TAP **354/354**、离线 Gradle 12 任务全绿、benchmark **`399`**、clean_build **`400`** `localOk=true`、官方 `verify_release` **`401`**、安装树门禁 **`402`**。本地干净构建 `400` 的 APK/脚本将同字节发布到 `v0.4.0-rc.5` prerelease 并同步分发仓（`rc.1`–`rc.4` 全部不动）。
> - **`v0.4.0-rc.10` 候选（历史本地候选，未发布；`feat/v0.4.0`，记录原文保留）**：针对 rc.9 在「已登录账号 + Edge 浏览器翻译」SonarCloud Issues 实采 PDF 中的保真缺陷：① 可见图标字体文本（Material Symbols Rounded 的 PUA 与 Echoes 字形，均为 `aria-hidden` span）被文本过滤丢弃，导致筛选漏斗/箭头、清除过滤 X、排序下拉箭头、排序方向箭头、严重性图标、刷新图标全部缺失并留下空白药丸；② `aria-hidden` 的 `...` 溢出省略号丢失留下空白药丸；③ 排序只读 `<input>`（Priority）的 AcroForm 外观绘制把 pt 当 px 用导致文字裁顶，同时 widget 矩形被控件自身 `overflow: clip` 收窄为内容框。修复：图标字体文本节点栅格化为 `img://text-icon-*` PNG（含字体预加载/自取与资源预算）、保留可见 aria-hidden 纯标点文本、表单字段改用完整控件框、修正 Android 表单外观像素单位；TAP **367/367**，真实源站复采 23 个图标/3 个省略号/表单框 173×36，模拟 Edge 翻译 DOM 复采一致。版本同步 `0.4.0-rc.10`/`versionCode=50`。流水线：`422` benchmark exit 0（9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`423` clean_build `localOk=true`（113 输入，414,928 ms，APK 20,579,846 B SHA `1cbf47bb…57e3a13`，脚本 543,276 B SHA `7df1a1b1…4b35e1b`，证书同 rc.9 `86ad86e4…227412b`）、`424` verify_release **8/9 PASS**（工具自测 48/48，仅 `protected_117` `changed=0, missing=52`）、`425` 安装树门禁 exit 0。OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15/5/2）。证书与 rc.9 相同可从 rc.9 直接覆盖（versionCode 50>49），从 rc.1–rc.8 升级仍需先卸载。
> - **`v0.4.0-rc.9` 候选（本地验证完成，`feat/v0.4.0`）**：彻底修复 SonarCloud Issues 实采 PDF 缩为 623px 窄条、右侧元数据缺失的语义保真缺陷——`isPageScrollContainer` 同时识别纵向/横向大滚动壳，`expandScrollContainers` 将内层页面滚动壳与大型 `overflow` 裁切祖先壳一并钉宽到完整 scroll extent、放宽高度/overflow 并把偏移的 `scrollLeft`/`scrollTop` 复位，采集后完整恢复；`capturePageWidth` union 全部已钉壳。新增嵌套壳 jsdom 回归测试，TAP **365/365**；版本同步 `0.4.0-rc.9`/`versionCode=49`。真实源站 623×900 复采 `sourceWidth=1280`、1 页高 1258，5 条 issue 与右侧列（`es2015`/`L6696`/`5min effort`/`11 hours ago`）全部进入契约。流水线：`417` benchmark exit 0（9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`419` clean_build `localOk=true`（113 输入，403,589 ms，APK 20,577,598 B SHA `4497deef…e80922b`，脚本 531,954 B SHA `04bd8686…7ed1f73`，证书 `86ad86e4…227412b`）、`420` verify_release **8/9 PASS**（工具自测 48/48，仅 `protected_117` `changed=0, missing=52`）、`421` 安装树门禁 exit 0；`418` 因工具通道中断仅留 userscript 日志（typecheck/test/build exit 0）并保留。OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15/5/2）。新证书与 rc.1–rc.8 均不同，覆盖旧包前先卸载。 经确认已于 2026-12-31 发布：annotated tag **`v0.4.0-rc.9`**（对象 `84a259f93642036697628f58da92b98a93d1d7f2`，钉在提交 `bd558866d2f62ddbee974fd2ea79a31007eb5be1`）与 GitHub prerelease **`v0.4.0-rc.9`**（id `505858605`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.9`，资产 APK 20,577,598 B SHA `4497deef…e80922b` 与 103 B `.sha256` 已从公开链接回读；另附 `Blitzkrieg-Extractor.user.js`（531,954 B，SHA-256 `04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`）与同名 95 B `.sha256`）；分发仓 `scriptCommit` **`eb29ab36065996fd8fadfafdc51e1979024ada40`**、README 提交 **`0a5cef75a20c3819b1115794475132f194b63f87`**（S1/S2 脚本 blob 一致，Raw/jsDelivr 固定提交下载 HTTP 200 且 SHA 一致）；`main` 仍 `3146d21`、PR #7 open/unmerged，`rc.1`–`rc.8` 全部未动。
> - **`v0.4.0-rc.8` 候选（本地完成，待发布确认）**：修复 SonarQube Cloud 实采 PDF 暴露的三类保真缺陷——① `clipPathIsFullRect` 识别动画遗留的全矩形 `clip-path: polygon(...)` / `inset(0)` 为无裁剪，不再误入 complex 位图 fallback（恢复「浏览计划 / 申请试用 / 注册」等深色按钮背景与被 W4/M4 黑屏校验拒绝的装饰）；② `visibleTextParent` 排除关闭 `<details>` 的 `::details-content` 内容（自然可见态只保留展开项），消除 FAQ 全部答案重叠导出；③ 元素可见尺寸阈值 2.5px→0.5px，恢复 2px 高汉堡菜单线。新增 3 项回归测试，TAP **364/364**；版本同步 `0.4.0-rc.8`/`versionCode=48`。流水线：`413` benchmark exit 0（9/9、4/4、4/4、`W2_GO`、A7 `mad255=0.0`）、`414` clean_build `localOk=true`（113 输入，246,075 ms，APK 20,577,198 B SHA `c6e1bfe1…1ee1598d`，脚本 529,616 B SHA `006dfbcb…65c4311`，证书 `9036804b…586ac3c`）、`415` verify_release **8/9 PASS**（工具自测 48/48，仅 `protected_117` `changed=0, missing=52`）、`416` 安装树门禁 exit 0。真实源站 670px 复采验证：按钮深色 rect 恢复、折叠 FAQ 答案不再导出、3 条汉堡线 rect 均出现。OSV 仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15/5/2）。新证书与 rc.1–rc.7 均不同，覆盖旧包前先卸载；经确认已于 2026-12-31 发布：annotated tag **`v0.4.0-rc.8`**（对象 `d77260fe…cdf7ee`，钉在提交 `9bbf69d9b6a358b212f5f8be61c357ddd65fad1c`）与 GitHub prerelease **`v0.4.0-rc.8`**（release id `504897025`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.8`，资产 APK 20,577,198 B SHA `c6e1bfe1…1ee1598d` 与 103 B `.sha256` 已回读）；分发仓 `scriptCommit` **`169b8131fb07c66ba4e06183a2fd31c01af12d30`**、README 提交 **`be08330977f12f7cec167b5759ce07e8d8ffb90a`**（S1/S2 脚本 blob 一致，Raw/jsDelivr 下载一致）；`main` 仍 `3146d21`、PR #7 open/unmerged，`rc.1`–`rc.7` 全部未动。
> - **`v0.4.0-rc.7` 候选（本地完成，待发布确认，`feat/v0.4.0`）**：在 rc.6 基础上继续补强两处保真度——① 多层纯线性渐变（最多 8 层）按每层 `background-clip`（border/padding/content-box）与边框/内边距内缩输出矢量 rect，支持纯色层优化、透明度叠绘与 CSS 底→顶绘制顺序，修复携程「AI行程助手 / 旅游地图」多层渐变卡仍走局部位图 fallback 的问题；② 分页候选池保留软 keep-span 边界，避免密集文本行底边把卡片/模块边界挤出 ±12 候选窗口。版本四字段同步 **`0.4.0-rc.7`（`versionCode=47`）**；TAP **361/361**；真实线上携程采集 `sourceWidth=1193`、2 页、「企业商旅」标题与正文同页、page1 fallback 由 6 降至 4（多层渐变卡改矢量，总 fallback 20→18）。流水线：`407` benchmark（仅因容器缺少 PDFBox 缓存失败，留痕）→ `408` benchmark exit 0、`409` clean_build（缺离线单测运行依赖失败，留痕）→ `410` clean_build `localOk=true`、`411` verify_release **8/9 PASS**（仅 `protected_117` `changed=0, missing=52`）、`412` 安装树门禁 exit 0；OSV 重扫仍披露 4 条 `ws@8.23.1` 开发依赖公告（STR 15 pass + 5 na + 2 fail）。本容器 debug 证书为 `f50f4b917c59cc516e641cd3e6c9c495d7df2d0e65996bde8caac4f654967aa7`（与 rc.1–rc.6 均不同，覆盖旧包前先卸载）；经用户确认已于 2026-12-31 发布：annotated tag **`v0.4.0-rc.7`**（对象 `3ec687af…f2ad8`，钉在提交 `cc26bc201385ccc55bc2a72561bfcba7267c7bad`）与 GitHub prerelease **`v0.4.0-rc.7`**（release id `504810810`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.7`，资产 APK 20,576,554 B SHA `a89be197…656bf03` 与 103 B `.sha256` 已回读）；分发仓 `scriptCommit` **`eb4780bcc345766d8a98026f9f8903c5ca152eda`**、README 提交 **`5670014bfcc940bb7ac8219d1d327ef39b3cb5da`**（S1/S2 脚本 blob 一致，Raw 与 jsDelivr 固定地址下载 HTTP 200 且 SHA 一致）；主仓 `main` 仍为 `3146d21`、PR #7 open/unmerged，`rc.1`–`rc.6` 全部未动。
> - **`v0.4.0-rc.6` 预发布（历史预发布记录，三处定向改善）**：① 透明模块不跨页——`collectCardKeepSpans` 新增 Leg 10（透明标题+正文模块整体原子保护，携程「企业商旅」标题与正文不再被切页）与 Leg 11（独立图片/视频/画布不被拦腰切断）；② 横幅渐变矢量色带——`structured.ts` 将纯 `linear-gradient(...)` 按 `getComputedStyle` stops 精确插值输出为矢量 `rect` 色带，不再走 SVG 克隆位图 fallback（多层/`url()`/radial/repeating/显式 background-size 仍保留原 fallback）；③ 「酒店推荐」仅 3 卡为源站轮播当前帧第 4–6 张 `visibility: hidden` 的忠实采集，不改代码、文档注明。四处版本字段同步 **`0.4.0-rc.6`（`versionCode=46`）**；本地验证 TAP **358/358**、benchmark **`403`**、clean_build **`404`**（`localOk=true`，113 输入）、verify_release **`405`**（8/9 PASS，仅 `protected_117` `changed=0, missing=52`）、安装树门禁 **`406`**（exit 0）；真实线上携程 `sourceWidth=1193`、2 页、「企业商旅」标题与正文同页。本容器 debug 签名证书为 **`327dd143ad3afab3a8fa52ebdc399afedffab40f68763dd9084781f9b7173c7a`**（与 rc.5 的 `ad0db4b0…` 不同，覆盖安装 rc.1–rc.5 旧包前需先卸载）。经用户确认已于 2026-12-31 发布：tag **`v0.4.0-rc.6`**（annotated tag 对象 `ae23247e…6f19`，钉在提交 `43b30250a7e741be052d2bb83c29acda0971d647`）与 GitHub prerelease **`v0.4.0-rc.6`**（release id `504718948`，`https://github.com/YDW99/PDF-Blitzkrieg/releases/tag/v0.4.0-rc.6`，资产 APK 20,575,522 B SHA `8d176332…e76c47` 与 `.sha256` 已回读核对）；分发仓 `scriptCommit` **`6b0b9c3fc83557dbcf9eda8131b3f10412d9c8ee`**、README 提交 **`3153eca53363a25f3a27e28c9e2ec6878281db2d`**；PR #7 保持 open/unmerged，主仓 `main` 仍为 `3146d21`，`rc.1`–`rc.5` 全部未动。
> - **固定准出结论：证据不足，暂不能准出/关单。** PR #7 不合并 `main`（`main` 仍为 `3146d21`）。`G1`（v0.3.34 目标真机 PDF 基线）`NOT_RUN`、`G5`（跨阅读器真机矩阵）`NOT_RUN`、Android 真机 `instrumentation` `NOT_RUN`、`G2`（原始 17 线上样本重跑）`NOT_RUN`（原始证据包不在本机，本地样本全部为 **非原始证据包重跑**）。完整规格见根目录 `SPEC.md`。

### 1. Contract v4 与 Q1–Q8 落地摘要

- **只做 Contract v4（Q6）**：`ContractParser.SUPPORTED_VERSIONS = setOf(4)`；桥 `/v1/health` 返回 `contractVersions:[4]`；脚本 `bridge.ts` 只把含 4 的桥视为健康；`JobStore.EXPECTED_SCRIPT_VERSION = "0.4.0-rc.1"`。整数版本 `1/2/3` 返回 **HTTP 415**（`UNSUPPORTED_CONTRACT_VERSION`、`upgradeRequired=true`、提示升级 App 与脚本），非整数/缺失/字符串/小数版本返回 **400**，无任何 v1/v2/v3 兼容解析分支。
- **模式选择（Q1/Q2/Q8）**：只读 `detectCaptureRisks`（不调用 `getContext`）检测 10 类风险特征 → 弹窗展示语义/视觉完备代价 → 用户自选并写 `meta.risk`；无提示环境 fail-closed（`MODE_PROMPT_REQUIRED`）；选语义必须展示限制（`limitationsPresented=true`）并落 `MODE_SEMANTIC_LIMIT` 账本；语义采集失败默认 fail-closed 不静默降级 article。视觉完备只走受信任栅格面（`TrustedRasterProvider`），无受信任面抛 `TRUSTED_SURFACE_UNAVAILABLE`，**绝不用 SVG 克隆冒充 `U_ref`**。
- **包络与可见态（Q3/Q4）**：默认 `document` 包络（懒加载回顶、`H_cap=20000px`/`pCap=200` 截断并写 `CONTENT_TRUNCATED` 与 `coverageRatio`、动画冻结、sticky 流内、fixed 一份入账；无限页若在采集期间仍在增长也判截断绝不谎报 `complete`），菜单另设 `viewport-sequence`；默认 `visible` 自然可见态（不模拟 hover/click，关闭的 `<details>` 记 `INTERACTION_LIMIT_DOC`），菜单另设 `expand-all`（仅静态展开 `<details>` 并恢复 DOM）。
- **PDF 交互（Q5）与显示列表 v2（W14/W15）**：文本可选可搜（含视觉栅格下 `underlayText`）、http(s) 链接与内部锚点 GoTo 可点、`h1..h6` 标题生成 PDF 书签大纲；显示列表 v2 增加组 `opacity`、`letterSpacing`、`textTransform`、`writingMode`、统一绘制顺序（`.stack` rect/text 层叠一致）。AcroForm 实现 `text`/`checkbox`/`dropdown` 子集（无 `/AA`、无 JS 动作）；密码值绝不导出，radio 组、多选 `select[multiple]`、按钮等记 `UNSUPPORTED_INTERACTION`（带 bbox）。
- **颜色与广色域（Q7）**：锁定 sRGB（`colorSpace != "srgb"` 在 Kotlin 契约层直接拒绝）；广色域记 `WIDE_GAMUT_L2`（M9）L2 账本，ICC/广色域捕获在真机+阅读器验证前不开放。
- **W17 安全基线（P0）**：本地桥默认关闭（`manuallyStopped=true`），仅回环 + token 常量时间比较；Origin 分级 CORS（去掉 `*`；扩展 Origin 精确回显与受限 PNA，普通网页 Origin 无 ACAO/PNA 且预检 403，`null` 预检 403，非法 Origin 403）；方法/路径/ID 白名单；`ErrorSanitizer` 固定错误文案（不泄漏 `error.message`/路径）；`AuditRecordStore` 本地脱敏轮转审计；`PathSafety` 目录/文件名防护；Gradle `lockAllConfigurations()` 全模块锁文件 + OSV 实测治理。

### 1.5 PR #7 审查修复批次摘要（54 条 CodeRabbit 采纳项 + Sonar 处置）

- **P0（4 条全修）**：`#34` `PdfForge`/`PdfWriter` 默认 `linkContext` 为空时含标题/链接/表单仍能完成后处理并清理私有工作目录；`#35` AcroForm `partialName` 在去重前做非法字符（`.`/`:` 等）映射并代理对安全截断 ≤120；`#20` 可信栅格切片入 `resources` 前预检解码字节数 ≤5 MiB（超限先降 JPEG 质量/缩小位图重编码记 `LOSSY_ENCODING`，最低档仍超限则不输出该图、记带 bbox 的 `BUDGET_IMAGE_BYTES` 且 `attestation.status` 非 PASS），保证不触发 App `413`；`#53` `cve_scan.py` 在无 `--repo`/非目录/零可查询依赖时报 `NO_INPUT`、写 `status="FAILED"` 且 `clean* = false` 并非零退出。
- **P1（26 条全修）**：截图期间隐藏脚本自身 UI（`#2`）；展开 `<details>` 后重测宽度（`#12`）；opacity<1 文本合入已入库对象防丢后半段（`#13`）；benchmark 导航 `errorText`/`readyState`/URL 校验失败即抛错（`#24`）与 `stack_ok` 补 `t_lo < r_hi`（`#26`）；审计 `record()` 全链路异常隔离绝不抛出（`#28`）；CORS `Allow-Headers` 与预检白名单同源（含 `X-Blitzkrieg-Client`，`#30`）；书签标题代理对安全截断 300 码元（`#33`）；切片生产端不超 `contentHeight/scale` 且超高历史输入等比缩放不裁底（`#36`）；`main.ts` 不再覆盖生产者 envelope（`#37`）；`sticky` 流内化并恢复（`#38`）；原始视口比例裁剪帧不压缩（`#39`）；滚动卡死 fail-closed `TRUSTED_FRAME_STALLED`、400 帧上限只按实际连续覆盖切页报截断（`#40`）；`viewport-sequence` 每页只画对应帧（`#42`）；fallback 并发预算在 `await` 后原子检查提交（`#44`）；无封面 `<video>` 记 `OPAQUE_REGION` 不判 PASS（`#45`）；W16 测试背景/文本顺序正反例与真实采集 `attestation` 断言（`#46`/`#47`）；underlay 文本去 `|| true` 真实断言（`#48`）；`finish_*` 保留 `contractValidUnderV4Rules` 并补视觉契约 `validate_contract_v4_rules` 校验（`#49`/`#50`）；`cve_scan` npm `dev:true` 归可执行 `build-or-test`（`#54`）与 `--runtime-gavs` 缺失/非法 fail-closed（`#55`）；STR 审计按 `AndroidManifest` 引用解析 `networkSecurityConfig`（`#56`）、布尔优先级括号修正（`#57`）与 SBOM `inventorySha256`/lockfile 哈希实算核验（`#58`）。
- **P2（24 条全修）**：覆盖 `expand-all` `<details>` 恢复（`#1`）、页级跨块 `headings`/`formFields` 各累计 ≤200（`#3`）、`contract-geometry` `PASS` 与 `textBboxCrossings` 联动拒绝（`#4`）、options 拒绝 DEL `0x7f`（`#5`）、`dropdown` 空 `options` 禁非空 `value`（`#6`）、`CONTENT_TRUNCATED` 去双计（`#9`）、链接跳过 >2000 写 summary `LINK_SKIPPED`（`#11`）、Shadow DOM 沿 composed tree 组合宿主 opacity（`#14`）、语义 envelope 如实写 `document`（`#15`）、截断高度外目标与 `goto` 闭包过滤（`#16`）、`visual.ts` 切片遵守 `hCap`（`#17`）、测试独立期望常量（`#18`）、无 token 深链不自动启动桥 `MANUAL_START_REQUIRED`（`#19`）、视觉模式补 `WIDE_GAMUT_L2`（`#21`）、`refLumaStd` 取自参考图 `bb`（`#22`）、`CdpChrome` 初始化失败清理进程与 profile 目录（`#23`）、CDP `call` 整调用墙钟超时（`#25`）、`@scope` 真能力检测 `CSS.supports("at-rule(@scope)")`（`#27`）、UUID `jobId` 审计可关联且保留其他字段脱敏（`#31`）、任务提交拒绝/排队取消恰好一次 `job_settled`（`#32`）、`viewport-sequence` 页数上限 `stopReason="p-cap"`（`#41`）、`FORCED_SPLIT` bbox 落在切点（`#43`）、`engines.node >=22.12.0`（`#51`）、文档子 shell 复现命令修正（`#52`）。
- **SonarCloud 处置**：S8786 `line.text.replace(/\s+$/, "")` → `line.text.trimEnd()`（消除超线性回溯路径，补 5 万空白行与 2000 截断测试）；S2871 `canonicalJson` `.sort()` → 显式码元比较器 `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`（**不用 `localeCompare`**，指纹哈希零漂移并有快照测试）；S3403 `raw === null` → `Object.is(raw, null)`（严格只认取消 `null`，`undefined` 仍 fail-closed `MODE_PROMPT_REQUIRED`）；`fingerprintText` 的 `charCodeAt` **不改**（保持 UTF-16 code unit FNV-1a 口径）；Sonar 其余 48 条维护性注解不采纳。CodeRabbit `#7/#8`（文档竖线转义）、`#10`（推测性像素编码性能优化）、`#29`（400/405 顺序）不采纳。

### 1.6 PR #7 第二轮审查修复批次摘要（已落地于提交 `7e125b4`，保留记录）

- **P0 `#64`（栅格累计预算防 Bridge 413）**：`raster-capture.ts` 在原有单图 ≤5 MiB 之外新增累计 base64 预算 `MAX_RASTER_TOTAL_RESOURCE_BASE64_CHARS = 44 MiB` 与精确序列化 JSON 字节预算 `MAX_RASTER_REQUEST_JSON_BYTES = 46 MiB`（另加 2 MiB 非页面/非资源 JSON 预留，确保 `JSON.stringify(contract)` UTF-8 字节数严格 < Bridge `Limits.REQUEST_BYTES = 50 MiB`，不会触发 `413 REQUEST_TOO_LARGE`）。预算耗尽前不再写入任何切片 loss/资源，直接停止接收后续切片并保留已完整入册的前缀页：`stopReason="budget"`、`finalHeightPx` 与已输出页高度一致、`coverageRatio < 1`、`CONTENT_TRUNCATED` + 文档级 `BUDGET_IMAGE_BYTES` 入账、`FORCED_SPLIT` 只为已输出切片记账、`attestation.status="PARTIAL"`。新增 4.5 MiB/片（6 MiB base64）×12 片回归测试，断言总 base64 与序列化请求均 `< 50 MiB` 且 loss/页/资源一致。
- **P1 `#60`（审计日志同目录 symlink 不跟随）**：`AuditRecordStore.record()` 基于未 `canonicalFile` 解析的 `baseDir.resolve(FILE_NAME/ROTATED_NAME)` 检查 `Files.isSymbolicLink`（覆盖当前文件与轮换目标，轮换前和追加前双检），写文件改用 `Files.newOutputStream(..., LinkOption.NOFOLLOW_LINKS)` 内核 `O_NOFOLLOW` 兜底；发现链接只写固定脱敏 `Log.w` 并跳过本次写入、绝不抛异常，也不跟随修改 `keep.dat`（保留 `#28` 异常隔离与 `#31` UUID `jobId` 逻辑，`readAll` 亦不跟随符号链接）。新增 current / rotated 两位置指向同目录 `keep.dat` 链接测试。
- **P1 `#65`（Shadow DOM 宿主绘制锚点）**：`structured.ts` `anchorsFor()` 沿 composed tree 在 `parentElement == null` 且根为 `ShadowRoot`（`nodeType === 11`）时继续到 `ShadowRoot.host` 向上收集（深度上限 64 防环），保留 `record(out, tn)`；新增宿主 `position/z-index` 与重叠背景正反向顺序测试。
- **P1 `OD-1`（装饰线透明度）**：`PreparedPage.kt` `drawTextDecoration()` 的 `linePaint.alpha` 改为 `(Color.alpha(color) * element.opacity + 0.5f).toInt().coerceIn(0, 255)`，保留独立 `textDecorationColor` RGB；新增 `opacity=0.5` 下 underline / line-through 与字形 `Paint.alpha` 一致、独立色 RGB 保留的 Robolectric 测试（基于 `shadowOf(canvas)` 绘制历史与 Paint 属性，不用 `getPixel`）。
- **P1 SonarCloud `Number.NaN`**：`userscript/src/structured.ts:216` 的 `: NaN` 改为 `: Number.NaN`（`Number.isFinite` 行为不变），第二轮时 bundle 对应行 L3485（当前第三轮 head 中 `Number.NaN` 为 L3486）已为 `const safeTop = span ? Math.floor(span.top) : Number.NaN;`。报告建议 Sonar 状态选 **Confirm**（Will fix）；代码推送后会触发新 SonarCloud 分析，因当前环境未登录 SonarCloud，门禁是否由 B 升 A 以 SonarCloud 页面重分析结果为准（不在后台手动改状态）。
- **P2 五项测试加固（全部落地）**：
  - `#59` `test_bench_helpers.py`：把 `ws.is_closed`、底层 socket `fileno() == -1`、再次调用抛 `RuntimeError` 的断言移入 `try`（`finally` 清理与 `ws.close()` 之前），实测 16/16 通过（证明超时路径自身关闭了连接而非测试清理）。
  - `#61` `AuditRecordStoreTest.kt`：使用 `val job = jobs.await(id, 2_000)!!` 后先 `assertTrue(job.settled.await(2, TimeUnit.SECONDS))` 再断言 `COMPLETE` 与 `audit.readAll()`，消除 `state` 置终态早于 `job_settled` 落盘的偶发竞态。
  - `#62` `PdfForgeInstrumentedTest.kt`：`default-headings.pdf`、`default-links-forms.pdf`、`surrogate-tall.pdf` 三处 `outputStream()` 前补 `file.parentFile?.mkdirs()`，`assembleDebugAndroidTest` 编译通过（设备执行仍 `NOT_RUN`）。
  - `#63` 覆盖 `needsPostProcess` 与 `PdfWriter` 分派：受 ADR-001 限制（Robolectric `PdfDocument` 不能 `startPage`，严禁新增 `@Ignore` 或移除 ADR-001 白名单），把 `PdfForge` 的 `needsPostProcess` 判定抽为 `contractNeedsPostProcess()`、`PdfWriter` 的链接→大纲/表单后处理分派原样抽为同文件 `executePostProcessStage()` 供生产代码与新单测共用同一真源。新单测用默认 `GenerationOptions()`（`linkContext=null`、`temporaryDirectory=null`）驱动这条真实分派并核对 Desktop PDFBox 回读（纯书签 outline 写入；链接+书签+表单三类全部生效），另断言纯段落 `needsPostProcess=false`；`PdfForge.generate()` 公开入口的默认选项端到端用例保留在 `PdfForgeInstrumentedTest`（含 `mkdirs` 修复，设备执行 `NOT_RUN`）。
  - `#66` `v040-review-fixes.test.mjs`：存储初始 `layoutMode: "structured"` 跑 `wfSem` 断言 `captureMode === "semantic"`、`layout === "structured"` 与结构化 `<details>` 展开/恢复时序；随后切 `"article"` 跑 `wfArticle` 断言 `captureMode === "article"` 与文章路径 `<details>` 开关时序，不再两条都走 article。

### 1.7 PR #7 第三轮审查修复批次摘要（12 项采纳全修）

- **P0 `#71`（预算截断后清理悬空 `goto`）**：`raster-capture.ts` 切片循环结束后按**实际保留 `pages`** 收集 `destinations` ID 集合，过滤 `goto` 目标不在集合内的链接（保留目标仍存在的 `goto`），对被移除链接写带 bbox、`mechanism="M12"` 的 `LINK_SKIPPED`（前 200 明细 + 溢出汇总），写入在 `finalizeLosses` 与内容指纹之前完成。跨预算截断测试断言保留前缀页、保留目标 goto 保留、悬空 goto 移除且 `LINK_SKIPPED` 记账一致（满足 Android `validateLinksAndDestinations` 闭包，不再抛 `Missing structured link destination`）。
- **P1 `#73`（`formFields`/`headings` JSON 纳入预算）**：`structured.ts` 构建 `pageBlocks` 时把 `headings` 与 `formFields` 的精确 UTF-8 JSON 字节计入 `MAX_STRUCTURED_JSON_BYTES`（6 MiB）与整体 Bridge 请求预算（在已计 `elements`/`links`/`resources` 后扣减，并预留 2 MiB 非页面开销），按确定顺序保留能放下的字段，裁剪部分记 `PAGE_BUDGET_REACHED`（各 loss `count` 之和与实际省略字段数严格相等）+ warning，`attestation` 为 `PARTIAL`。测试用 70 个满 200 选项 dropdown（表单 JSON >6 MiB）验证 `count` 精确匹配、保留字段 `value`/`options`/名字唯一性有效且请求 JSON `< 50 MiB`。
- **P1 SonarCloud `javascript:S1226`**：`extractor.ts` `extractDocument` 默认参数可选链改为可选参数 `sourceUrlInput?: string` + 函数体 `const sourceUrl`（仅 `undefined` 取 `document.location.href`，显式 `""` 仍为 `""`）。重生成 bundle **L809** 为 `function extractDocument(document2, sourceUrlInput, options)`，不再出现 `((_a) => (_a = document2.location)...)()`。建议 Sonar 状态 **Confirm**；门禁是否由 B 回 A 以 SonarCloud 重分析页面为准（本环境未登录 SonarCloud，不宣称外部已确认）。
- **P2 `#68` / `#72`（`FORCED_SPLIT` 漏记修复）**：`#68` 删除 `countCutSpans(end) > 0` 时清 `forced=false` 的代码（`forcedCuts` 与 `linesCut` 分别支撑 `FORCED_SPLIT` 与 `PROTECTED_SPAN_CUT`）；`#72` `rebalanceWithPrevious` 改为 `softCut(bestCut).cuts` 更新前一片标记（安全切点仍 false）。报告两组示例输入均断言 `forcedCuts` 命中，并断言安全切点不误报。
- **P2 `#70`（`JobStore` 取消/调度拒绝竞态）**：`submit()` catch 进入 `synchronized(job)`，清理资源后仅 `!job.terminal` 时置 `FAILED` 并审计/发信号；已并发 `cancel()` 结算 `CANCELLED` 时不覆盖状态/原因、不重复 `job_settled`。新增确定性测试（`execute` 阻塞 → 并发 `cancel` → 放行抛 `RejectedExecutionException`）断言终态 `CANCELLED`、恰好 1 条 `job_settled` 且后续任务可提交。
- **P2 `#67`（`AppUiTest` 深链假通过）**：`MainActivity` 增加 `@Volatile handledIntentSeq`（`handleIntent` `finally` 自增，无生产分支逻辑）；`tokenlessDeepLinkDoesNotAutoStartManuallyStoppedBridge`（未误改 L165 弹窗测试）去掉 `Thread.sleep(1_500)`，改为 5s 有界等待计数前进 + `waitForIdleSync()` 后断言桥未启动/token 未变。`:app:assembleDebugAndroidTest` 编译通过（真机执行 `NOT_RUN`）。
- **P2 `#69`（CDP 发送剩余超时）**：`cdp_ws.py` 发送前按 `deadline - monotonic()` 设置 socket 超时，发送超时关闭连接并抛含 `method` 的 `TimeoutError`（`finally` 恢复原超时）；对端不读阻塞测试 `test_bench_helpers.py` **17/17** 通过。
- **P2 `#74`（`planVisualSlices` 1px 截断）**：`truncated` 改为 `effectiveHeight < height || top < effectiveHeight - 1`；`(400, 1001, ..., 1000)` 返回 `true`，`height <= hCap` 不误报。
- **P2 `#75` / `#76`（扫描证据哈希绑定）**：`cve_scan.py` 一次读取 lockfile bytes 同时用于解析与 `lockFileSha256`（测试模拟 OSV 阶段改盘，报告哈希仍对应扫描 bytes）；新增 `runtimeGavsSha256`（`--runtime-gavs` 原始 bytes 哈希）与 `security_audit.py` 的 `check_runtime_gavs_source_hash`（相对路径按 `repo` 解析并校验当前文件哈希，保留原谓词名收紧判定，补篡改负例）。runtime GAV 清单落为仓库内 `benchmark/v040/results/runtime-gavs.json`（50 个，由 Gradle `resolutionResult` 导出；自第六轮 `#125` 起统一用 `python3 verifier/tool/export_runtime_gavs.py --repo /workspace --out benchmark/v040/results/runtime-gavs.json` 重生成，详见 `verifier/README.md`），`cve-scan.json`/`dependency-inventory.json`/`security-audit.json` 经本轮真实 OSV 重扫与 STR 审计刷新（`cleanRuntime=true`、`cleanExecutableScopes=true`，工具自测 **38** 项全过）。
- **P2 `OD-2`（LNA 文档矛盾）**：`docs/支持矩阵与LNA.md` L45 改为默认 fail-closed、仅显式 `allowArticleFallbackOnError: true` 才降级 `article` 并记 `MODE_FALLBACK_EXPLICIT`/告警，全文无残留“降级正文重排”。
### 1.8 PR #7 第四轮审查修复批次摘要（CodeRabbit 17 项全采纳 + Sonar 3 项处置）

- **P0 `#77`（栅格 underlay 执行合同元素/文本预算）**：`raster-capture.ts` 新增 `applyRasterUnderlayBudget` 与常量 `4000`（每页元素，含栅格 image 预留 1 席）/ `30000`（跨页累计布局元素，含栅格 image）/ `600000`（累计 UTF-16 文本字符，`text.length`）；按 `overlayTexts` 确定顺序保留，超限文本省略并单独累计，切片确认接收后才并入跨页计数（预算整片截断不重复计），写 `PAGE_BUDGET_REACHED`（`count` 严格等于实际省略文本条数）+ warning，`attestation.status` 置 `PARTIAL`（不省略栅格图腾位）。覆盖 4000+1 栅格全链路 DOM 测试（页元素恰 4000）与 30000/600000 纯函数边界单测。
- **P0 `#82`（预算停止后无悬空 fallback `ref`）**：`structured.ts` worker 循环结束后将所有未启动任务（索引 `cursor..fallbackTasks.length-1`）的 `ref` 全部加入 `failedRefs`；`domOrdered` 过滤同时要求 image `ref` 有后端（`failedRefs` 不含且在 `resources` 或待加载 `images` 中，绝不误删待加载普通图片）。`PAGE_BUDGET_REACHED`（`local fallback images skipped`）计数与实际因 44 MiB 预算未产资源的图片数守恒。用 16 个 6 Mi 字符 fallback（4 worker 下预算触发时至少 5 个未启动任务）断言全部输出 image `ref` 均存在于 `resources`、loss `count = N - committed` 且 `attestation=PARTIAL`。
- **P1 `#79`（固定层扫描无 3000 截断）**：`raster-capture.ts` 去掉 `.slice(0, 3000)`，流式完整遍历 `document.querySelectorAll("*")` 并每 64 项检查 `shouldCancel`；补 3200 普通元素之后 fixed/sticky 仍转换并在结束后恢复、以及扫描期取消抛 `CANCELLED` 测试。
- **P1 `#83`（最终 POST 前按含普通图片的请求体复算预算）**：`main.ts` 新增导出 `enforceFinalRequestBudget`（`FINAL_REQUEST_SAFE_BYTES = 48 MiB`），在 `generate()` 序列化 `JSON.stringify(extracted.contract)` 前执行：若实际 UTF-8 字节达到阈值，按确定顺序（最后一页/最后一个 layout block 往前，先 `formFields` 后 `headings`，尾部 `pop` 并用精确字节差记账、批量复核实际 JSON 大小防共享引用偏差）裁剪到 `< 48 MiB`，追加 `PAGE_BUDGET_REACHED`（`count` 等于实际移除字段数）、`attestation.status = "PARTIAL"` 与 warning；`JSON.stringify` 在裁剪后现算发送。补“44 MiB 图片 + 超量 dropdown 表单/标题”走 `loadImages()` + `generate()` 的集成测试（POST body `< 48 MiB` 且 `< 50 MiB`、裁剪数与 loss 精确相等、保留字段合法）。
- **P1 `#86` / `#88`（npm 锁哈希与清单绑定锁内容）**：`cve_scan.py` `collect_dependencies()` 对每个存在的 npm 锁文件（`userscript/package-lock.json`、根 `package-lock.json`、`benchmark/package-lock.json`）只读一次 bytes 解析并算 SHA-256，报告新增 `npmLockFiles` 与 `npmLockFileSha256`（保留 `lockFileSha256` 为 Gradle map 以维持键集语义）；`dependency-inventory.json` 记录生成时的 `lockFileSha256`、`npmLockFileSha256` 与 `npmLockFiles`。`security_audit.py` 的 `lock_hashes_match_now` 同时核对当前磁盘 Gradle 与 npm 锁文件哈希（接入原 `scanMatchesCurrentLockfileHashes` 等谓词），`check_sbom_inventory(..., lock_file_hashes, npm_lock_file_hashes)` 强校验清单记录的生成时锁哈希与扫描报告逐项相等（名称相同哈希不同必失败，缺字段 fail-closed）。补 npm 锁在 OSV 阶段改盘、扫后改 npm 锁字节（依赖不变）、仅替换锁内容保持文件名与旧清单不变、同名异哈希等负例（`test_cve_security.py` 由 20 增至 **23** 项）。
- **P1 `#89`（合法长表单标签不被 `take(200)` 截断）**：`PdfSemanticPostProcessor.kt` 改为 `if (f.label.isNotBlank()) field.alternateFieldName = f.label`（合同已校验 ≤500 UTF-16 单行）。补 Robolectric + 独立桌面 PDFBox 2.0.31 回读测试：350、498、`"a".repeat(199)+"😀"`（201 码元）与 `"a".repeat(199)+"😀"+"b".repeat(299)`（恰好 500 码元，emoji 横跨原 200 截断点）全部逐字符相等且无孤立代理项。
- **P1 `#92`（`select[multiple]` 不丢多选值）**：`collectLayoutFormFields` 在 SELECT 分支开头检测 `sel.multiple` 并归入 `unsupported`（含 bbox），保留视觉外观记 `UNSUPPORTED_INTERACTION`，不产出单值 dropdown；单选 `<select>` 原路径不变。补单元 + 端到端 loss 断言。
- **P2 `#78` / `OD-3`（测试与并发审计确定性）**：`JobStoreTest.kt` 的 `allowReject.await(3, SECONDS)` 改为无超时 `allowReject.await()`（`finally` 保证 `countDown()` 释放）；`JobStore.run()` 起始的 `job.terminal` 检查、取消检查与 `job.state = State.RUNNING` 整体放入 `synchronized(job)`（与 `cancel()` 的 `QUEUED` 检查/结算互斥，`synchronized` 可重入）。补 30 轮双线程闸口同时起跑 `run` 与 `cancel` 的交错测试：每轮终态均为 `CANCELLED`、恰好 1 条 `job_settled` 且审计 `state` 等于最终 `CANCELLED`。
- **P2 `#80` / `#81` / `#84`**：
  - `#80` `raster-capture.ts` 与 `structured.ts` 表单域先求 `[x, x+width)` 与 `[0, cssWidth)`/`[0, width)` 水平交集，交集为空（`ix1 <= ix0`）则省略并记独立 `PAGE_BUDGET_REACHED`（原因标明水平越界，`count` 精确），非空输出交集几何（宽高 ≥0.5 且不越界），不再钳出 `x=399,width=1`。
  - `#81` `planStructuredSlices` `retreat` 后改为 `forced = softCut(retreat).cuts`；补报告原例断言 `forcedCuts` 含 `400`，以及安全 retreat 到 `430` 不误记 `forcedCut` 的用例。
  - `#84` 新增导出 `ownerSliceIndexInSlices`（半开区间 `[slice.top, nextSlice.top)`），标题与表单统一先定唯一归属 slice 再算局部坐标（保留局部钳制）；补 `[0,500)`/`[500,1000)` 下 `499.8` 归 0、`500` 归 1 单测，以及跨真实切片密集点阵全部只出现在唯一属主页的 DOM 集成测试。
- **P2 `#85` / `#87` / `#90` / `#91`**：
  - `#85` `verifier/README.md` 示例导出路径改为仓库内 `benchmark/v040/results/runtime-gavs.json`（与 `--runtime-gavs` 同一文件），并写明按 `runtimeGavsSource`/`runtimeGavsSha256` 校验规则。
  - `#87` `cve_scan.py` 相对 `--runtime-gavs` 一律按 `repo` 解析（去掉 cwd 优先，与 `security_audit.py` 一致），`runtimeGavsSource` 记录规范化后路径（位于 repo 内写 repo 相对路径，否则写绝对路径）；补 cwd 与 repo 同名文件内容冲突测试与 `../` 仓外绝对路径记录测试。
  - `#90` `README.md` 原 L89 残留的旧哈希 `9eb6be65…` 更新为本轮新构建真实 SHA-256（保留已发布 `rc.2` 快照 `99b7e199…` 历史说明）。
  - `#91` `defaultNotifyLimitations` 面板设置稳定 `id="pdf-blitzkrieg-limitations"`（重复调用先移除旧面板避免重复 id，保留 `data-blitzkrieg-limitations="1"`），并把 `#pdf-blitzkrieg-limitations` 加入 `visual.ts`（`OWN_UI`）、`structured.ts`（`OWN_UI`）、`raster-capture.ts`（`OWN_UI_SELECTOR`）以及 `readiness.ts`/`appendShadowOrNodeText`；补 `html` 设 `background-image` + `alert` 被拦截/桩替回归（面板创建在 `documentElement`、匹配 `OWN_UI`、不被 `visibleTextParent` 或结构化背景采集捕获）。
- **Sonar S-2 / S-3（Confirm + 已改代码）**：S-2 `base64DecodedByteLength` 用 `codePointAt(i) ?? 0`（ASCII 空白与 `=` 计数完全一致，补含代理对对照测试）；S-3 `cleanupPostProcessWorkDirectory` 用 `java.nio.file.Files.delete(child.toPath())` / `Files.delete(canonical.toPath())`（保留 `isSymbolicLink` 跳过与 best-effort `catch (_: Throwable)`，`".delete()"` 等 STR 谓词不受影响，`security_audit.py` 实测 `failCount=0`）。

### 1.9 PR #7 第五轮审查修复批次摘要（19 项采纳 + `#99` 按建议暂缓）

- **P0 `#108`（栅格未来切片栅格槽预留）**：`raster-capture.ts` `applyRasterUnderlayBudget` 新增 `futureRasterReserve` 参数与 `emitRaster` 返回值：为后续每个规划切片预留 1 个栅格元素槽位；当全局 30,000 元素预算连当前栅格槽都放不下时返回 `emitRaster=false`，主循环据此**同时省略该切片的栅格 image 元素与 `resources` 条目**并累计 `rasterElementBudgetOmitted`（写 `PAGE_BUDGET_REACHED`、warning、`attestation=PARTIAL`），保证任何情况下累计布局元素 `≤30,000`、单页 `≤4,000`，绝不出现 30,001。测试覆盖 29,991+9 余量边界、30,000 满预算及 12 切片 ×4,000 候选跨预算守恒模拟。
- **P1（7 项）**：
  - `#100`（书签孤立 UTF-16 代理项）：`PdfSemanticPostProcessor` 新增 `sanitizePdfTextSurrogates`（孤立高/低代理项替换为 U+FFFD、合法代理对原样保留），`ExpectedOutline` 记录写入后 `item.title` 读回值，保证 `verify()` 回读比对与磁盘 PDF 字符串一致；补 `\uD800`、`\uDC00`、中段孤立代理项及 `298/299` 字符边界 emoji、150 个 emoji（恰 300 码元）、含代理项子书签的桌面 PDFBox 回读测试（内部 `verify` 通过且桌面读取相等）。
  - `#104`（UTP 宿主插件范围与披露策略）：按报告**策略 B（明确保留排除 + 如实标注残余风险并修正措辞）**实施——`metadata-or-internal-tooling` 仍不纳入 `--fail-on-executable-vuln` 硬门禁（不造成现有门禁误红），但在 `cve_scan.py` docstring、`--fail-on-executable-vuln` help、`cve-scan.json` 新增 `excludedResidualRisk` 对象（`includedInExecutableGate=false`、`packagedIntoApk=false`、`mayExecuteOnHostInUtpTasks=true`，并区分统计 `_internal*` 配置残余与纯 `*DependenciesMetadata` 残余）、`security_audit.py` SD-10/A06 notes 与 `SPEC.md` §9.3 中明确写明：这些项不打入 APK、不在 JVM 单测/App 类路径，但 `_internal-*`（尤其 `_internal-unified-test-platform-*`）会解析在仪器测试宿主进程加载执行的 UTP host plugins，属于**明确排除出可执行门禁的宿主可执行残余风险**，删除原“从不加载执行 / never loaded as classes”不准确表述。STR `osvCleanExecutableScopes`/`executableScopeCveZero` 谓词同时核验 `excludedResidualRisk` 披露字段存在且准确。
  - `#105`（清单绑定 runtime GAV 哈希）：`dependency-inventory.json` 新增 `runtimeGavsSha256` 与 `runtimeGavsSource`；`check_sbom_inventory(..., runtime_gavs_sha256=...)` 要求与当前扫描报告完全一致（缺字段/不同哈希失败），A08 `sbomInventoryPresentWithHash` 接入该校验及 `check_runtime_gavs_source_hash`；补“只改 `runtime-gavs.json` 不重生成清单”负例。
  - `#106`（新增锁文件不可绕过）：抽出 `cve_scan.discover_lockfiles(repo)` 供扫描与审计共用；`lock_hashes_match_now` 先比较当前磁盘 Gradle 与 npm 锁文件**集合**（与 `gradleLockFiles`/`npmLockFiles`/哈希 map 键集双向相等）再比哈希；`npm_integrity_ok` 同步校验集合。补“先通过、再加根 `package-lock.json` 或新模块 `gradle.lockfile` → 必须失败”回归。
  - `#107`（最终预算计入 loss 账本开销）：`main.ts` `enforceFinalRequestBudget` 在循环中先按精确字节差裁剪、随后写入（幂等替换自身先前 loss 项）`PAGE_BUDGET_REACHED` loss 与 `attestation=PARTIAL`，再对**含全部 loss/attestation 修改的完整 `JSON.stringify`** 重测 UTF-8 字节，直至严格 `< maxBytes`；`bytesAfter` 取最终实测字节；若全部标题/表单裁光仍放不下则抛 `REQUEST_BUDGET_EXCEEDED`（位于 `generate()` POST `try` 块之前，绝不发送请求）。`#103` 测试同步改为独立 `Buffer.byteLength` 断言并校准预算，新增“49 MiB 不可裁资源触发拒绝且 POST 次数为 0”集成测试。
  - `#111`（Shadow DOM 文本截断账本）：`collectOpenShadowText` 达到单 shadow root 2,000 文本节点上限后继续带取消检查遍历统计剩余非空文本节点数；同时统计 `!laid.complete` 与 `truncateUtf16` 超长行截断次数，经纯函数 `shadowTextBudgetLedgerEntries` 写入对应 `PAGE_BUDGET_REACHED`（`count` 精确）与 warnings，`attestation` 因 `finalLosses` 非空降为 `PARTIAL`。补 >2000 节点（2010 个→精确省略 10 个）、超长单行（2100→2000 字符）DOM 测试与覆盖 `complete=false` 计数路径的账本单测。
  - `#112`（clean-build 输入清单含锁文件）：`fingerprint.py` `EXACT_FILES` 加入 `app`/`core`/`bridge`/`benchmark/runner`/`benchmark/inspector` 五个 `gradle.lockfile`，输入清单由 105 增至 **{INPC}** 个文件；历史 `362-v040-clean-build-result.json` 等旧证据未改。`test_tool.py` 补“仅改锁文件 → manifest/diff 不等”回归（`test_tool.py` 19 项）。
- **P2（11 项）**：
  - `#93` 截图期间 OWN_UI 只在 `withOwnUiHidden(() => provider.captureViewport(...))` 内通过 `<style>` 与临时内联 `display:none!important` 隐藏，截图结束立即恢复（含帧间 `sleepMs` 等待、解码与编码阶段），取消按钮在两次截图之间保持可见可点，`finally` 兜底移除样式。
  - `#94` fixed → absolute 转换查找最近 `position != static` 或 transform/filter/perspective/contain/will-change 包含块祖先，把文档坐标换算到其 **padding box**（扣除 `borderLeftWidth`/`borderTopWidth`），写入实测 `width`/`height` 并设 `right`/`bottom: auto`，完整保存/恢复 7 个内联属性（含优先级）；补偏移 `200px` + 边框 `4px` relative 祖先（换算后 `left=36px`）回归。
  - `#95` `bench_common.validate_contract_v4_rules` 的 `resources` 仅在键缺失或 `None` 时默认 `{}`，显式 `[]`/`""`/`False`/`0` 判 `"resources must be an object"`（补正反例）。
  - `#96` `validate_contract_v4_rules` 保留每页 200 上限，同时累计全合同 headings/formFields 并按 `2,000` 拒绝（2 页×200 合法、10 页×200=2000 合法、11 页×200=2200 失败负例）。
  - `#97` `test_bench_helpers.py` 半帧停滞与 EOF 两个测试服务端线程不再 `except: pass` 吞异常：用 `server_errors` 列表与 `partial_sent` 事件，主线程断言服务端已真正发出目标字节且无异常、线程已退出（`test_bench_helpers.py` 19 项）。
  - `#98` `concurrentRunStartAndCancelInterleavingSettlesCancelledOnceWithMatchingAudit` 注入 `nonFiringScheduler()`（覆盖 `schedule` 返回不自动触发的 `ScheduledFuture`），消除 10s 真实 watchdog 抢占；保留有限 `join`/`await` 检测死锁。
  - `OD/#99` 按报告建议**不改生产代码**，在测试注明 30 轮闸口交错非确定性、列为后续测试债。
  - `#101` sticky → `relative` 时若计算 `z-index` 为 `auto` 临时设 `z-index:0`（保留层叠上下文），显式 `z-index` 不覆盖；补 z-index 层叠与恢复断言。
  - `#102` sticky 转换同时保存并清空 `top/right/bottom/left` 为 `auto`（含 `!important` 优先级），避免 relative 偏移规则二次位移，finally 全部恢复；补 `left:24px`/`right:8px`/`bottom:12px` 回归。
  - `#109` 栅格标题/表单改用 `ownerSliceIndexInSlices` 半开区间预先确定唯一归属切片（`headingOwnerSlice`/`formOwnerSlice`），`[0,500)`/`[500,1000)` 边界点阵各只输出一次。
  - `#110` `collectLayoutFormFields` 内 `visibleTextParent(el, view, { ignoreAriaHidden: Boolean(options.ignoreAriaHidden) })`，`structured.ts` 传入计算后的 `ignoreAriaHidden`（与文本/链接同源）；补显式选项单测、默认排除不变及真实 `ariaTrap` DOM 下表单字段不再遗漏的集成测试。

### 1.10 PR #7 第六轮审查修复批次摘要（21 项采纳 + `#130` 暂缓 + `#113`/`#117` 已解决）

- **范围与基线**：第六轮报告针对 head `349ffa0` 新增 24 条 CodeRabbit 评论：2 条（`#113` 内置脚本 Shadow 截断账本、`#117` 301 码元标题 299 期望）在基线 `349ffa0` 已解决（内置 raw 脚本已随本轮重建并核对一致）；**采纳修复 21 项**（P1 9 项：`#114`/`#118`/`#119`/`#122`/`#125`/`#127`/`#128`/`#129`/`#131`；P2 12 项：`#115`/`#116`/`#120`/`#121`/`#123`/`#124`/`#126`/`#132`/`#133`/`#134`/`#135`/`#136`）；**`#130` 按报告建议暂缓**（`captureVisualDocument` 的 visual-clone 包络元数据写死请求策略，但产品流程只走 visual-complete / structured / article，不进入该入口，列为后续清理债，本轮不改）。基线 `349ffa0` 上 SonarCloud Check `163010044093`、CodeRabbit Check `163013054792`、license-gate、submit-gradle 均已 `success`；本轮新提交的检查状态以 GitHub/SonarCloud 最新结果为准。
- **三项 Heavy lift（单独设计 + 专项测试）**：
  - `#114` `viewport-sequence` 固定层链接逐页可点、流内链接不重复：识别自身或祖先 `position:fixed` 的锚点；每帧截图后仍在该帧滚动位置时用 `collectStructuredLinks(..., { linkFilter: isFixedAnchor })` 收集该帧固定链接，普通链接收集传 `linkFilter: a => !isFixedAnchor(a)`；每页按其 `sliceFrameMap[i]` 对应切片局部调用 `layoutStructuredLinks` 映射到页内坐标，`goto` 目标 destination 全局去重改 ID 后并入该页 `links`/`destinations`。测试：3 帧 `vpHeight=300,height=900` 下 3 页各含 `https://fixed.test/menu` 可点链接，`https://flow.test/a` 全部页合计恰出现 1 次。
  - `#122`/`#123`/`#136` 嵌套开放 Shadow DOM 递归与裸文本上下文：`collectOpenShadowText` 改为共享 `shadowTextCollected` 去重递归遍历开放 shadow root（深度上限 32 防环），`TreeWalker` 同时走元素与文本节点以发现嵌套 shadow host；保留各 shadow root 独立 2,000 文本节点配额与截断账本（兼容第五轮 2010→10 测试，超 cap 仍继续遍历子元素内嵌套 shadow）；直接属于 `ShadowRoot` 的裸文本节点（`parentElement===null`）以宿主元素作为上下文传入 `textNodeLines` 新增的 `contextElement`（`textNodeLines` 内部所有 `node.parentElement` 样式/裁剪引用统一改用 `contextEl`）；Shadow 路径 `letter-spacing` 超 `[-100,100]` 按主路径同一 `UNSUPPORTED_TEXT`（M8，含 bbox 与 `letter-spacing <x>px clamped to <y>px contract bound` 原因）记 loss。测试覆盖外层 shadow、嵌套内层 shadow 文本不丢不重、宿主直接裸文本经宿主上下文输出且 `letter-spacing:150px` 产生 `UNSUPPORTED_TEXT` loss 与 `PARTIAL`。
  - `#127` 可编辑文本控件旧值与 chrome 分离（不统一填白）：`raster-capture.ts` 在 `withOwnUiHidden`（仅截图窗口）内对 `text/search/email/url/tel/number` 输入框与 `textarea`（排除 `OWN_UI`）临时设置 `color: transparent !important` 与 `-webkit-text-fill-color: transparent !important`（同时保存并在 `finally` 恢复原内联值与 `!important` 优先级，DOM `value` 全程不动），截图栅格保留控件真实非白背景色/边框/圆角等 chrome 但不含旧值文字；AcroForm 文本字段由查看器/PDFBox 外观绘制新值，编辑后不会新旧叠加。`collectLayoutFormFields` 返回值附带 `textFieldElements` 引用（与 `fieldType==="text"` 项一一对应）。测试：深色 `#2b3a55` 背景白字 input 在截图回调中 computed color 为透明、`backgroundColor` 仍为 `rgb(43, 58, 85)`、值不变，截图后颜色与优先级恢复；Kotlin 侧用桌面 PDFBox 渲染在预绘非白米色背景上的字段，断言编辑后新值墨迹像素可见且背景保留非白底色。
- **P1 其余采纳项**：
  - `#118` `SPEC.md` 浏览器回归条已明确 `364`/`365` 是上一轮源码 `28317d6` 的历史凭证，第四/五/六轮均未重跑，与 `README.md` 和 `docs/发布检查.md` 同口径。
  - `#119`/`#120`/`#134` fixed→absolute 几何 helper（合并三项缺陷）：临时 `transform:none` 测未变换 border-box 尺寸（`offsetWidth/Height` 优先）并立即恢复原 transform；按原 `box-sizing`（`content-box` 扣 padding/border）写 CSS `width/height`；保留原 transform 以三点探针 `(0,0)/(100,0)/(0,100)` 拟合 `getBoundingClientRect().left/top` 关于 `left/top` 的仿射矩阵并求逆解出绝对 `left/top`（同时抵消自身 transform 二次位移与包含块 CTM 缩放/平移，退化矩阵回退原 padding-box 公式），保存/恢复含 `transform` 的 8 个内联属性与优先级。
  - `#125` 新增可执行脚本 `verifier/tool/export_runtime_gavs.py`：通过临时 init script 注册 `exportRuntimeGavs` 任务，读取 5 个模块 `debugRuntimeClasspath`/`releaseRuntimeClasspath` 的 `resolutionResult.allComponents.moduleVersion`，排序去重原子写 `benchmark/v040/results/runtime-gavs.json`（默认 `--offline`，不修改 `build.gradle.kts`、不新增仓库）；`verifier/README.md` 给出确切命令并写明任何 `build.gradle.kts`/`gradle.lockfile` 依赖变化后必须重跑导出与 `cve_scan.py`/`security_audit.py`（清单绑定 `runtimeGavsSha256`）；根 `README.md` 同步指向该脚本。本轮实测导出 **50** 个 runtime GAV（与原清单集合完全一致）。
  - `#128` 截图 provider 超时/取消竞速：新增 `RasterCaptureOptions.captureFrameTimeoutMs`（默认 60,000ms）；`captureFrameWithDeadline` 在 `withOwnUiHidden` **内部**用 20ms `setInterval` 同时竞速 `shouldCancel`（reject `CANCELLED`）与截止时间（reject `TRUSTED_FRAME_TIMEOUT` 固定码），超时也立即触发 `withOwnUiHidden` 的 `finally` 恢复 UI 与文本控件样式，外层 `finally` 恢复 fixed/sticky/`<details>` 与滚动；迟到 resolve 被已 settle 的 Promise 忽略。测试覆盖 provider 永不 resolve 超时与截图中途取消两条路径（按钮可见、无 `hide-ui`/`freeze` 残留、fixed 恢复）。
  - `#129` `planStructuredSlices` 切点统计循环改为遍历全部输出切片（`i < slices.length`）：被 `maxPages` 截断的最后一页切点 `y < sourceHeight - 0.5` 且 `sliceForcedFlags[i]` 时同样记入 `forcedCuts` 与 `linesCut`（`planStructuredSlices(1000,500,[],1,[{top:0,bottom:900}])` 返回 `y=500` 且 `linesCut=1`），完整输出的最终自然边界（`==sourceHeight`）不记切分。
  - `#131` `fingerprint.py` `EXACT_FILES` 增加 `userscript/package-lock.json` 与 `userscript/node_modules/.package-lock.json`（`clean_build.py` 完整复制 `node_modules` 到隔离工作区且不运行 `npm ci` 改写隐藏锁，因此两份文件在 repo 与 ws 都存在并双向哈希绑定，输入数由 110 变为 **112**）；新增 `check_node_modules_lock_consistency(repo)` 校验 npm ci 隐藏锁中每个非 link、非可选 `node_modules/` 包的 version（及 integrity）与 `package-lock.json` 一致，接入 `test_tool.py` 单测并由 `verify_release` 的 `verifier_tool_self_tests` 门禁实测执行（负例覆盖版本篡改、仅改两份锁文件分别改变 `inputManifest`）。未改冻结的 `clean_build.py` 或历史 `376`/`379` 报告。
- **P2 其余采纳项**：
  - `#115` 捕获进入前保存 `view.scrollX/scrollY`，最外层 `finally` 恢复 `view.scrollTo(origScrollX, origScrollY)`（内部回顶/切页逻辑不变）。
  - `#116` `PdfSemanticPostProcessor` 为每个 `PDAnnotationWidget` 设 `widget.isPrinted = true`，并在内部 `verify()` 回读断言 `isPrinted`（缺标志抛 `IOException`）；桌面 PDFBox 测试验证修改字段值后 `isPrinted` 持久保留且外观墨迹可见。
  - `#121` `collectLayoutFormFields` 先用原始 `left`/`left+width` 与 `[0, canvasWidth)` 求交集，空交集省略并写 `unsupported`（上层写 `UNSUPPORTED_INTERACTION` loss，bbox 安全非负），部分可见只输出交集矩形 `x`/`width`（不再先钳 `left=0` 保留原宽）。
  - `#124` `v040-round5-fixes.test.mjs` 删除 `|| true`，直接断言 `totalRasterEmitted === SLICES`（12/12），保留每片 ≤4,000、累计 ≤30,000 与守恒检查。
  - `#126` `JobStoreTest` 交错测试生成器删除 3 秒 wall-clock 自退，改为 `while (!task.cancellation.isCancelled) Thread.yield()` 仅在真实取消后退出；有限等待只保留在线程 `join()/await()`，外层加 `try/finally` 保证任何失败路径都 `store.cancel` 释放生成器线程。
  - `#132` `rejectedExecutorMarksJobFailedAndAuditsExactlyOneSettledEvent` 改用注入 `nonFiringScheduler()`，消除 5 秒真实 watchdog 抢占。
  - `#133` `encodeSliceImageWithinBudget` 校验 data URL 为 `data:image/(png|jpeg);base64,...` 且载荷非空、解码字节 `>0`；无效结果（如 `data:,`、空 base64、抛异常）视为失败继续降质/降采样重试；全部无效时返回 `failureReason="encode-invalid"`，主循环写 `LOSSY_ENCODING`（reason 明确 `encode-invalid`，不谎称超 5 MiB）、`budgetOmittedSlices++`（`attestation=PARTIAL`）与 warning，绝不写 `resources` 或悬空 image 元素。
  - `#135` 去掉扫描处 `.slice(0, 2000)`：`OWN_UI`/`disabled`/`type=hidden`/不可见/过小及水平完全越界项先过滤不消耗配额；仅当 `items` 达到 2,000 后本应进入 `items` 的可见合法控件计入精确 `quotaOmittedControls` 并继续扫完，`structured.ts` 与 `raster-capture.ts` 均写 `PAGE_BUDGET_REACHED`（`count` 精确）+ warning 并降为 `PARTIAL`。测试覆盖前 2,100 个 hidden/display:none 控件后第 2,101 个可见 input 仍被收集且 `quotaOmittedControls=0`，以及 2,002 个可见 input 精确省略 2 个并 `PARTIAL`。

### 1.11 PR #7 第七轮审查修复批次摘要（`#S-1` 门禁修复 + 16 项 CodeRabbit 独立问题全采纳）

- **SonarCloud 质量门处置（PDF Top 9 筛选）**：
  - **采纳 1 条（门禁唯一阻塞项 `#S-1`）**：`raster-capture.ts` 中 `const fi = sliceFrameMap[i]; if (fi === null || fi === undefined) continue;` 的 `undefined` 严格相等检查在 `viewport-sequence` 不可达，被 esbuild 编译为 `fi === void 0` 后触发 Sonar `javascript:S3403` Reliability Medium、把 New Code Reliability 评为 **C**（Check `163084021834` failed）。本轮重构 fixed 链接布局为全局一次性 `layoutStructuredLinks` 并改为直接遍历 `fixedLinksByFrame` 索引（不再读取 `sliceFrameMap` 做不可达比较），源码不再含 `fi === undefined`（有源码字符串测试守护），已重建 `raw`/`dist`，未手改生成脚本、未在 Sonar 后台 Accept/Snooze。
  - **6 条 `var`（S-2..S-7）判为生成物噪声不采纳手改**：raw bundle 的 `DEFAULT_H_CAP`/`DEFAULT_P_CAP`/`MAX_PAGE_PT`/`LOSS_CODE_RE`/`MECHANISM_RE`/`OWN_UI_SELECTOR` 在 TS 源码中均为 `const`，`var` 是 esbuild IIFE 降级输出，手改生成脚本会在下次构建被覆盖。
  - **2 条复杂度（S-8 `buildDefaultEnvelope` 16、S-9 `extractDocument` 19）按报告建议暂缓**：均为既有核心函数存量复杂度，非第 6/7 轮新写逻辑，不在 rc 阶段为清生成物告警而重构核心函数。Sonar 分析范围排除（排除 `raw`/`dist` 改扫 `userscript/src/**/*.ts`）需要在 SonarCloud 项目后台设置并预览确认自动分析仍扫描 TS；当前环境**无 SonarCloud token/后台预览权限**，为避免排除后产生 JS 分析盲区，本轮不盲目添加未验证的 `sonar-project.properties`（且 SonarCloud 自动分析也不读取仓库 `sonar-project.properties`），如实交由有后台权限的项目所有者在预览确认后配置。

- **CodeRabbit 16 个独立问题（17 条评论中 `#150` 与 outside-diff `#153` 同根因合并；纯误报 0，不采纳 0）**：
  - **三项 Heavy lift（与静态/栅格字段互斥及链接目标设计）**：
    - `#141`（与第 6 轮 `#127` 收敛）：栅格截图字色透明化的遮蔽候选改为**在截图前**由 `collectLayoutFormFields` 的 `fieldType==="text"` 项精确推导（排除 disabled、不支持类型、不可见、<6px、水平越界及 2,000 配额溢出项，且值非空、位于捕获高度内）；同时提供**页面级静态回填兜底**——对已被遮蔽但未在该页 `formFields` 输出的控件（如每页 >200 配额丢弃或跨页非属主固定输入），在编码前用 `ctx.fillText` 按原字体/颜色/位置裁剪绘制原值到该页 `sliceCanvas`。从机制上保证“凡在 PDF 出现的页面，被遮蔽的值要么由 AcroForm 字段绘制、要么静态回填”，绝不凭空消失；未输出的 disabled 控件完全不遮蔽（值留在栅格中）。
    - `#147`（与 `#141` 共享“字段与静态文字互斥”不变量）：`addControlText` 给控件静态文本加内部跟踪键 `__ctlIdx`（经 `record`/`layoutStructuredElements` 展开拷贝保留），在 `structured.ts` 生成 `pageBlocks` 时，仅当对应 DOM 元素的本页 `formField` **实际通过每页 200、水平/垂直交集与 JSON 字节预算**进入 `pageForms` 后才剔除其静态文本；字段被预算/配额/越界丢弃或本就非导出字段（disabled、button 等）时完整保留静态文本。所有 `__ctlIdx` 在序列化前剥除，并按剥除后的干净对象重算 `elementsJsonBytes` 与 `blankPages`。
    - `#144`（与 `#143`/`#145` 一体设计链接目标与限额）：`collectStructuredLinks` 的 destination `y` 不再钳到调用方 `sourceHeight`（保留真实文档 `docY`）；`raster-capture.ts` 一次性用完整链接 pass 建立**文档级目标表**（真实 `targetY` → 唯一 destination ID，过滤 `targetY <= effectiveHeightCss`），所有 `goto` 链接（含每帧固定链接）按 `targetY` 映射到该文档级目标 ID；每帧固定链接只贡献其当前帧文档位置上的点击矩形。fixed 链接先对**完整 `pseudoSlices` 与完整 `docDests`** 做一次 `layoutStructuredLinks` 保证跨页 `goto` 不被单切片过滤丢弃，再按 Android `Contract.kt` 限额（每页 1,000 链接、全合同 10,000 链接与 30,000 fragments、非空 fragments）合并进 `linkLayout`，超限或空片段省略并记精确计数 `LINK_SKIPPED`（带 bbox），配合既有目标闭包清理保证 Android 契约闭合。验收：固定导航 `goto` 落点精确落在 `y≈1650` 所在的第 3 页（而非首页底部）；超 hCap 目标不造假 destination、移除对应 goto 并记 `LINK_SKIPPED`；998 流内 + 10 固定链接合并后页内恰 1,000 条且 `LINK_SKIPPED` 精确 `count=8`。
  - **P1 其余项**：
    - `#140` 栅格底层文本三类源截断入账：`appendShadowOrNodeText` 返回 `RasterUnderlaySourceStats`（2,000 字符截断行数与省略码元数、20,000 节点预算省略非空节点精确计数、行布局 `complete=false` 节点数），主函数写 `UNSUPPORTED_TEXT` / `PAGE_BUDGET_REACHED` loss 与 warning 并在存在源截断时置 `attestation=PARTIAL`（非 PASS）。同时 `#139` 栅格路径 `parentElement === null` 的 ShadowRoot 直接裸文本解析宿主元素传入 `visibleTextParent`/样式与 `textNodeLines({contextElement})`，文本进入栅格底层可搜索文本层。
    - `#142` `viewport-sequence` 覆盖空洞 fail-closed：维护 `vpSeqCoveredEnd`，当 provider 返回的 `actualSy > vpSeqCoveredEnd + 0.5` 立即抛 `TRUSTED_FRAME_STALLED`（重叠帧保持允许以兼容既有 `#42` 重叠语义，空洞绝不报 `complete`）。测试 `[0,800,800]`（文档高 1200、视口 400）必抛 `TRUSTED_FRAME_STALLED` 并完整清理样式。
    - `#145` 见上链接合并限额；`#143` 见上目标边界与 `LINK_SKIPPED`；`#149` `verifier/README.md` 原 `A7 拼接 MAD=0.0` 表述更正并写明运行编号与单位（本轮新跑 `384` 实测精确 `mad255=0.0`；上一轮 `381` 的 `mad255=0.001042488888888889` 作为历史值如实注明，不把非零小数四舍五入掩盖成 0，也不与本轮精确零混写）。
    - `#150`+`#153` `export_runtime_gavs.py` 在临时 init script 遍历每个 `resolutionResult.allDependencies`，发现任一 `UnresolvedDependencyResult` 即 `throw GradleException` 非零退出，Python 不写也不覆盖 `--out` 文件（补 stub `gradle_bin` 离线单测验证失败保留旧文件与成功原子写排序去重清单）；随后用加固脚本**重导出 50 个 GAV、重跑 OSV `cve_scan.py` 重绑 `runtimeGavsSha256` 与清单、重跑 `security_audit.py` 及新编号 benchmark `384`/clean_build `385`/`verify_release` `386`**；历史 `378` 留痕未改且不作为本轮 `cleanRuntime` 依据（`#153` 所指 `378-v040-benchmark-v2-result.json` 不在仓库，相关根因已按合并项闭环）。
    - `#151` `check_node_modules_lock_consistency` 除两份锁元数据外，进一步检查每个必需（非 link、非可选）包的实际 `node_modules/<pkg>/package.json` 存在且 `version` 与 `package-lock.json` 一致；补齐测试真实包目录夹具与“锁一致但缺包目录/包版本不同”负例（均在隐藏锁未变时失败）；文档把证明范围诚实收窄为“锁文件与实际包版本一致性检查（非逐文件内容哈希完整性证明）”。
  - **P2 六项**：
    - `#137` benchmark CDP 会话恢复：`CdpChrome` 新增 `is_closed`（任一控制/截图 socket 关闭或 Chrome 进程退出即 true）；`run_benchmark_v2.py` 新增纯函数 `rebuild_cdp_browser_if_closed`（关闭旧实例后重建并重新 `attach_http_server_shot`）与嵌套 `ensure_browser_open`（`nonlocal browser` 保证闭包读到新会话），在每个样本 `try` 入口、`capture_sem`/`capture_vis` 及样本间检查恢复；重建失败抛继承自 `BaseException` 的 `CdpSessionRebuildError`（不被样本级 `except Exception` 吞成级联失败），终止本轮并在落盘 `status="FAILED", localVerificationAllPassed=false` 到 `benchmark-v2.json` 后退出。`test_bench_helpers.py` 补断连后重建无级联、factory 异常不被 `except Exception` 捕获及 `is_closed` 属性测试（**21/21** OK）。
    - `#138` `JobStoreTest.queuedJobCancelledBeforeRunStillWritesOneSettledEventAndCountsDownOnce` 注入 `nonFiringScheduler()`，消除 5 秒真实看门狗在慢 CI 上先于显式释放把 QUEUED 作业取消的竞态。
    - `#146` 表单字段垂直交集：`structured.ts` 与 `raster-capture.ts` 页面 `formFields` 均先将原始 `[docY, docY+heightCss)` 与切片 `[s.top, s.top+sliceH)` 求垂直交集，空交集（`vBot <= vTop`）省略并计入 `PAGE_BUDGET_REACHED` 越界 loss，部分可见按交集计算 `localY`/`height`（兼容 `#109` 半开归属与亚像素边界切片且不产生跨界框）。测试覆盖 `docY=-100,h=20` 省略及 `[-10,20)` 只保留 `y=0,h=20`（两路径一致）。
    - `#148` `README.md` 顶部第五轮段落改为**历史轮次记录（非当前 head）**，保留第五轮脚本指纹与 `378`/`379`/`380` 历史 run 号但明确“下方实测表已更新为后续轮次、不再对应第五轮 `379`/`380`”，删除“当前 head / 下方实测表对应本轮”残留。
    - `#152` `test_cve_security.py` 补离线门禁测试 `CveScanGateExitCodeTests`：mock OSV batch 与详情接口，覆盖 runtime 漏洞、npm `dev:true`（`build-or-test`）与 Maven 非运行时漏洞、被排除 `metadata-or-internal-tooling` 残余漏洞及零漏洞 4 种场景，断言报告计数与 clean 标志，以及 `--fail-on-executable-vuln`（报告所称 enforce 门禁旗标的实际 CLI 名）开启时退出 **4**、关闭时退出 **0**、残余范围即使开旗标也退出 **0**（`cleanExecutableScopes=true` 而 `cleanAllScopes=false`）。工具 Python 自测总数由 46 增至 **47**（`test_tool.py` 20 + `test_cve_security.py` 27）。

### 1.12 PR #7 第八轮审查修复批次摘要（CodeRabbit 10 项全采纳：P1 4 + P2 6）

- **范围与基线**：评审对象为第七轮 head `511e83f6500526973d389ba6042dd6979248820d`；基线检查 SonarCloud Check `163127976385`（Quality Gate passed）、CodeRabbit `163127536561`、license-gate `163127252009`、submit-gradle `163127218043` 全部 success。筛选报告将 CodeRabbit review `6557378709` 的 10 条新 inline（8 Minor + 2 Trivial）全部判为成立（0 误报、0 不采纳），编号 `#154`–`#163`（延续上轮局部编号）。本轮全部落地并补回归测试。
- **P1 四项（全修）**：
  - `#156` benchmark 契约校验默认 `scope` 一致性：`bench_common.py` 新增单一默认值函数 `_attestation_scope(att)`（缺省返回 `"contract-geometry"`），作用域合法性、`reference-raster` 检查与 `contract-geometry` `textBboxCrossings` 检查三处统一调用，不再混用无默认值的 `att.get("scope")`；回归覆盖省略/显式 scope × `textBboxCrossings` 为 0/缺失/`None`/1（省略 scope 且 `crossings=1` 的 `PASS` 必拒且样本判失败）及显式 `reference-raster`/非法 scope 分支。
  - `#159` 栅格文字遮蔽保留 `currentColor` 外观：`raster-capture.ts` `withOwnUiHidden` 不再把 `color` 设为透明，只写 `-webkit-text-fill-color: transparent` 与 `caret-color: transparent`（均 `important` 并在 `finally` 恢复原值与优先级，失败/超时路径同样恢复），`color` 及 `currentColor` 驱动的 border/outline/background/box-shadow 在截图中原样保留；`v040-round8-fixes.test.mjs` 与第 6/7 轮测试同步断言字形透明、`color` 与边框等外观不变。
  - `#160` 表单字段祖先 `overflow` 裁剪交集：`structured.ts` `collectLayoutFormFields` 用 `visibleElementClipBox`（`visibleAncestorClipBox` 同源的祖先 padding-box 裁剪交集）先求控件可见框；完全被裁剪控件不进入 `items`/`textFieldElements`（也不进入栅格 `maskCandidates`），记带正宽高 bbox 的 `UNSUPPORTED_INTERACTION` loss；部分可见只保留交集（`docY`/`heightCss` 与 `field.rect`），页面顶/底边界交集仍由第 7 轮 `#146` 切片装配与 `PAGE_BUDGET_REACHED` 账本处理。结构化静态控件文字 `addControlText` 同样与 `visibleElementClipBox` 求交，全裁剪控件不再残留静态文字；栅格遮蔽候选与静态回填绘制改用裁剪后矩形。已补 `collectLayoutFormFields` 直测 + 结构化 + 栅格两模式（含截图回调、回填 `fillText` 与样式恢复）回归。
  - `#163` 工具自测可移植性与显式安装树门禁：冻结文件 `verify_release.py` 未改。`test_tool.py` 删除对真实仓库 `userscript/node_modules/.package-lock.json` 的读取，所有 `check_node_modules_lock_consistency` 单测只用临时目录夹具（补隐藏锁缺失抛 `FileNotFoundError` 断言），并新增隔离子进程回归——把 `verifier/tool` 与受 git 跟踪的 `verifier/README.md` 复制到**没有 `node_modules`** 的临时干净检出中运行完整 `test_tool.py` 必须 exit 0（子进程通过显式 `PDFB_NESTED_TOOL_SELFTEST=1` 跳过嵌套自调用 1 项，正常自测 0 skip）。真实仓库安装树核验移到独立显式门禁 `verifier/tool/verify_node_modules_install.py`：明确要求先 `cd userscript && npm ci`，缺 `node_modules`/隐藏锁、`checked != True`、`packagesChecked <= 0` 或包版本不一致一律 `RuntimeError` 且 CLI exit 1（绝不把 `checked: false` 当通过）；本轮已在 `npm ci` 后以 `run_logged` 实跑通过并留痕 **`390-v040-verify-node-modules-install`**。
- **P2 六项（全修）**：
  - `#154` 深链前台自动恢复策略与失败状态重置：选择“非 `START_ONLY` 深链绝不触发自动开桥”策略（不改桥服务生命周期架构）。`PairingPolicy.kt` 新增纯 JVM 策略 `deepLinkSuppressesForegroundAutoRestore` 与 `shouldAutoRestoreBridgeOnForeground`；`MainActivity` 对无令牌/无效令牌（`MANUAL_START_REQUIRED`）及待确认新令牌（`CONFIRM_REQUIRED`）深链置本次前台抑制标记（`onSaveInstanceState` 跨旋转保存），跳过 `onCreate`/`onResume` 的 `manual=false` 自动恢复；普通非深链入口在前台且 `!running && !manuallyStopped` 时仍允许前台恢复；手动点击「启动本地桥」与 `START_ONLY` 清除抑制。`BridgeForegroundService` 在 `startForegroundService` 抛异常及 `onStartCommand` 内 `bridge.start()` 失败两处 catch 中把 `manuallyStopped` 重置为 `true`（保留 STR 要求的默认声明 `var manuallyStopped: Boolean = true; private set`）。同步更新界面安全文案、`handleIntent` 注释、`SPEC.md` §9.1 与 `docs/支持矩阵与LNA.md`，并新增 `PairingAndShareTest.nonStartOnlyDeepLinkSuppressesForegroundAutoRestore`（App JVM 由 5 增至 **6**）。
  - `#155` benchmark 导航超时预算：`bench_common.py` `navigate()` 每次轮询 `evaluate` 前计算 `remaining = deadline - now`（≤0 立即抛 `TimeoutError`）并传 `timeout_s=remaining`，`evaluate` 抛 `TimeoutError` 统一转为导航超时；readyState 完成后 `location.href` 查询用独立的极小有限宽限窗（`0.25..1.0s`）传 `timeout_s`，绝不用默认 60s。补真实 `CdpWebSocket` socketpair 服务端不回包证明 ~0.4s 预算内超时（3s 护栏内必返回）、每次 `evaluate` 均带正预算、末次 URL 查询超时包装等测试。
  - `#157` 浏览器重建后 `chromeBrowserWs` 元数据：`run_benchmark_v2.py` 新增 `current_chrome_browser_ws(browser, fallback)`，`ensure_browser_open` 同步 `nonlocal chrome_ws` 并在重建后更新，汇总 JSON 的 `chromeBrowserWs` 从当前 `browser.browser_ws_url` 实时读取，不再写已关闭旧会话 URL。补重建后 URL 断言单测。
  - `#158` 三处缩放公式补正：`docs/支持矩阵与LNA.md:45`、`docs/发布检查.md:68`、`:117` 统一为 `scale = min(contentWidth / sourceWidth, contentHeight / sourceHeight)` 并注明高度比仅在切片高度超过内容区高度时生效（普通切片恒为 `contentWidth / sourceWidth`），对照 `PreparedPage.kt` `structuredTransform`（INV-4，`minOf`）核验。
  - `#161` 固定 URI 链接精确坐标：`v040-round6-fixes.test.mjs` 改为逐页断言唯一 fragment 精确等于 `[x, y, width, height] = [16, 12, 140, 24]`，且满足 `y >= 0`、`y + height <= min(sourceHeight, 300)`、`x + width <= sourceWidth`。
  - `#162` 固定 `goto` 逐页恰好 1 条：`v040-round7-fixes.test.mjs` 改为在逐页循环内统计片段 `y === 20` 的固定 `goto` 并断言 `=== 1`（保留目标 `docY≈1650` 与目标不在第 0 页底部断言），并补“仅删除第 2 页固定 `goto` 时断言必抛错”的反例。
- **工具链与门禁边界**：`verify_release.py`、`clean_build.py`、`verify_artifact.py`、`verifier/v1`–`v6`、`evidence-baseline.json`、`verifier/releases/v0.3.*.json` 与全部已跟踪历史 `verifier/runs` 的 `git diff` 均为 **0**；本轮只使用新编号 `387`–`390`，未覆盖任何历史留痕。`G1`/`G2`/`G5`/`instrumentation` 继续 **`NOT_RUN`**，固定准出结论恒为 **证据不足，暂不能准出/关单**。推送后的 SonarCloud 新分析结果以 GitHub Check / SonarCloud 页面为准（在 PR #7 正文中如实回填真实 Check 状态）。

### 1.13 语义模式源码对比（vs v0.3.34 `main`）与用户定向改进批次

- **对比方法与基线**：按用户指令直接对源码做比对（不依赖线上 URL 复现）：旧版基线为远端 `main` v0.3.34（提交 `3146d213`），对比当前分支语义模式（`structured`）。源码比对确认的体验差异根因：① v0.3.34 菜单有纯油猴可用的「使用整页快照（兼容模式）」（Contract v1 SVG 快照），v4-only 下被移除且替代它的 `visual-complete` 需受信任截图面；② v0.3.34 `structured` 抛错时默认自动降级 `article` 出 PDF，v4 Q8 改为默认 `allowArticleFallbackOnError=false` fail-closed；③ v0.4.0 风险页每次弹原生 `prompt("请输入 1/2/3")` + 限制 `alert`，宿主拦截 `prompt` 时直接抛 `MODE_PROMPT_REQUIRED`；④ `#36` 时把 v0.3.34 的 14% 弹性超页删掉并改为硬上限 `slice.height <= idealHeight`（导致小尾巴拆成两个半空页、卡片没有弹性容纳空间）。
- **本轮按用户指令落地的两项改动（第 9 轮定向改进）**：
  - **模式问卷改为可勾选「下次不再弹出」**：
    - 默认问卷改为真实 DOM 模态框 `openModeChoiceModal`（[`main.ts`](file:///workspace/userscript/src/main.ts)）：3 个模式单选 radio + 框内内嵌语义限制说明 + **真实 `<input type="checkbox">`「下次不再弹出（记住本次选择作为默认模式）」** + 确定/取消（支持 `Escape`）。点「确定」前限制已在框内展示；弹窗在 `resolve` 前**同步从 DOM 移除**，绝不进入采集 DOM 或 PDF；选语义点确定后直接生成，不再追加 `alert`。
    - 勾选后写入 GM 存储 `layoutMode` 与 `modePromptOptOut=true`（键 `MODE_PROMPT_OPT_OUT_KEY`）。后续生成（仅排在显式宿主参数 `explicitModeChoice` 之后）**不再弹任何问卷或 `alert`**：如实写 `meta.risk.promptShown=false`、新增 **`choiceSource="saved-preference"`**；若保存的是语义模式且页面有 `riskFeatures`，改用**非模态页面左下角横幅 `#pdf-blitzkrieg-limitations`** 展示限制（该 id 本就在各采集器 `OWN_UI` 排除列表中，绝不进 PDF）并写 `limitationsPresented=true`、`MODE_SEMANTIC_LIMIT` 账本注明 saved preference。
    - **契约三端同步**：`choiceSource` 新增 `"saved-preference"`（TS `contract-v4.ts`、Kotlin `ContractV4.kt` `CHOICE_SOURCES`、Python `bench_common.py`）。门禁规则：`saved-preference` 必须 `promptShown=false`（写 `true` 判为伪造审计拒绝）；风险页选语义仍强制 `limitationsPresented=true`；非 `saved-preference` 路径 `riskFeatures` 非空仍强制 `promptShown=true` 且禁 `default-no-risk`（STR `mode_risk_guard` 通过）。宿主无 DOM 时仍回退原 `defaultPromptModeChoice`（保留 `MODE_PROMPT_REQUIRED` / `MODE_PROMPT_INVALID` 行为）。
    - **恢复入口**：油猴菜单新增 **「模式问卷：开关“下次不再弹出”（点击切换）」**，随时一键恢复每次弹窗；菜单切模式（语义/视觉/正文）仍随时改默认 `layoutMode`。
  - **弹性超页恢复并激进优化（`planStructuredSlices` 重写为分层有界宽度动态规划）**：
    - 弹性上限：普通弹性 **+30%**（`DEFAULT_ELASTIC_OVERFLOW_RATIO=0.30`）；完成底部落在窗口内的大卡片（卡高 ≥ `0.35×idealHeight` 且切点为该卡底边）放宽到 **+45%**（`DEFAULT_CARD_ELASTIC_OVERFLOW_RATIO=0.45`，硬顶导出常量 `MAX_ELASTIC_SLICE_RATIO=1.45`）。`SlicePlanOptions` 可传 `elasticOverflowRatio`/`cardElasticOverflowRatio`/`minFillRatio`（默认 `0.62`）调参。
    - 原生端零改动支持：`PreparedPage.kt` `structuredTransform` 本就为 `scale = minOf(contentWidth/sourceWidth, contentHeight/sourceHeight)`，超高弹性页整页统一等比缩小（不裁底、不变形），文字/链接/表单域/大纲共用同一 transform；TS 放置后 `textBboxCrossings` 规则继续生效（实测全量 parity 与集成测试 `textBboxCrossings=0`）。
    - 规划算法：由逐页贪心改为 **beam 宽度 48、分支宽度 10 的分层 DP** 全局选切点。Pass 1 硬禁切保护文本行，软卡片切分按原子/短卡重罚（600）与高卡轻罚（8）区分，结合填充率成本与页数成本选最优；仅 Pass 1 无法覆盖到文档尾时启用 Pass 2 应急切行兜底（切行片高仍封顶 `idealHeight`），`linesCut`/`FORCED_SPLIT` 按真实切点与 `rawSpans` 精确记账。支持末页弹性合并（677px/ideal 616 合成一页 677 而非 `[339,338]`，或直接卡片底部收束）。合并受保护区间改为仅真重叠合并（`span.top < last.bottom - 1e-6`），修复相接行底边界被误判为切行的问题；预计算 `mergedTops` 二分查切行（修复闭包内每次 `map` 的性能事故），3,000,000px / 30,000 spans 压力实测约 **0.38s**（上限 <1s）。
    - 测试与文档同步：新增 `userscript/test/v040-round9-fixes.test.mjs`（7 项：弹窗复选框 DOM 交互与清理、跨两次 `loadContract` 持久化不再弹窗/alert 且菜单可恢复、弹性尾页合并、大卡片弹性完整、文本行零切、应急兜底账本、源码守卫）；将 13 处钉死旧「绝不超 `idealHeight` / 尾页劈半 / 贪心精确数组」的测试断言更新为弹性策略不变量（连续无缝、总高守恒、不超 `1.45×` 硬顶、原子卡不切开、文本行非应急不切）。Kotlin `ContractV4Test` 新增 `savedPreferenceModeChoiceAllowsOptOutButRequiresHonestFlagsAndLimitations`（Core 131→**132**），Python `test_bench_helpers.py` 新增 `test_saved_preference_risk_source_rules`（26→**27**）。
- **源码比对后本轮暂未改回的旧→新差异（供后续决策）**：① 语义失败默认 `allowArticleFallbackOnError=false` 不自动降级 `article`（保留 fail-closed 默认，避免静默换版式；如需用户可选“出错自动降级正文”开关可另加菜单项）；② 纯油猴旧 Contract v1 `visual` SVG 快照模式未恢复（保持 v4-only 与禁 SVG 冒充 `U_ref` 边界）；③ `#147` 字段/静态文字互斥与 `#160` 祖先 overflow 裁剪保留（防重影与幽灵热区）。

### 1.14 真机实测反馈 ④（分页碎/空白多/页数多）与 ⑤（表单文字/下拉框外观怪）根因修复

用户真机测试 `v0.4.0-rc.3` 明确反馈 **④ 分页变碎、卡片切断、空白多、页数变多** 与 **⑤ 表单框里的文字/下拉框变丑、位置不对、边框怪**。本轮直接读源码定位根因并修复：

- **⑤ 表单「变丑/位置不对/边框怪」的三层根因与修复**：
  - **阅读器默认外观重画（变丑与边框怪主因）**：原 [`PdfSemanticPostProcessor.kt`](core/src/main/java/dev/pdfblitzkrieg/core/PdfSemanticPostProcessor.kt) 设置 `acroForm.needAppearances = true` 且 `/DA = /Helv 10 Tf 0 g`、资源只有 Helvetica，且 `text`/`dropdown` 控件**完全没有 `/AP` 外观流**。Android 阅读器（WPS/Edge/MuPDF/Adobe 等）据此自行重绘控件：强制固定 **10pt 字号**（不管网页实际字号与弹性缩放）、固定**纯黑**（不管白字/彩字）、Helvetica 字体缺中文字形导致字宽估算偏移与字形变丑，并画上阅读器自己的底色、边框与下拉按钮样式盖掉 DOM 原边框。
    - **修复**：`needAppearances = false`（禁止打开时阅读器重画）、移除 widget `/MK` 底色/边框提示、保留 `/BS` 与 `/BORDER` 宽度 `0`（widget 本身不画边框，DOM `rect` 画出的控件原边框/底色原样透出）。`LayoutFormField` 新增可选字段 `fontSize`/`color`/`align`（TS `contract-v4.ts`、Kotlin `ContractV4.kt` 解析与校验、Python `bench_common.py` 同步镜像，旧契约无这些字段仍兼容）。初始 `text`/`dropdown` `/AP` 由 `writeTextAppearance` 用**内嵌 OTF `VisualTextFont` 的 `Paint`+`Canvas.drawText`** 以 **3 倍分辨率**绘制到透明 ARGB `Bitmap`（精确 DOM 字号×缩放比 `fontSizePt`、原文字色 `colorHex`、原对齐 `align`），再经 `LosslessFactory.createFromImage`（保留 SMask alpha 通道）嵌入为 `/AP` 外观流——**不画任何背景或边框**。后续用户在阅读器里编辑值时，`/DA` 与 `quadding` 已按原字号、颜色、对齐设置好，由阅读器为新输入值重绘外观。
  - **分页切片直接从输入框中间劈开 + 归属口径不一致（位置不对与边框断裂主因）**：原代码里 `<input>`/`<select>` 控件矩形既不在硬保护也不在软卡片保护中，切片会把一个输入框从中间切断（widget 被切片底边截短压扁，跨页边框碎裂）；且文本元素按**中心点**归属切片（`sliceForCenter`），表单字段却按**顶部 `item.docY`** 归属（`ownerSliceIndex(item.docY)`），导致标签文字和输入框分家到不同页。
    - **修复**：所有可见且未全裁的表单控件矩形加入规划器 `softSpans` 并标记 **`atomic: true`**（原子重罚 600，切片不再从输入框中间下刀）；表单字段页面归属改为 **`ownerSliceIndex(item.docY + item.heightCss / 2)`（垂直中心归属）**，与文本元素完全一致，保持半开区间唯一归属。原有的 2,000 配额过滤顺序、祖先 `overflow` 全裁不导出（`#160`）与字段/静态文字互斥（`#147`）逻辑保持不变。
- **④ 分页变碎/卡片切断/空白多/页数多的补充根因与修复（在前一轮弹性 DP 之上再深化）**：
  - **段落防孤行区间误占硬保护**：原 `keepSpans = [...textLineSpans, ...paragraphKeepSpans]` 把「段首两行/段尾两行」防孤行区间和真正的文本行 em-box 一起放进硬保护 `protectedSpans`（既触发 `cutsTextLine` 硬禁切，又计入 `linesCut`），大块粘连成不可切区域，逼出了大量提前切、留白和应急硬切。
    - **修复**：`protectedSpans` 只放真正的**文本行 em-box**（`textLineSpans`，仍 Pass 1 硬禁切）；`paragraphKeepSpans` 改为 **`atomic: true` 软保护**放进 `softSpans`（重罚切分但不硬堵切点，也不再被误计为文本行 `linesCut`）。
  - **分页目标函数偏向省弹性而非少留白**：调优默认参数并更新 [`SPEC.md`](SPEC.md)：
    - 普通弹性上限 `DEFAULT_ELASTIC_OVERFLOW_RATIO` 提到 **+40%**（`normalCap=1.40`，原生 `minOf` 最小均匀缩放 ≈ 宽比的 0.714）；完成大卡片底边弹性仍可到 **+45%**（硬顶 `MAX_ELASTIC_SLICE_RATIO = 1.45`）。
    - 目标最低填充率 `minFillRatio` 默认提到 **0.78**；`evaluateSliceCandidate` 直接**拒绝内部填充率低于 `0.45` 的碎页**（`if (!isFinal && r < 0.45) return null`）；欠填充罚权重 `2.6 → 4.6`、弹性欠缩放罚 `3.2 → 2.6`（更倾向于轻微弹性缩放把页面排满，而不是留大片底白再开一页）、每片固定页数成本上调（内部片 `0.4 → 1.0`），整体**减少页数、压平空白、保持卡片完整**。
- **本轮新增测试与实测结果**：
  - 新增 [`PdfFormAppearanceTest.kt`](core/src/test/java/dev/pdfblitzkrieg/core/PdfFormAppearanceTest.kt)（`@GraphicsMode(GraphicsMode.Mode.NATIVE)` 用真实 Skia 图形引擎渲染）：断言 `NeedAppearances=false`、`text`/`dropdown` 有 `/AP`、`/MK` 已移除、边框宽度 `0`，用桌面 PDFBox `PDFRenderer` 渲染后**四角/上下边距像素仍是底层预绘米色背景（透明底保留 DOM 外观）**、且文本与下拉框区域有实际彩色/黑色字形墨迹像素。另在 `ContractV4Test` 新增 `formFieldOptionalAppearanceStylesParsedAndValidated`。
  - 新增 `userscript/test/v040-form-appearance-pagination.test.mjs`（3 项）：DOM `fontSize`/`color`/`align` 采集、多输入框分页不被压扁且唯一归属并带样式、高密度卡片页弹性规划 0 切文本行且无碎页无页数爆炸；`test_bench_helpers.py` 增加 `fontSize`/`color`/`align` 规则测试（27→**28** 项全 OK）。原 `v0324` 首片旧硬上限断言同步到弹性硬顶范围（TAP **351/351** 全过，Core **134**（skip 1）/ Bridge **43** / App **6**）。

### 1.15 `v0.4.0-rc.5`：携程首页横向右侧截断根因修复与四处版本号同步

- **用户反馈与 PDF 取证**：用户真机实测 `rc.4` 在 `https://www.ctrip.com/` 生成的 PDF「不完整，被截断」，并提供真实输出 PDF。解析该 PDF：
  - 共 2 页 A4，含 4 个 AcroForm 控件，页脚页码 `1`/`2`，内容为 `Skia/PDF` 原生输出，文本字号 `14px→6.53pt`、`12px→5.6pt`、`16px→7.46pt`、`20px→9.33pt` 精确对应缩放比 `scale = 499/1070 ≈ 0.46635`（默认 48pt 边距内容宽 499pt），**反推出采集 `sourceWidth = 1070`**；`finalHeight` 纵向已到页脚版权区，**并非纵向 h-cap/p-cap 截断，而是横向右侧被裁**（右攻略卡右半、第 4 列酒店、企业商旅第 3 列、保障第 4 列、第 3 张加盟横幅右半被截掉）。
- **真实网站与项目代码级复现（桌面版携程 HTML，标题 `携程旅行网:...`）**：
  - 手机桌面模式布局视口 `innerWidth = 1070` 下，携程新桌面布局为「左侧 77px 图标轨 + 内部 App 滚动容器 `root__content_container`（`overflow: auto`，`left=77`、`clientWidth=993`、`scrollWidth=1116`、主内容右边界 `x=1175`）」，壳与 `body`/`html` 的 `scrollWidth` 只报 `1070`。
  - 直接调用项目 `visual.ts` 实测：**展开前 `capturePageWidth` 返回 `1193`（`77+1116`）**；进入 `withExpandedPage` 展开回调（`structured.ts` 实际调用点）后 **`capturePageWidth` 掉回 `1070`**！原因有二：
    1. `expandScrollContainers` 的 `pinWidthFor` 把内部壳宽度钉成原可见盒宽 `993px`（不是横向滚动内容宽），且 CSS 写 `overflow-x: clip`；
    2. `capturePageWidth` 遍历 `findExpandableScrollContainers` 时，`isPageScrollContainer` 要求 `overflowY` 为 `auto|scroll`，而这些壳刚被展开成 `overflow-y: visible`，**循环筛出 0 个容器**，只剩视口宽 `1070`。
  - 随后 `layoutStructuredElements` 对所有元素在 `x > sourceWidth(1070)` 处硬切（`Math.min(sourceWidth, rawRight)`）或丢弃（`rawLeft >= sourceWidth`），造成右列整齐切断。
- **修复内容（[`visual.ts`](userscript/src/visual.ts)，不改契约版本与 `U_sem` 几何承诺）**：
  - `EXPAND_CSS` 对 pin 壳与 root 的 `overflow-x` 由 `clip` 改为 `visible`（纵向展开行为不变，仍由 `restore()` 在 `finally` 完全恢复原 DOM 属性、样式与 `<style>`）；
  - `pinWidthFor` 钉宽改为 **`max(box.width, (clientLeft + scrollWidth) × layoutScale.x)`**（保留原 `box-sizing` 换算，绝不把已宽的盒子改窄）；
  - `capturePageWidth` 遍历容器集合改为 **`findExpandableScrollContainers(document)` ∪ `document.querySelectorAll('[data-pdf-blitzkrieg-expand="pin"]')`**，取 `max(width, box.left + extent, box.left + box.width)`，使已展开的内部壳在展开回调里仍贡献真实横向滚动内容宽。
- **真实线上携程端到端回归（本机 Chrome 实开 `https://www.ctrip.com/` 桌面页，viewport 1070）**：
  - 修复后采集 `sourceWidth = **1193**`（完整覆盖右边界 1175），超出旧切线 `x=1072` 的元素由 **0 → 38** 个，`1072–1175` 区间 DOM 文本实测被采入；`finalHeightPx=3043`、`coverageRatio=1`、`stopReason="complete"`、2 页、`textBboxCrossings=0`、0 空白页；
  - 经真实 `Workflow.loadImages`（108 个图片资源入库）后，Python `validate_contract_v4_rules` **0 错误**；采集后 DOM 完全恢复（pin 属性 0 残留、注入 `<style>` 已移除、壳 `overflow-x/y` 恢复为 `auto`）。
  - 附带提示：桌面宽版网页（~1193px 画布）在 A4 纵向整页缩放时字号较小，需要更大字号阅读时可在油猴菜单「打印选项」把纸张方向选为**横向**（横向 A4 内容宽更大，字号更大）。
- **四处版本字段同步改为 `0.4.0-rc.5`（`versionCode=45`）**：
  1. App `app/build.gradle.kts`：`versionName = "0.4.0-rc.5"`、`versionCode = 45`（`aapt2` badging 已验证 `versionCode='45' versionName='0.4.0-rc.5'`，App 页脚显示 `v0.4.0-rc.5`，系统「应用信息」显示 `0.4.0-rc.5`）；
  2. 桥 `JobStore.kt`：`EXPECTED_SCRIPT_VERSION = "0.4.0-rc.5"`；
  3. 油猴 `package.json` + `package-lock.json`（根 `version` 与 `packages[""].version`）与 `src/meta.js` 的 `// @version 0.4.0-rc.5`（`npm install` 后 `package-lock.json` diff 仅两行根版本变化，`node_modules/.package-lock.json` 根版本同步 `0.4.0-rc.5`，依赖零变动）；
  4. `src/main.ts`：`SCRIPT_VERSION = "0.4.0-rc.5"`（契约 `meta.scriptVersion`，与桥 `EXPECTED_SCRIPT_VERSION` 严格一致；契约 `contract` 整数版本仍保持 **v4**）。
  - 版本字段一致性守卫写入 `userscript/test/v040-crop-width-rc5.test.mjs`（另含内层壳展开宽度保持、CSS zoom 0.8 宽度保持测试）；profile `verifier/releases/v0.4.0-rc.1.json`（文件名保留以兼容既有命令）的 `appVersion`/`versionCode`/`script.version`/`apk.appVersion`/`apk.versionCode` 已同步为 `0.4.0-rc.5`/`45`，官方 `verify_release.py` 的脚本头与 badging 校验按新值全部 PASS。
  - **必须同时升级 App 与油猴脚本**：`rc.5` 桥期望 `0.4.0-rc.5` 脚本版本，拒绝旧 `0.4.0-rc.1` 脚本；旧 `rc.4` App 也会拒绝 `0.4.0-rc.5` 脚本。签名证书与 `rc.3`/`rc.4` 相同（`ad0db4b0ff4418e8…`），`versionCode 45 > 44` 可直接覆盖安装（从 `rc.1`/`rc.2` 等不同证书包仍需先卸载）。

### 1.16 `v0.4.0-rc.6`：透明模块防跨页、纯线性渐变矢量色带与「酒店推荐」3 卡说明

- **改动一（透明模块整体不跨页 + 图片保护）**：`userscript/src/structured.ts` 的 `collectCardKeepSpans` 新增 Leg 10：背景透明、无边框/阴影/圆角/背景图的模块容器（含近顶部短标题子块 + 正文兄弟块，宽 ≥18% 画布、高 44px–0.85 页高）生成 `atomic: true` 的 keep span。携程 `#businessTravelBlock`（实测算得透明、0 边框、0 圆角、0 阴影，宽 957、高 152）此前达不到 Leg 2 `chrome >= 2` 门槛而被跳过，切点落在「企业商旅」标题与正文之间；修复后该模块整体归页。另新增 Leg 11：独立 `img/video/canvas`（≥24px 且高度 ≤0.85 页高）若未被既有卡片/模块 span 覆盖则追加原子 span，防止图片被拦腰切断。
- **改动二（纯线性渐变改为矢量色带 rect）**：`structured.ts` 新增 `parsePureLinearGradient` / `linearGradientRects`：解析 `getComputedStyle(...).backgroundImage` 中单一纯 `linear-gradient(...)` 的方向（`to ...`/`deg`/`rad`/`grad`/`turn`、默认 180°）与 stops（`%`/`px`/`calc(100% ± Npx)`，缺省位置均匀分布，颜色按 sRGB 预乘 alpha 精确插值），输出轴向精确色带 / 斜向有界色块网格的矢量 `rect`，并做圆角裁切与祖先可见盒裁剪，不再进入 `addFallback` 的 SVG 克隆位图。多层渐变、`url()`、radial/repeating 渐变、`clip-path`/`mask-image`、`mix-blend-mode` 及显式 `background-size` 仍保留原位图 fallback；`html`/`body` 背景图路径未改。真实携程搜索横幅（`linear-gradient(90deg, rgb(115,188,250) 0%, #fff 100%, #fff 100%)`）实测由位图改为矢量色带（该区域 129 个 rect）。
- **改动三（「酒店推荐」只有 3 张卡：忠实采集，不改代码）**：实测 `https://www.ctrip.com/` 的 `#platformAdvertStairs` 轮播**当前帧**仅 3 个 `li.pas_item_7-Jyt` 为 `visibility: visible`；第 4–6 张源站自身带 `pas_hidden_EArZH` 且 `visibility: hidden`。采集器按可见性过滤后输出 3 张卡与源站当前帧一致，属忠实采集；不伪造补齐、不做代码改动，仅在此文档与 `docs/发布检查.md`/`SPEC.md` 注明。
- **版本同步与兼容**：App `versionName=0.4.0-rc.6`/`versionCode=46`、桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.6`、脚本 `package.json`/`package-lock.json`/`meta.js @version`/`SCRIPT_VERSION` 全部 `0.4.0-rc.6`（契约版本仍 v4）。**必须同时更新 App 与油猴脚本**；本容器 debug 签名证书 SHA-256 **`327dd143ad3afab3a8fa52ebdc399afedffab40f68763dd9084781f9b7173c7a`**（与 rc.5 `ad0db4b0…` 不同），覆盖安装 rc.1–rc.5 旧包前需先卸载。
- **新增测试**：`userscript/test/v040-rc6.test.mjs` 4 项（透明模块+图片保护与切点规划；水平纯渐变矢量色带/中点插值；垂直多 stop 缺省位置插值；多层/`url()`/radial/repeating/显式 background-size 拒绝）；既有 3 个把 `linear-gradient` 仅当作“复杂背景触发器”的测试夹具改为 `radial-gradient`（原本验证 fallback 预算逻辑的语义不变）；fixture 08 复杂背景改 `radial-gradient`；7 份 real-Chromium parity fixtures 重导。

### 1.17 `v0.4.0-rc.7`：多层纯线性渐变矢量色带与分页候选池 keep-span 边界保留

- **多层纯线性渐变**：`structured.ts` 的 `linearGradientRects` 现接受最多 8 层纯 `linear-gradient(...)`（任一非纯线性层——`url()`/radial/repeating——即回退位图）。逐层解析 `backgroundClip`（border-box / padding-box / content-box）并按边框/内边距内缩图层盒；校验 `backgroundSize`/`backgroundPosition`/`backgroundBlendMode` 仅在安全默认值内；纯色 stop 层（如 `linear-gradient(#fff,#fff)`）合并为单个圆角 rect；半透明层以 `#AARRGGBB` 叠绘；按 CSS 底→顶顺序输出。修复携程 `travelMap_item_box`（AI行程助手/旅游地图）多层渐变卡仍走位图 fallback 且边框环缺失的问题——真实线上验证 page1 fallback 数 6→4、rect 数 484→613，AI/旅游卡不再有 666×148 fallback 位图。
- **分页候选池保留 keep-span 边界**：`collectPoolCandidates` 额外纳入当前窗口内的软 keep-span 边界（数量 >32 时取理想高附近 ±12 与均匀抽样），避免密集文本行底边把卡片/模块边界挤出候选池；`planStructuredSlices` 新增单测覆盖「两相邻模块共享边界 1759 被保留，切片为 [1759,1780] 而非退回到 1607」。
- **新增测试**：`v040-rc6.test.mjs` 扩至 7 项（多层 clip/纯色优化/alpha/绘制顺序；多层渐变 capture 无 fallback 位图；content-box 内缩；分页 keep-span 边界保留），TAP 总 **361/361**。
- **流水线与证据边界**：`408-v040-run-benchmark-v2` exit 0（样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `visualCoverageRatio=0.5657708628005658`、A7 `mad255=0.0`/`worstMADNormalized=0.0`）；`410-v040` clean_build `localOk=true`（113 输入，总耗时 230,681 ms，Gradle 步 133,304 ms，TAP 361/361，Core 134 skip1/Bridge 43/App 6；APK 20,576,554 B SHA-256 `a89be19785380d6c8601a66e0f1ec4cfe7413dbead2cc4ff207199179656bf03`，证书 `f50f4b917c59cc516e641cd3e6c9c495d7df2d0e65996bde8caac4f654967aa7`，badging `versionCode='47' versionName='0.4.0-rc.7'`；脚本 527,038 B SHA-256 `f8b8ca6155f89fd23e09fbb34ec29fa2bac62d6494e48a4127bd61da4bc4c077`，git blob `894f83875914ee9f568b3834e18731fe95fb6878`）；`411-v040` verify_release **8/9 PASS**（工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`，`deviceInstrumentation=NOT_RUN`，`result="FAIL"` exit 1）；`412-v040` 安装树门禁 exit 0（`checked=true`, `packagesChecked=69`）。`407` 与 `409` 为环境缺缓存失败留痕（PDFBox 依赖/离线单测运行依赖缺失），已保留未覆盖。OSV/STR 仍为 `cleanRuntime=true`、4 条 `ws@8.23.1` (`build-or-test`, benchmark devDependency) 公告导致 `cleanExecutableScopes=false`、STR 15 pass + 5 na + 2 fail，未扩范围升级。
### 1.18 `v0.4.0-rc.8`：SonarQube Cloud 实采 PDF 保真修复

- **无裁剪全矩形 clip-path**：`clipPathIsFullRect` 仅放行顶点覆盖四角的全矩形 `polygon(...)`（兼容 `0px`/`0%`/`100%` 与重复点）及 `inset(0)`；部分裁剪仍走 complex fallback。修复动画 `clip-path` 使按钮被误判 complex→黑色位图 fallback 被 W4/M4 拒绝→白字白底的缺陷。
- **关闭 `<details>` 内容隐藏**：`hiddenInsideClosedDetails` 沿祖先查找关闭的 `<details>`，仅允许其 `<summary>` 子树可见；`::details-content` 的 `grid-rows: 0fr / overflow-clip` 隐藏态不再泄漏到契约，FAQ 答案不再重叠，折叠 `<details>` 警告保留。
- **2px 细元素保留**：`elementVisibleBox` 最小尺寸 2.5px→0.5px，2px 高汉堡图标线与细分隔线可正常导出。
- **验证**：新增 `v040-rc6.test.mjs` 3 项（全矩形/部分 clip、`inset(0)`、按钮深色底无 fallback；关闭/展开 `<details>`；2px 条）；TAP **364/364**。670px 视口复采源站：`#0A0A0A` 浏览计划按钮 rect 394×48 出现、闭合 FAQ 答案文本不再存在、汉堡 3 条 16×2 rect 出现，14 页结构保持。
- **流水线与制品**：`413-v040-run-benchmark-v2` exit 0（`version=0.4.0-rc.8`，9/9、4/4、4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`/`worstMADNormalized=0.0`）；`414-v040` clean_build `localOk=true`（113 输入，总耗时 **246,075 ms**，clean 11,306 ms + 构建 118,586 ms；Core 134 skip1 / Bridge 43 / App 6；脚本 **529,616 B** SHA-256 **`006dfbcbd80f8b7e1daae4c24a3e96cccc577ba11970177f84a28405465c4311`**，git blob `59ea77d75de29c9451a48dcaf7767af5ddc0cba3`；APK **20,577,198 B** SHA-256 **`c6e1bfe16ef5ed301454574e86d8c10dd96d0e1d2c6804efbb5170371ee1598d`**；证书 **`9036804b427723d06c4958d74c36ac56da0b38e91adb25212fabe3e2c586ac3c`**；badging `versionCode='48' versionName='0.4.0-rc.8'`）；`415-v040` verify_release **8/9 PASS**（工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`，device `NOT_RUN`，`result="FAIL"` exit 1）；`416-v040` 安装树门禁 exit 0（`checked=true`, 69 包）。OSV/STR 仍 `cleanRuntime=true`、4 条 `ws@8.23.1` 开发依赖公告致 `cleanExecutableScopes=false`、STR 15 pass + 5 na + 2 fail。

### 1.19 `v0.4.0-rc.9`：嵌套 SPA 应用外壳裁切祖先展开与横向偏移复位

- **根因（SonarCloud Issues 实采 PDF 缩为 623px 窄条）**：源站 `https://sonarcloud.io/project/issues?id=YDW99_Regalia&pullRequest=107&s=IMPACT_RANK&issueStatuses=OPEN%2CCONFIRMED` 为固定高度 SPA。内层纵向滚动壳 `.e1f865c940`（1280×726，scrollHeight 1084）展开后，外层 `.css-10500p3`（1280×843，`overflow: auto hidden`）与更外层 `.css-168zuon`（623×900，`overflow: auto hidden`，`scrollLeft=86`）仍把内容裁到左上角，导致语义契约只采到 623px 宽窄条：右侧元数据列（`es2015` 规则标签、`L6696` 行号、`5min effort`、`11 hours ago` 等）缺失，PDF 右侧/底部大片空白。
- **修复（`userscript/src/visual.ts`）**：`isPageScrollContainer` 同时识别纵向或横向大范围页面滚动壳（`scrollHeight/scrollWidth` 超出 `client*` +40 且 ≥1.08×，保留大尺寸/高度 ≥0.6 viewport/非 fixed 限制）；`expandScrollContainers` 将页面滚动壳与其“大型裁切祖先壳”（`overflow` 非 visible、宽高均 ≥160 且 ≥0.5 viewport）一并加入 `shellSet`，统一 pin 宽度到完整 scroll extent、放宽高度与 overflow，并在展开时将各壳 `scrollLeft/scrollTop` 复位为 0、`restore()` 还原属性/宽度/滚动偏移；`capturePageWidth` 继续 union 全部已钉壳。
- **验证**：新增 jsdom 回归测试「nested SPA app-shell clipping ancestors expand, widen and reset shifted scrollLeft」（623×900 模拟：三条壳均 pin 宽 1280、outer.scrollLeft 展开期 0、捕获宽 1280、restore 后恢复 86）；TAP **365/365**。真实源站 623×900（zh-CN、BYPASS_CSP）复采：`sourceWidth=1280`、1 页、`pageHeights=[1258]`；文本/图形 bbox 到 x1247/1280、y1232/1258；5 条 issue 标题（2×`codePointAt`、1×`replaceAll`、2×`Cognitive Complexity`）与右侧元数据（`es2015`、`L6696`、`5min effort`、`11 hours ago`）全部进入契约；warnings 3 条（悬浮遮挡省略、1 链接跳过、1 嵌入跳过），losses `OPAQUE_REGION:1`、`LINK_SKIPPED:1`。
- **流水线与制品**：`417-v040-run-benchmark-v2` exit 0（`version=0.4.0-rc.9`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`/`worstMADNormalized=0.0`）；`418-v040-*` 因工具通道轮询中断仅留 userscript 步骤日志（typecheck/test/build exit 0，无构建结果/工作区），留痕保留；`419-v040` clean_build `localOk=true`（113 输入双向相等，总耗时 **403,589 ms**，clean 23,267 ms + 构建 216,679 ms；TAP 365/365，Core 134 skip1 / Bridge 43 / App 6；脚本 **531,954 B** SHA-256 **`04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`**，git blob `1fc9a23ed4a96c19e21bc3094f3efa36dab30a39`；APK **20,577,598 B** SHA-256 **`4497deef47daa7518bab74973b5f562bd1e60a94ee9b9be6b69c8e366e80922b`**；证书 **`86ad86e4fbd571a22c9834a39f8d62c114464a6a337798ddf6974aaa9227412b`**；badging `versionCode='49' versionName='0.4.0-rc.9'`）；`420-v040` verify_release **8/9 PASS**（工具自测 48/48，唯一 `protected_117` `changed=0, missing=52`，device `NOT_RUN`，`result="FAIL"` exit 1）；`421-v040` 安装树门禁 exit 0（`checked=true`, 69 包）。OSV/STR 重扫仍 `cleanRuntime=true`、0 runtime finding，4 条 `ws@8.23.1` 开发依赖公告致 `cleanExecutableScopes=false`、STR 15 pass + 5 na + 2 fail。

### 1.20 `v0.4.0-rc.10`：可见图标字体文本栅格化、省略号保留与表单控件外观修复

- **源 PDF 与场景**：`/workspace/.uploads/9c41ed56-0fc2-4165-9cbf-e8e8c049c82d_Issues-76a85daa.pdf`（rc.9 生成，1 页 A4，595×842，已登录账号并经 Edge 浏览器翻译）。
- **缺陷定位**：① 页面全部可见图标字体文本——Material Symbols Rounded 私用区（PUA）字形与 Echoes 字体字形（如筛选漏斗/上下箭头、清除过滤 X、排序下拉箭头、排序方向箭头、严重性圆标、刷新图标）——均位于 `aria-hidden="true"` 的 `<span>` 中，`visibleTextParent` 将 aria-hidden 文本一律排除，导致 PDF 中只剩药丸/按钮底色而图标全部缺失；② 标签溢出提示 `...` 同为 `aria-hidden` 文本，被排除后留下空白药丸；③ 排序控件 `Priority` 是只读 `<input>`，导出为 AcroForm 文本字段，但 Android `PdfSemanticPostProcessor.writeTextAppearance` 把 pt 数值直接当位图像素使用（`startXPt`/`baselineY` 未乘 `scale`），文字顶部被裁掉、左侧内边距过小；同时 `collectLayoutFormFields` 用 `visibleElementClipBox` 连 `<input>` 自身 `overflow: clip` 也参与裁剪，使 widget 矩形退化为内容框（132.6×34.9 CSS）而非完整控件框（173×36）。
- **修复**：`userscript/src/structured.ts` 新增 `collectTextIconFamilies`（并入 `preloadIconFonts` 默认字体族扫描）、`isIconTextNode` 与 `drawTextIcon`：对可见图标字体文本节点（PUA 码点、已知图标字体族 Material Symbols/Font Awesome 等、以及 `aria-hidden` 下小方形且字体不同于正文的紧凑字形如 Echoes）按页面字体以 2x 画布栅格化为 `img://text-icon-N` PNG（不进入文本层，复用 5 MiB/总量资源预算）；新增 `visibleAriaHiddenPunctuationText` 保留可见 aria-hidden 纯标点/符号文本（`...` 等）而普通 aria-hidden 单词仍排除；`collectLayoutFormFields` 改用 `visibleAncestorClipBox`（仅祖先裁切）输出完整控件框。`core/src/main/java/dev/pdfblitzkrieg/core/PdfSemanticPostProcessor.kt` 修正外观绘制单位：`padPx = padPt × scale`、`startXPx` 全部按位图像素计算、基线 `height × scale / 2 - (ascent + descent) / 2`。
- **真实源站与翻译态验证**：1280×900 实采 SonarCloud Issues（`sourceWidth=1280`、`sourceHeight=1411`）产出 **23** 个 `img://text-icon-*` PNG（alpha 非空、字形正确：侧栏/搜索/筛选/箭头/X/刷新/严重性圆标等）、**3** 个 `...` 文本、`formFields` 矩形 `{x:979,y:219,width:173,height:36}`；模拟 Edge 翻译（43 个文本节点替换为中文并包入 `<font>`）复采仍为 23 个图标、3 个省略号、14 处中文文本命中与完整 173×36 表单框；TAP **367/367**（新增 rc.10 2 项：图标字体/省略号回归、表单完整框回归）。Kotlin 新增 `compactReadonlySelectAppearanceUsesPixelUnitsAndKeepsTopAndLeftPadClear`（Robolectric NATIVE 渲染断言 Priority 顶部/左侧留白且字形完整可见）。
- **流水线与制品**：`422-v040-run-benchmark-v2` exit 0（`version=0.4.0-rc.10`，9/9、4/4、4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`/`worstMADNormalized=0.0`）；`423-v040` clean_build `localOk=true`（113 输入双向一致，总耗时 **414,928 ms**，clean 32,651 ms + 构建 218,924 ms；TAP 367/367，Core **135** skip1 / Bridge 43 / App 6；脚本 **543,276 B** SHA-256 **`7df1a1b168bd277ed2ade3f08b519a624d3b6ce53e570e4956bb6bf244b35e1b`**，git blob `cf699db38842aaa9d9187de1f6915d13a89fb098`；APK **20,579,846 B** SHA-256 **`1cbf47bb0ae49ffef641febee3d113dbe8d0626a7b86b2720bb11c5c857e3a13`**；证书 **`86ad86e4fbd571a22c9834a39f8d62c114464a6a337798ddf6974aaa9227412b`**（与 rc.9 同一容器证书，可从 rc.9 直接覆盖安装；与 rc.1–rc.8 不同需先卸载）；badging `versionCode='50' versionName='0.4.0-rc.10'`）；`424-v040` verify_release **8/9 PASS**（工具自测 48/48，TAP 367/367，唯一 `protected_117` `changed=0, missing=52`，device `NOT_RUN`，`result="FAIL"` exit 1）；`425-v040` 安装树门禁 exit 0（`checked=true`, 69 包）。OSV/STR 重扫仍 `cleanRuntime=true`、0 runtime finding，4 条 `ws@8.23.1` 开发依赖公告致 `cleanExecutableScopes=false`、STR 15 pass + 5 na + 2 fail。

### 1.21 `v0.4.0-rc.11`：Apple iPhone Duo 长页语义保真与纯绝对定位页（CSS Zen Garden #110）

- **来源与场景**：实测源站 Apple iPhone Duo 长页（约 37,000 CSS px）与 CSS Zen Garden #110（全绝对定位、透明 GIF 背景、`z-index` 叠层）。
- **修复**（`userscript/src/`：`structured.ts`、`visual.ts`、`contract-v4.ts`、`readiness.ts`、`extractor.ts`）：
  - grid/flex 静态项 `z-index` 参与绘制顺序（隐藏白色卡片不再盖住活跃卡片图片/文字），记录 CSS 2.1 Appendix E 堆叠锚点；
  - 横向轮播/卡片轨道展开（`linearizeHorizontalRailsForCapture`）：在普通纵向滚动页中临时把横向轨道展开为网格，隐藏占位 slide、移除 `inert`/`aria-hidden` 后采集全部 slide 并还原 DOM；纯横向滚动不再被误判为页面壳；
  - 长页 readiness 收敛（`maxRounds=96`、`budgetMs=25_000` 等）；
  - 自动 `hCap` 上限 50,000px（`MAX_AUTO_HCAP`）；
  - 缺字字形折叠（`normalizeFontGlyphs` 折叠 Noto 去重别名与 lozenge 等）；
  - 纯绝对定位页面：`body` 高度塌缩为 0 时按根滚动器或后代包围盒回退页面高度（不再误报 `EMPTY_PAGE`）；
  - GIF 仅在浏览器归一化管线中接受（CSS Zen Garden 背景 GIF）。
- **测试与版本**：`v040-crop-width-rc5.test.mjs` 新增 rc.11 5 项（轮播不误判页面壳、z-index 绘制顺序、横向轨道展开/还原、字形折叠、绝对定位页高度）；`extractor.test.mjs` 新增 GIF 归一化 1 项；版本同步 `0.4.0-rc.11`（`versionCode=51`）。`benchmark-v2.json` 曾更新为 `version=0.4.0-rc.11`（无 `verifier/runs` 新编号）。

### 1.22 `v0.4.0-rc.12`：CSS Zen Garden #110 滚动面板展开（rc.13 已改为续页方案）

- **修复**（`userscript/src/visual.ts`）：内层 `overflow:auto` 滚动面板就地展开到完整滚动高度，同步拉伸其后不透明背景壳，并把底部绝对定位装饰/页脚条下移相同位移，采集后还原 DOM（当前实现已被 rc.13 的 `overflow:auto` 续页替换，仅代码中保留非页面壳判定与回归）。
- **测试与版本**：`v040-crop-width-rc5.test.mjs` 新增 rc.12 1 项（inner scroll panel expands to full scroll height, stretches backdrop, shifts bottom decorations and restores）；版本同步 `0.4.0-rc.12`（`versionCode=52`）。`benchmark/v040/results/benchmark-v2.json` 更新为 `version=0.4.0-rc.12`（`generatedAt=2026-12-31T22:25:48Z`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`，非原始证据包重跑；无 `verifier/runs` 新编号）。

### 1.23 `v0.4.0-rc.13`：CSS Zen Garden 保真修复、堆叠上下文全局排序与 `overflow:auto` 续页

- **版本**：`versionName=0.4.0-rc.13` / `versionCode=53`；脚本 `@version 0.4.0-rc.13`，桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.13`。
- **修复**：
  - 全局堆叠上下文排序：按真实 CSS 2.1 Appendix E 堆叠上下文树全局排序（`.extra1 z-index:2` 女孩不再被 `.extra3 z-index:0` 纸面盖住，腿部恢复；同一上下文内正文保持 DOM 阅读顺序）；
  - 字体族分类与装饰：Contract v4 新增可选 `fontFamily`（`""`/`serif`/`sans-serif`/`monospace`）、`textDecorationStyle`（`""`/`solid`/`dotted`/`dashed`/`double`）与 `Rect.strokeStyle`；Android `PreparedPage` 按 `fontFamily` 选 serif/monospace Typeface，绘制 dotted/dashed/double 文本装饰与边框，非均匀点线/虚线/双边线拆为原生线段；
  - 文本度量：monospace 链接/`abbr`、serif 粗斜体标题的字体分类与字宽按 `matrix[0]=1` 拟合（以跟踪/空格拟合推进度，不再水平压扁字形）；行内相邻文本间按几何空格补齐真实空格 glyph（修复 `ofCSS`、`ByDAVE SHEA` 粘连；Requirements 1278 个非空格字符精确一致），App 文本层保留尾随空格；
  - `abbr` 点状下划线；
  - `overflow:auto` 续页（`appendScrollPanelContinuationsForCapture`）：第 1 页保持原始 1316px 初始布局与底部地标坐标，在第 2 页强制分页点下方克隆隐藏的 Requirements/footer，保留同宽字体与链接，并使用原尺寸纸张背景壳（不拉伸原背景），采集后移除克隆；
  - 移动端 393px 视口修复：`isPageScrollContainer` 在根节点原生纵向滚动时跳过 `overflow:auto` 子树，不再触发 rc.12 就地展开，移动端预览与桌面结构一致。
- **验证（rc.13 移动端工作区快照，非本仓库编号留痕）**：
  - `userscript`：`tsc --noEmit` PASS、快照记录 TAP **375/375**；本环境（Node 22.24.0，干净克隆 `npm ci`）复跑 **369 pass / 0 fail / 6 cancelled**（全部在 `v040-round4-fixes.test.mjs`，`ERR_TEST_FAILURE: Promise resolution is still pending but the event loop has already resolved`，单独运行该文件同样复现，待复核）；
  - 增量 Gradle（`:core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug`）BUILD SUCCESSFUL；快照记录 Core 135（1 skip ADR-001）/ Bridge 43 / App 6；
  - 脚本 **574,340 B**，SHA-256 **`c575ce77a8bbc2ebbcb0551c55c3183cfb79a580d9abb3388191d1fe458be425`**，git blob `d9c9bcc9004b73b2b80fb6e45a194782bd605bd7`；`dist`==`raw` 逐字节一致；
  - APK **20,723,271 B**，SHA-256 `96aa8170…1a837`，证书 `b2e7505f…19d93ea`（与 rc.12、rc.9 均不同，安装需先卸载旧 debug 包）；badging `versionCode='53' versionName='0.4.0-rc.13'`；
  - QA 预览（verifier QA 脚本，A4 595×842、24pt 边距）：CSS Zen Garden #110 共 2 页；第 1 页 993×1316 @ s=0.55086（正文 5.51pt，35 个链接注释），第 2 页 712（10 个链接注释）；45 个注释全部为合法 URI、0 字符重叠、嵌入字形 `matrix[0]=1.0`；相对 Chromium 993×1316 视口像素 MAE 3.16（px>32 占 2.84%）；移动端 393px 预览 790×1316 + 790×712、45 annots、0 overlap；
  - **未执行（rc.13）**：完整 `clean_build`、官方 `verify_release`、`benchmark`（rc.13）、安装树门禁、OSV/STR 重扫、真机 `instrumentation`；`G1/G2/G5` 仍 `NOT_RUN`。

### 1.24 PR #7 全量审查修复（P1-1/P1-2/P2-3..P2-8/P3-9，提交 `cc22af8`，版本保持 `0.4.0-rc.13`）

- **范围**：按全量审查报告修复 P1-1/P1-2/P2-3/P2-4/P2-5/P2-6/P2-7/P2-8/P3-9 共 9 项；沿用既有语言/框架/目录结构，未做重构。
- **P1-1**：`contract-v4.ts` 新增 `normalizeHttpUrl`（按 URL 组件分别编码；合法 `%HH` 保留、坏 `%` 转 `%25`；控制/空格/凭据/超 8192 拒绝），`safeSourceUrl` 与 `structured.ts` 的 `toNativeUri` 均改用它；修复原 `URI_ALLOWED_CHARS` 含 `[]` 导致 Android `java.net.URI` 拒收的问题。
- **P1-2**：`raster-capture.ts` 转换 fixed/sticky 前 `scrollTo(0,0)` 并记录/扣除转换滚动；`structured.ts` 在进入采集前滚到顶部，`finally` 恢复初始滚动。
- **P2-3**：`OutputStore.commit` 仅在 URI 解析成功后置 finished 并注销/释放 permit；解析失败时关闭流、删除已重命名 PDF、注销任务、释放 permit 后重抛。
- **P2-4**：续页克隆对跨折线 wrapper 递归定位完全位于折线下的后代路径裁剪可见内容；无安全路径时写 `CONTINUATION_UNSUPPORTED` loss；嵌套裁剪丢失跨折线叶子记 `SCROLL_PANEL_OVERFLOW_DROPPED`。
- **P2-5**：滚动面板筛选重写为单次扫描；跳过的超溢面板一律写 `SCROLL_PANEL_OVERFLOW_DROPPED` loss（含 height<100、6×+400px 上限、无子元素、文本过短），保留 6×+400px 上限为有意产品边界、不静默丢弃。
- **P2-6**：`PreparedPage` 的 `double` 文本装饰先按 `max(thickness,0.9px)` 计算总高，再绘制上下两条分离线段（各 1/3 总高）。
- **P2-7**：删除图片 fallback 等待计时器的 `unref()`（JS 测试与 `structured.ts`），Node 22 下旧 6 项 `cancelledByParent` 不再出现。
- **P2-8**：viewport-sequence 逐帧收集 fixed 层文本与 h1–h6 标题（记录帧滚动偏移），分页组装时映射进对应页本地坐标并计入 `underlaySourceStats`。
- **P3-9**：`classifyFontFamily` 按 CSS fallback 顺序逐项判定（generic 映射、mono/serif/sans 关键词、未知 webfont 跳过，默认 sans-serif）。
- **测试与版本**：版本保持 `0.4.0-rc.13` / `versionCode=53`（未 bump）；新增 `userscript/test/v040-round10-review-fixes.test.mjs`（8 项）、`core/.../UrlNormalizationFixtureTest.kt`（2 项）、`app/.../OutputStoreTransactionTest.kt`（2 项）；`app` 新增 test-only `org.robolectric:robolectric:4.14.1`（与 core 同版本）并更新 `app/gradle.lockfile`。
- **真实结果（本机 Node 22.24.0 / JDK 17 / Gradle 8.11.1）**：`npm run build`、`npm run typecheck` exit 0；`npm test` TAP **383/383**（0 fail / 0 skipped / 0 cancelled）；`gradle :core:testDebugUnitTest :app:testDebugUnitTest :bridge:testDebugUnitTest` BUILD SUCCESSFUL：Core 139（1 skip ADR-001）/ Bridge 43 / App 8。
- **脚本指纹**：**584,633 B**，SHA-256 **`1f3fa90470cfd9380b016911977fa6cb47422d3dc637c56eef878c1d1d2a72a3`**，git blob `d1d7d35bec9e855acb1476ffe0e355f98e8e7262`（`dist`==`raw`）。
- **未重跑**：`clean_build`/`verify_release`/`benchmark`/安装树门禁/OSV-STR 与真机 instrumentation（`verifier/runs` 最新 425、benchmark 最新 rc.12、profile `paths` 仍 423/424）；发布前须以 ≥426 新编号整套重跑。

### 1.25 `v0.4.0-rc.14`：滚动容器彻底展开开关

- **版本**：App `0.4.0-rc.14`（versionCode 54）、桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.14`、脚本 `@version 0.4.0-rc.14` / `SCRIPT_VERSION=0.4.0-rc.14`；Contract 仍为 v4。
- **新增选项**：油猴菜单「滚动容器彻底展开：开关（点击切换）」，持久化 GM 键 `thoroughScrollContainerExpansion`（默认 `false`）。
  - 开启：语义模式捕获时调用 `expandScrollablePanelsForCapture`——把内部 `overflow:auto/scroll` 面板原地展开到 `scrollHeight`、`overflow:visible`，同步拉高覆盖它的背景壳（`background-size:100% 100%`）并按位移下推底部绝对定位装饰/页脚，释放全部被裁剪的溢出文字；采集结束恢复原 DOM，并在 `warnings` 记录展开容器数量。
  - 关闭：首屏保持当前可见布局，隐藏内容以续页克隆追加到分页点之后，不拉伸背景、不移位地标。
- **测试**：新增 `userscript/test/v040-rc14-scroll-toggle.test.mjs` 4 项（默认值/存储读取、菜单切换持久化、原地展开与还原、主流程把开关传入结构化捕获）；`npm test` TAP **387/387**；`tsc --noEmit` PASS；JVM Core 139（1 skip）/ Bridge 43 / App 8。
- **本机构建产物**：APK 20,593,010 B，SHA-256 `310e8c1e…3a0e68`，debug 证书 `f4454d9c…c58892ba`；脚本 594,944 B，SHA-256 `41792005…5346da`，与 APK 内 `res/raw` 逐字节一致。

### 1.26 `v0.4.0-rc.15`：五份 PDF 保真度报告缺陷修复

- **版本**：App `0.4.0-rc.15`（versionCode 55）、桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.15`、脚本 `@version 0.4.0-rc.15` / `SCRIPT_VERSION=0.4.0-rc.15`；Contract 仍为 v4。
- **#219 内部滚动 body 全文丢失**：`findExpandableScrollContainers` 把 `document.body` 自身纳入页面滚动壳扫描；body 命中时以 `root-scroll` 规则解除 `position:absolute; top:0; bottom:0` 的视口约束并 `position:static` + `height:auto` + `overflow:visible`，同时修复重复 `mark` 还原残留。实采 CSS Zen Garden #219：3 页、316 元素、270 段文本（3,835 非空白字符）、38/38 链接（修复前 3 页仅 76/1/1 元素、2 个链接，全文 94.3% 丢失）。
- **#189 纯色底层被透明背景图覆盖**：复杂背景/降级位图分支先为不透明 `background-color` 记录独立矢量 `rect`（按装饰框/圆角/裁剪），再叠加 RGBA fallback；#189 契约现含 `.summary`/`.sidebar`/右栏 6 个黑色底矩形，黑底/金文对比度恢复。
- **#189/#216 `fi` 连字叠印**：`PreparedPage` 新增 `PDF_TEXT_NO_LIGATURES="'liga' 0, 'clig' 0, 'dlig' 0, 'hlig' 0"` 与 `newPdfTextPaint()`，StructuredTextOp、VisualTextOp、表单外观及 `exactGlyphAdvances` 测量 paint 统一禁用连字；新增 Kotlin 回归 `LigatureDisableTest`。
- **Font Awesome 输入框占位符丢失**：空值 `<input>/<textarea>` 仍导出 AcroForm 字段，但不再把其静态占位符文本当作重复值剔除（#147 互斥仅对非空 value 生效）；实采契约出现 `Search 65,928 icons...` 文本 + 空值字段 `icons-search`。
- **合法 href 内部空格误杀**：链接过滤仅拒绝 C0 控制字符/DEL，允许内部空格并交由 WHATWG URL 归一化为 `%20`；实采 Font Awesome 9 个 Google Maps 城市链接全部恢复（链接 51→60）。`mailto:`/`tel:` 仍按既有安全契约拒绝；不可见 sr-only `#main-content` 跳过链接保持不输出。
- **验证**：`npm run typecheck` PASS；`npm test` TAP **391/391**（新增 `v040-fidelity-report-fixes.test.mjs` 4 项）；Gradle `:core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug` BUILD SUCCESSFUL：Core **140**（1 skip ADR-001）/ Bridge 43 / App 8。
- **本机构建产物**：APK **20,593,354 B**，SHA-256 `5b0e4b82e4e4454e55dc0437ff8e6a9a3d5d2dc6b4b4a9d868e40f98ba1d41a2`，debug 证书 `f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`；脚本 **596,919 B**，SHA-256 `0013fa0fb5be4d10f7354133fbaea1d1eaffc749b4215594497b256204ea0a19`，git blob `c21ce56b0607a59fea2fd0c75b95fc8c2f1ca52f`，与 APK 内 `res/raw` 逐字节一致。

### 1.27 `v0.4.0-rc.16`：rc.15 残余缺陷报告里的有效方案落地

- **版本**：App `0.4.0-rc.16`（versionCode 56）、桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.16`、脚本 `@version 0.4.0-rc.16` / `SCRIPT_VERSION=0.4.0-rc.16`；Contract 仍为 v4。
- **行带切分（修复 #216/#219 跳行）**：`visual.ts` 的 `textNodeLines` 改为对文本节点 `selectNodeContents().getClientRects()` 按 centerY 聚类行带，逐字符前向游标分带、空白不推进游标、过滤 `::first-letter` 等超高框；每个行带只对同带字符取矩形，文本与几何同源；不再用逐行二分会漏行/串行。
- **恒定缩放与硬上限**：`structured.ts` 为切片规划加入 `hardCapHeight`（硬上限=理想切片高度），超高内容先按保护段边界拆块；若拆分后仍超页预算则按既有契约截断并记 `truncated=true`（不破坏 pCap）。Kotlin `PreparedPage.structuredTransform` 对正常切片恒用 `widthScale = contentWidth/sourceWidth` 且左缘恒为 `contentLeft`，仅对超出内容高 0.2% 的旧/外部超高切片保留等比缩小居中兜底。真实 Chromium 复验：本地夹具 5 页切片高度均 ≤ 理想切片高−0.5；CSS Zen Garden #219 3 页最大高 1762（≤1913.59），#216 2 页。
- **字形与装饰防御**：`usesSimpleGlyphAdvances` 增加 `paint.hasGlyph` 检查，缺字回退整段 shaping；`exactGlyphAdvances` 复制完整 `Paint` 属性并在 advance≤0 或 <0.08em 时回退；`checkFallbackBlank` 对自身有实色底（不透明或 alpha≥8）的区域只按 `meanA<6` 判空白，避免误删深色实底 fallback；复杂背景分支仅在确有实色 `baseFill` 矢量矩形时传 `omitRootBackgroundColor`，防止半透明底色叠绘两次。
- **滚动壳与字体就绪**：`root-scroll` 从 `position:static` 改为 `position:relative` 并清空四边偏移，保持绝对定位子孙包含块不漂移；`preparePage` 在 hydration 后、首次量高前有界可取消等待 `document.fonts.ready`（上限 min(2500ms, 剩余预算)）。
- **链接**：新增 `normalizeLinkActionUri` 与 Kotlin 对应校验，支持安全的 `mailto:`（无 userinfo/#fragment/控制符、地址含 `@` 且无 `/`、query 合法百分号编码）与 `tel:`（`[+0-9()*#.\-]{3,40}`），拒绝注入形式；链接可见性改为自身或可见 aria-hidden 跑马灯文本可见，不再丢弃 `pointer-events:none` 的可见链接，保留 `aria-disabled` 跳过；同页锚点忽略 query，零尺寸 `<a id>` 目标合法。
- **未采纳**：§8 F.1–F.3（AcroForm placeholder `/AP`、SELECT label/空 `/AP`/`/DA` CJK）、§6.2/6.3 契约扩展（`StructuredRect` clip/radii）、§6.4 页码开关、§9.2/9.3（滚动账本、ARIA 手风琴、轮播策略）、§7.4 native `droppedFragments` 统计与阈值换算、§9.4 structured 入口双保险、`pdf_blitzkrieg_qc.py` 发版抽检接入——均需契约/原生大改或超出本轮零回归边界，留待后续迭代。
- **验证**：`npm run typecheck` PASS；`npm test` TAP **396/396**（新增 `v040-rc16-fixes.test.mjs` 5 项）；Gradle `:core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug` BUILD SUCCESSFUL：Core **142**（1 skip ADR-001）/ Bridge 43 / App 8；新增 Kotlin 回归 2 项（`DirectLinkValidationTest#mailtoAndTelLinkActionsAreAcceptedWhileInjectedFormsAreRejected`、`StructuredPagePreparerTest#normalSlicesKeepOneConstantWidthScaleAndLeftEdge`）。
- **本机构建产物**：APK **20,595,602 B**，SHA-256 `36ac9a980fa495df51f9af0af83c6b73275e52eee9a520531a8a812dfe1fe211`，debug 证书 `f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`；脚本 **602,253 B**，SHA-256 `83b7bbe161f5307bb660d42e912693f3de5616ad56d3a5a9d5f81c6d449d75d6`，git blob `7719cafe6bdb3aa3ecebde3dfbc6d5c4043ca952`，与 APK 内 `res/raw` 逐字节一致。

### 1.28 `v0.4.0-rc.17`：GitHub 分支表表头错位修复

- **版本**：App `0.4.0-rc.17`（versionCode 57）、桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.17`、脚本 `@version 0.4.0-rc.17` / `SCRIPT_VERSION=0.4.0-rc.17`；Contract 仍为 v4。
- **根因**：GitHub 分支页使用 `table { display:grid }` + `thead/tbody/tr { grid-template-columns:subgrid }`，窄视口/content 列宽不足时 `.TableOverflowWrapper` 横向溢出；结构化采集的 `linearizeHorizontalRailsForCapture` 把该横向滚动容器误判为卡片轮播轨道，将 `thead tr` 重写为 `repeat(auto-fit, minmax(300px,1fr))` 网格，导致表头单元格折成多行、列与数据行错位、表格高度异常。
- **修复**：`visual.ts` 的横向滚动轨道识别新增表结构护栏：横向滚动容器及其祖先/内部若命中 `table/thead/tbody/tfoot/tr/th/td` 或 `role=table/grid/rowgroup/row/columnheader/cell/gridcell`，直接跳过；`findCardTrack` 候选轨道同步排除表结构节点。普通卡片轮播行为保持不变。
- **验证**：真实 Chromium 在 `https://github.com/YDW99/PDF-Blitzkrieg/branches` 900px 视口（表格容器 `clientWidth=612, scrollWidth=853` 触发溢出）下复验：修复前 `Branch/Updated` 同行、`Pull request` 折到下一行；修复后 `Branch/Updated/Check status` 同为 y=294.5，第二张表同为 y=425.5，表头单元格与数据列对齐。新增 JS 回归 1 项；`npm run typecheck` PASS；`npm test` TAP **397/397**；Gradle `:core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug` BUILD SUCCESSFUL：Core 142（1 skip）/ Bridge 43 / App 8。
- **本机构建产物**：APK **20,595,726 B**，SHA-256 `88d883b7cc542e903771a6c270078e7e940d3752f4db615b0ad0011ccca1a8ef`，debug 证书 `f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`；脚本 **602,684 B**，SHA-256 `91a8ca8cadb0a20b7c87344da3394cb867004da85fc0cf274e3eeb6909c2cb5f`，git blob `34a6dba7c5d01b9ad9b6a6b68eb3643cd5f52c76`，与 APK 内 `res/raw` 逐字节一致。

### 1.29 语义保真优化报告 OP-1.1~1.8 落地（v0.4.0-rc.18，2027-01-02）

本轮按《语义保真优化报告》与《PDF_Blitzkrieg_进度恢复指南_精简版_2027-01-02》逐项落地 OP-1.1~1.8，版本升 `0.4.0-rc.18`（versionCode 58）。核心改动：

- **OP-1.1 代理对安全截断**：按码点边界截断，避免把 emoji/扩展平面字符切成孤立代理项（surrogate 残片）。
- **OP-1.2 移除错误的 `sortedSet` 排除（与 OP-1.3/1.7 捆绑）**：旧逻辑把含空白页/跨行的元素整体排除出排序，会把问题页洗成假 PASS；已删除该排除，保留真实问题进入账本。
- **OP-1.3 空白页提前记账**：空白页在采集阶段即记 `BLANK_PAGE`（M6、warn 级别、恒带正宽高 bbox、明细上限 2000、计数守恒）；`attStatus` 改为 `finalLosses.length===0 && textBboxCrossings===0 && emptyPages===0 ? "PASS":"PARTIAL"`。空白页本体仍生成（实质达标依赖 OP-2.2），本轮不删页。
- **OP-1.4 标题先可见过滤再限 2000 且用 `innerText`**：避免不可见标题占位挤占上限、避免 `textContent` 带入隐藏噪声。
- **OP-1.5 滚动面板续页账本/恢复/克隆测量**：续页克隆与恢复更稳健，面板测量以真实可见内容为准。
- **OP-1.6 链接账本与 pt 阈值对齐、`<base>` 修正、预算分母修正**：链接面积/字号阈值与 PDF pt 口径一致；`<base href>` 参与相对链接解析；链接预算分母按真实可用面积计算。
- **OP-1.7 `<tr>` 原子软保护**：表格行不被跨页拆散，无法安全拆分时记 loss 而非硬切。
- **OP-1.8 下拉静态文本互斥**：静态展示文本与可编辑 `value` 口径互斥，不改动表单 value 语义。

**已知残留（如实披露）**：空白页本体仍输出（OP-2.2 待做）；滚动续页在个别面板可能重复一行（OP-2.3）；`visual.ts` 短高差面板静默洞未处理；原生 `validateAttestation` 目前仅硬拦 `textBboxCrossings>0`，不独立拒绝 `blankPages>0` 或非空 `finalLosses`，原生加固留待后续。本轮无新增测试（TAP 仍 397/397，仅版本串与既有断言同步）；JVM Core 142（1 skip RobolectricPdfSpike）/Bridge 43/App 8。

### 1.30 PR #7 SonarCloud 质量门修复（v0.4.0-rc.18，2027-01-02）

PR #7 的 `SonarCloud Code Analysis` 在 rc.18 推送后为 **failure**，机器人评论指出唯一失败条件为 `C Reliability Rating on New Code`（要求 ≥ A）。Issues 导出（`Issues-6bb19ca0.pdf`，8 条，全部 **Reliability / Medium / Open**，全部位于生成的 `app/src/main/res/raw/blitzkrieg_extractor_user.js`）逐条映射回源码 `userscript/src` 甄别：**8 条均为真实问题（无误报）**，在源码修复后重建 `dist`/`raw`（不手改生成脚本）：

- **`structured.ts`（6 处，bundle L5272–L5883）**
  - `Prefer Number.parseFloat over parseFloat`（L5272）：表单字号 `parseFloat(cs.fontSize || "")` → `Number.parseFloat(cs.fontSize || "")`，语义等价。
  - `Simplify this regular expression ... super-linear`（L5379）：`clipPathIsFullRect` 的 `cp.slice(6,-1).split(/\s+round\s+/i)` 潜在回溯 → 先 `replace(/\s+/g," ").trim()` 归一化空白后 `split(" round ")[0].trim()`（`cp` 已小写，语义等价、无回溯）。
  - `Simplify this regular expression ... super-linear`（L5702）：`parseCssColorRgba` 的 `/^rgba?\(\s*([^)]*)\)$/i` 中 `\s*` 与 `[^)]*` 存在歧义回溯 → 去掉 `\s*`，改 `/^rgba?\(([^)]*)\)$/i`（捕获组仍按空白/逗号切分）。
  - 同规则（L5802 / L5851）：两处渐变角度 `/^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)$/`（后者带 `/i`）中 `\d+\.?\d*` 有歧义回溯 → 改 `\d+(?:\.\d*)?`，同语言且无回溯。
  - `Remove this assignment of "i"`（L5883）：`rawStops` 插值循环内 `i = j - 1;` 之后 `continue` 本就跳过已消费的 stop，属冗余赋值 → 删除，语义不变。
- **`raster-capture.ts`（2 处，bundle L10730 / L10774）**
  - `Remove this "!==" check; it will always be true`：`sliceFrameIndex` 类型为 `number | null`，`sliceFrameIndex !== undefined` 恒真 → 删除该半句，保留 `!== null` 判断。
- **未改动的旧代码（避免把旧行变成新代码问题）**：`structured.ts` 中另有两条同形 `/^rgba?\(\s*([^)]*)\)$/i`（`parseCssColorRgba` 之外的历史函数，与 `main` 基线 `3146d21` 同文），SonarCloud 未报（非新代码），本轮未改。

**验证（修复后复跑）**：`npm run typecheck` PASS；`npm test` TAP **397/397**（0 fail / 0 cancelled，修复轮无新增用例）；Gradle `:app:assembleDebug` BUILD SUCCESSFUL（删旧输出重打，APK 无增量残留），`:core:testDebugUnitTest :bridge:testDebugUnitTest :app:testDebugUnitTest` BUILD SUCCESSFUL（Core 142 / Bridge 43 / App 8，未改 Kotlin）。重建产物：脚本 **610,989 B**、SHA-256 `922740c810e70997504e7445f7e168de86feace00d7d144bc4a1e73ce106c246`、git blob `a7b0f225670e39f03f26e8afea4881a0b40a6dc3`；APK **20,597,594 B**、SHA-256 `d71feebbd84631587e47d1ee83064ddfa7493244ef0dc20767051d7b239e7445`（证书同 rc.18 `f4454d9c…92ba`，可从 rc.16+ 覆盖安装；内嵌 `res/raw` 与新 `dist` 逐字节一致）。修复前 rc.18 指纹：脚本 611,031 B / `90b3a112…b3930` / blob `803ca5b9…`，APK 20,597,594 B / `accabd35…e46451`。质量门是否转绿以推送后 SonarCloud 重分析结果为准。

### 2. 最新候选实测与快照证据（rc.18，如实区分“已执行/未重跑”）

| 验收层 | 实测结果 | 证据位置 |
|---|---|---|
| 版本同步 | App `versionName=0.4.0-rc.18` / `versionCode=58`；桥 `EXPECTED_SCRIPT_VERSION=0.4.0-rc.18`；脚本 `@version`/`SCRIPT_VERSION` 同步；`package.json`、Gradle 与既有版本断言一致 | `app/build.gradle.kts`、`JobStore.kt`、`userscript/src/meta.js`、`userscript/package.json`、`userscript/src/` 测试断言 |
| TS / TAP | `tsc --noEmit` PASS；本机 Node 22.24.0 复跑 TAP **397/397**（0 fail / 0 cancelled；SonarCloud 修复轮复跑，无新增用例，rc.14–rc.17 回归保留） | 本次复跑；无 `verifier/runs` 新编号 |
| 油猴脚本 | **610,989 B**，SHA-256 **`922740c810e70997504e7445f7e168de86feace00d7d144bc4a1e73ce106c246`**，git blob `a7b0f225670e39f03f26e8afea4881a0b40a6dc3`（SonarCloud 修复后重建；修复前 611,031 B / `90b3a112…b3930`）；`dist`==`raw`==APK 内嵌逐字节一致 | `sha256sum` / `git hash-object` / `cmp` |
| JVM 构建 | 本机 Gradle BUILD SUCCESSFUL（修复后复跑，未改 Kotlin）；Core **142**（skip 1 ADR-001）/ Bridge **43** / App **8** | 本次实测 XML；`verifier/releases/v0.4.0-rc.1.json` `unitTests` |
| APK / 证书 / badging | **20,597,594 B**，SHA-256 `d71feebbd84631587e47d1ee83064ddfa7493244ef0dc20767051d7b239e7445`（SonarCloud 修复后重建；修复前 `accabd35…e46451`）；证书 `f4454d9cb1ae07bb6655613a252ddb868bebfb280f12895c5fc44160c58892ba`（与 rc.16 起相同，可从 rc.16+ 覆盖安装）；`versionCode='58' versionName='0.4.0-rc.18'`，minSdk 26/targetSdk 35；仅 v2 签名（v1/v3 关闭，minSdk 26 下可安装，非回归） | `verifier/releases/v0.4.0-rc.1.json` (`apk`)；`aapt2`/`apksigner` |
| 真实 Chromium 复验（rc.18） | **本轮未重跑**（无新浏览器探针/无真实站点复采）；rc.17 的 GitHub branches 900px 复验（表头 y=294.5/425.5 对齐）作为历史证据保留，不冒充 rc.18 实测 | 本地 Chromium（rc.17 历史） |
| QA 预览（CSS Zen Garden #110，历史 rc.13） | 2 页；第 1 页 993×1316 @ s=0.55086、35 annots；第 2 页 712、10 annots；45 annots 全部合法 URI、0 字符重叠、`matrix[0]=1.0`；像素 MAE 3.16（px>32 2.84%）；移动端 393px 预览 790×1316 + 790×712、45 annots、0 overlap | `verifier/releases/v0.4.0-rc.1.json` `containerRebuildNote`；仓库根预览 PDF |
| clean_build / verify_release | **rc.18 未重跑**；`verifier/runs` 最新仍为 rc.10 的 `423`/`424`（`localOk=true`、113 输入；verify_release 8/9 PASS、唯一 `protected_117` `changed=0, missing=52`、device `NOT_RUN`、`result="FAIL"`） | `verifier/runs/423-v040-*`、`424-v040-*` |
| 安装树门禁 / 安全供应链 | rc.18 未重跑；rc.10 快照记录：安装树门禁 exit 0（69 包）、OSV `cleanRuntime=true`/0 runtime finding、4 条 `ws@8.23.1` 开发依赖公告致 `cleanExecutableScopes=false`、STR 15 pass + 5 na + 2 fail、metadata 65 条披露 | `verifier/runs/425-v040-*`、`cve-scan.json`、`security-audit.json`（rc.10） |
| benchmark-v2 | 最新结果文件为 rc.12（`version=0.4.0-rc.12`，`generatedAt=2026-12-31T22:25:48Z`，样本 9/9、负面 4/4、模式面 4/4、`W2_GO`、`cdpSessionRebuilds=0`、A6 `0.5657708628005658`、A7 `mad255=0.0`，非原始证据包重跑）；rc.13–rc.18 未重跑、无新编号 | `benchmark/v040/results/benchmark-v2.json` |
| 发布状态 | 最新已发布 prerelease 仍为 `v0.4.0-rc.9`（2026-12-31）；`rc.10`–`rc.18` 未打 tag、未建 Release、未同步分发仓 | GitHub Releases / 分发仓 |

### 3. 关于官方验证器 `missing=52` 的精确事实（不改冻结工具、不伪造文件）

- `verifier/releases/evidence-baseline.json` 列出 **655** 个历史路径。逐一与 `git ls-files` 取交集实测：**603 项是 git 跟踪的历史文件**，本机磁盘上全部存在且 **603/603 大小与 SHA-256 与基线完全一致（`changed=0`）**；`117-v016-portal-contract.json` 哈希与无末尾换行检查也通过。
- 其余 **52 项从未进入 git 历史**（在 `git rev-list --all --objects` 中命中数为 **0**，`git ls-files` 不含它们）：15 个是被 `.gitignore` 忽略的 `benchmark/results/**/*.pdf`，37 个是早期 `verifier/runs/` 截图/PDF/日志。它们是原作者机器上的本地产物，历史 `351` 的 `baselineMissing=0` 是在仍保留那些本地产物的机器上跑出的；在任何 fresh git clone 中这 52 个文件都不存在（`missing=52`）。
- 我们**没有修改** `verifier/tool/verify_release.py`、`clean_build.py`、`verify_artifact.py`、`v1..v6`、`evidence-baseline.json` 或历史 `v0.3.*.json`（这些冻结文件与历史 profile 的 `git diff` 全部为 **0**），也**不伪造**这 52 个文件的假字节。本轮（第八轮）只修改审查涉及的源码/测试（`MainActivity.kt`/`BridgeForegroundService.kt`/`PairingPolicy.kt`/`PairingAndShareTest.kt`、`structured.ts`/`raster-capture.ts` 及测试）、活跃基准工具与测试（`bench_common.py`、`run_benchmark_v2.py`、`test_bench_helpers.py`）、`test_tool.py` 与新增 `verify_node_modules_install.py`、重生成 bundle 与重导 parity、真实 OSV 重扫结果、文档/profile 与新增 `387`–`390` 留痕（`fingerprint.py`/`export_runtime_gavs.py`/`cve_scan.py`/`security_audit.py` 逻辑本轮未改）。官方 `verify_release.py` 原样跑会在 `protected_117` 如实输出 `FAIL`（`result="FAIL"`），连同 `G1/G2/G5/instrumentation NOT_RUN` 指向 **“证据不足，暂不能准出/关单”**。
- 运行留痕演进（全部新编号追加，旧记录不覆盖）：历史 `352`–`386` 全部原样保留（含第五轮 `378`–`380`、第六轮 `381`–`383`、第七轮 `384`–`386`）。本轮第八轮修复新跑 benchmark **`387-v040-run-benchmark-v2`**、干净构建 **`388-v040`**、官方 `verify_release.py` **`389-v040`** 与显式 npm 安装树门禁 **`390-v040-verify-node-modules-install`**。 随后用户授权的 `rc.3` 发布绑定了 `01c5f29`（不新增 run 编号）。本轮（第 9 轮语义改进）新跑 **`391`**（benchmark）、**`392`**（干净构建）、**`393`**（官方验收）、**`394`**（安装树门禁），活跃 profile 已更新绑定 `392`/`393`（本地新构建未上传 Release，`rc.3` tag/资产与分发仓仍未动）。 本轮（④⑤ 真机反馈修复）新跑 **`395`**（benchmark）、**`396`**（干净构建）、**`397`**（官方验收）、**`398`**（安装树门禁），活跃 profile 已更新绑定 `396`/`397`（113 个输入，本地新构建仍未上传 Release，`rc.3` tag/资产与分发仓继续未动）。活跃 profile 绑定 `388`/`389`（本地干净构建 APK SHA `f9dff3261e8e23f6259e318c7008b5ceaa5136b2a79b28640c996b670a3331cf`，**未上传 Release**）；`v0.4.0-rc.1`/`v0.4.0-rc.2` tag、prerelease 资产与分发仓全部未动。`364`/`365` 浏览器 E2E 仍为源码 `28317d6` 的历史凭证（本轮未重跑）。回填只改文档/profile，跑后复核 `collect_build_inputs` 与 `inputManifest` **112 文件完全一致**。后续 rc.6（`403`–`406`）、rc.7（`408`/`410`–`412`，`407`/`409` 环境失败留痕保留）、rc.8（`413`–`416`）与 rc.9（`417` benchmark、`418` 工具通道中断的 userscript 部分日志、`419` clean_build、`420` verify_release、`421` 安装树门禁）均以新编号追加、旧留痕原样保留；rc.9 活跃 profile 绑定 `419`/`420`。 rc.10（`422` benchmark、`423` clean_build、`424` verify_release、`425` 安装树门禁）同样使用新编号追加、旧留痕原样保留；rc.10 活跃 profile 绑定 `423`/`424`。 rc.11–rc.18（`b5b1e04`/`ab440f2`/`5d3b6e2`/`4a3bef1`/`b25bf6b`/rc.14/`7c7e4d3`/`4ed85ad`/`e51ed83`/rc.18 代码提交）未新增 `verifier/runs` 编号留痕；`benchmark-v2.json` 在 rc.11/rc.12 更新（现为 `0.4.0-rc.12`）；rc.18 发布前须用新编号（≥426）整套重跑 benchmark / clean_build / verify_release / 安装树门禁。

### 4. 与 v0.3.34 的关系

- 下方“一、v0.3.34 当前交付与哈希”及后续 v0.3.x 段落为**历史基线记录**（描述远端 `main` 上的 v0.3.34 状态，其中“当前”指历史批次），保留原文供审计；v0.4.0-rc.1 在特性分支上以 Contract v4 **取代** v1/v2/v3 默认与解析兼容，不再沿用旧兼容行为。
- 分发仓当前已发布固定提交脚本 `scriptCommit`（本轮已同步的 `rc.9` 快照，两次提交）：**`eb29ab36065996fd8fadfafdc51e1979024ada40`**；分发仓 Commit 2 **`0a5cef75a20c3819b1115794475132f194b63f87`**（当前 `main` HEAD）的 README 固定指向该 `scriptCommit`。分发仓该脚本为 **531,954 B**、SHA-256 **`04bd86860c630c544c5e902e1048ae427f83162fd3e071a06751a98617ed1f73`**、Git blob `1fc9a23ed4a96c19e21bc3094f3efa36dab30a39`，与已发布 `v0.4.0-rc.9` APK 内嵌脚本一致（API 与 jsDelivr/Raw 下载回读均通过）。分发仓当前固定安装地址：
  - jsDelivr 优先：`https://cdn.jsdelivr.net/gh/YDW99/PDF-Blitzkrieg-Userscript@eb29ab36065996fd8fadfafdc51e1979024ada40/Blitzkrieg-Extractor.user.js`
  - GitHub Raw 备用：`https://raw.githubusercontent.com/YDW99/PDF-Blitzkrieg-Userscript/eb29ab36065996fd8fadfafdc51e1979024ada40/Blitzkrieg-Extractor.user.js`
  - 历史已发布快照（提交与链接全部原样保留未动）：
    - 上一轮 `rc.8` 快照：`scriptCommit` `169b8131fb07c66ba4e06183a2fd31c01af12d30`（README 提交 `be08330977f12f7cec167b5759ce07e8d8ffb90a`），529,616 B，SHA `006dfbcbd80f8b7e1daae4c24a3e96cccc577ba11970177f84a28405465c4311`
    - `rc.7` 快照：`scriptCommit` `eb4780bcc345766d8a98026f9f8903c5ca152eda`（README 提交 `5670014bfcc940bb7ac8219d1d327ef39b3cb5da`），527,038 B，SHA `f8b8ca6155f89fd23e09fbb34ec29fa2bac62d6494e48a4127bd61da4bc4c077`
    - `rc.6` 快照：`scriptCommit` `6b0b9c3fc83557dbcf9eda8131b3f10412d9c8ee`（README 提交 `3153eca53363a25f3a27e28c9e2ec6878281db2d`），522,429 B，SHA `a279bdc04ed1aef9bf972e610a79e66475ec288993ba6c03b891e541b8d129f7`
    - `rc.5` 快照：`scriptCommit` `695b0bd23ccd0da7b8534cc1f6bb4dbafda52b62`（README 提交 `76d1c1400d9b38b655fb37f355ad73be2e267124`），502,412 B，SHA `f8661497b578a3dfbb1456ac213df7afa1d63c8d73d8417acffc0ce22ec20179`
    - `rc.4` 快照：`scriptCommit` `7d5bd62f91cf083818301ad9a5f3c128795d403c`（README 提交 `dd963c2bc6b9d2cf41095283a4d061a7467cf39e`），501,973 B，SHA `e6369e822e09e6ccfaf5808d5b99ed25b230a4fc601c3a4c91f7a5d9f3b08d04`
    - `rc.3` 快照：`scriptCommit` `26857cb49683f5fa5e463a42a46e85a7119f3840`（README 提交 `f1a83a2770a425005e7aade705ea8f26f50cfa3f`），489,564 B，SHA `00bf62a2e5276290bfb43c10a035b59db9084efd13d2f8692ac92491c3f09325`
    - `rc.2` 快照：`scriptCommit` `999df0a485b657fb9648845c627c6236718c2087`（README 提交 `7036791c1cb1cad3769269f9df1186de6cdcd0f0`），439,195 B，SHA `99b7e19917b84bfc64c0fab49941bb9b8923da73ad68a2f52eb8b14817b69063`
    - `rc.1` 快照：`scriptCommit` `64a5a67dfe4d3b0694df6940833560c70a0ef2d2`，417,077 B，SHA `d0167b91aee9e911a4048e001525ba0c907396175941af0bbee4e910dc2ba10d`
  - 安装要求：`rc.9` 必须与 App **`0.4.0-rc.9`**（Contract v4，`EXPECTED_SCRIPT_VERSION=0.4.0-rc.9`）搭配使用；旧 App 与旧脚本互不兼容。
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
| `userscript/` | 油猴脚本 TypeScript 源码（`src/`）、构建/校验脚本（`scripts/`）、测试（`test/`，35 个 `*.test.mjs`）、`dist/` 构建产物 |
| `benchmark/` | 基准工具：`inspector`（Java 依赖报告/检查）、`runner`（`com.android.test` 仪器基准）、`puppeteer` 采集脚本、历史结果 |
| `verifier/` | 发布验收：`tool/verify_release.py`（活跃）、冻结的 `v1..v6`、`releases/v0.3.*.json` 记录、`runs/` 历史证据 |
| `docs/` | 契约与桥接口、支持矩阵与 LNA、发布检查、ADR（含 `ADR-002-开源许可与CLA策略.md`） |
| `.github/workflows/license-compliance.yml` | CI 合规门禁：`gradle licensesCheck` + `reuse lint` |

## 四、构建与测试

环境：JDK 17、Android SDK（platform 35 / build-tools 35.0.0，另需 build-tools 34.0.0）、Gradle 8.14.9（实测）、Node **≥ 22.12**（`userscript/package.json` `engines.node` 明确钉为 `>=22.12.0`，因为 `parse5@8.1.1` 在 Node 22.0–22.11 的 jsdom ESM 加载会失败；实测使用 Node 24.1.0）。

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
- 文档（`docs/**`、本 README、`CONTRIBUTING.md`）：**CC-BY-4.0**（`LICENSES/CC-BY-4.0.txt`）。
- 贡献：采用 DCO（`git commit -s`），当前**不要求 CLA**；贡献即按 MPL-2.0 授权。详见 `CONTRIBUTING.md`。
- 依赖清单：`NOTICE`；第三方组件完整声明见 `core/src/main/assets/third_party_notices.txt` 与内嵌字体 OFL 文本 `assets/blitzkrieg_text_OFL.txt`。
- 合规文件：`LICENSE`、`LICENSES/`、`NOTICE`、`REUSE.toml`（REUSE 3.3 标注）、`.license-policy.yaml`（permit: Apache / MIT / BSD / MPL / ISC / CC-BY / Bouncy Castle）、`CONTRIBUTING.md`、`docs/ADR-002-开源许可与CLA策略.md`。
- 门禁：每个源码文件带 SPDX 头（`// SPDX-License-Identifier: MPL-2.0`）；油猴元数据 `@license MPL-2.0`；CI 执行 `gradle licensesCheck`（扫描 31 个生产运行时依赖，全部命中 allowlist）与 `reuse lint`。

## 六、同步状态

| 仓库 | 可见性 | v0.3.34 状态 |
|---|---|---|
| `YDW99/PDF-Blitzkrieg`（本仓库） | 公开 | `main` 已同步 v0.3.21–v0.3.34 全部源码/测试/文档/verifier 记录，并完成 MPL-2.0 开源合规落地 |
| `YDW99/PDF-Blitzkrieg-Userscript` | 公开 | 已推送 v0.3.34 脚本（固定提交链接、哈希与安装方式见其 README） |

## 七、诚实边界与已知限制

- Kotlin JVM 单测自 v0.3.17 起未重跑；v0.3.16 基线为 96/99（2 个预存失败：`PagePreparerEdgeTest.linkFragmentsAndDestinationsAreClippedToVisibleContentTransform`、`StructuredPagePreparerTest.uniformScaleIsIndependentOfSliceHeight`）。
- Android 设备/instrumentation、真实阅读器文本选择/链接点击、原生打印能力矩阵、benchmark 真实 Edge 同条件性能对比均为 `NOT_RUN`。
- `core/tools/` 字体构建脚本依赖上游 Noto/Source Han 字体；OTF 为二进制可复现产物。
- 历史验收证据冻结在 `verifier/v1..v6` 与 `verifier/runs/`；新验收逻辑只改 `verifier/tool/`。
