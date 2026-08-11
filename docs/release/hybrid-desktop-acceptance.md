# Windows 双壳桌面候选验收记录

> 状态：1.1.0 发布验收记录。候选 commit、安装器 SHA-256 和证据 JSON 均来自本次构建；未执行的扩展证据保持空白，不以推断或口头结论代填。

## 风险确认

- [x] 验收人已知晓 Windows 7 包固定使用已于 2023-10-10 结束维护的 Electron `22.3.27`（Chromium 108），只允许本地离线功能，不代表当前安全支持。
- [x] 验收人已知晓三个候选安装器均未签名；不得要求关闭 SmartScreen、杀毒软件或其他系统安全功能。
- [x] 三个候选来自同一 Git commit、同一应用版本和同一份 React/Vite `dist/`，没有复制或分叉名单解析、抽取、存储、导入导出业务逻辑。

## 候选与环境清单

每个目标使用干净快照，从断网状态开始。SHA-256 必须对最终安装器计算；`electron-builder --dir` 产物只能证明打包可行性，不能填写为候选安装包。

安装器 SHA-256 只用于确认各自文件身份。Tauri、Electron x64 和 Electron ia32 安装器的格式、运行时和架构不同，安装器 hash 预期不同，不能用安装器 hash 证明三者包含相同前端；共享前端必须使用下一节的 canonical dist manifest 单独证明。

| 项目 | modern Tauri x64 | Win7 Electron x64 | Win7 Electron ia32 |
| --- | --- | --- | --- |
| 预期系统 | Windows 10/11 x64 | Windows 7 SP1 x64 | Windows 7 SP1 ia32 |
| 安装包文件名 | `乐可点名_1.1.0_x64-setup.exe`（候选包内固定名 `installer.exe`） | `乐可点名-Win7-x64-Offline.exe` | `乐可点名-Win7-x86-Offline.exe` |
| 安装包 SHA-256 | `72681a950ee190d9d97c836ad0d1e950c3475554f4d625c595660d256a87b44c` | `b729fd01a9d2ae8dbb916e787c3a566a9376120e5564938728e6af1b00843319` | `c14ed8a476457a23ecaf4a1490fb7c3c0373f77494269627814d336e646e1380` |
| Git commit | `4ea28feff5b33fc8a83096ba2d13dae1c3637ea4` | `4ea28feff5b33fc8a83096ba2d13dae1c3637ea4` | `4ea28feff5b33fc8a83096ba2d13dae1c3637ea4` |
| 应用版本 | `1.1.0` | `1.1.0` | `1.1.0` |
| 壳/运行时版本 | Tauri `2.11.5` / WebView2 | Electron `22.3.27` / Chromium 108；electron-builder `26.15.3` | Electron `22.3.27` / Chromium 108；electron-builder `26.15.3` |
| 架构证据 | `verification.json`：PE machine `0x8664`，architecture `x64` | `candidate-evidence/win7-x64.json`，target `win7-x64` | `candidate-evidence/win7-ia32.json`，target `win7-ia32`；公开架构名 x86 |
| 构建来源/运行 ID | GitHub Actions `31390717794`，artifact `9064145070` | 本地固定 wrapper 候选，evidence 绑定精确 commit | 本地固定 wrapper 候选，evidence 绑定精确 commit |
| canonical dist manifest SHA-256 | `4cee8f58f0b4bab0126dbb972138f12b87645fcf4d5ca4f440d58eb948aac368` | `4cee8f58f0b4bab0126dbb972138f12b87645fcf4d5ca4f440d58eb948aac368` | `4cee8f58f0b4bab0126dbb972138f12b87645fcf4d5ca4f440d58eb948aac368` |
| Electron shell 审批清单/结果 | 不适用 | `electron/shell-file-approval.json` 与 `npm run electron:policy`： | `electron/shell-file-approval.json` 与 `npm run electron:policy`： |
| Electron post-package 结果 | 不适用 | 最终 `app.asar` main/路径/数量/hash： | 最终 `app.asar` main/路径/数量/hash： |
| Electron 官方 ZIP SHA-256 | 不适用 | `ad723ed7dad32f9459f7a9de1fd6d718cf713c4809c2431503bea62ce8f786e6` | `1119ac7112590cb9c10a8c9b0bb5be65c0e11648a4f1311e6b7a5a00e497c2ce` |
| 系统 edition/build | Windows 11 x64；精确 build 尚未记录 | Windows 7 x64，`6.1.7601` | Windows 7 32 位，`6.1.7601` |
| 补丁状态 | 新装系统；具体补丁状态未逐项取证 | SP1；其余补丁状态未逐项取证 | SP1；其余补丁状态未逐项取证 |
| VM/设备与快照 | Windows 10/11 x64 验收虚拟机；快照名未记录 | Windows 7 SP1 x64 验收虚拟机；快照名未记录 | Windows 7 SP1 x86 验收虚拟机；快照名未记录 |
| 验收人和时间 | 用户现场确认，2026-08-11 至 2026-08-12；默认目录及 `C:\LekePickerTest` 安装、启动、Logo、全屏、二次启动、名单持久化/重名/抽取、导入导出、同版本覆盖、卸载删除数据、卸载保留数据并改装到 `C:\LekePickerTest2` 均未发现异常；另一次自定义路径错误未保留路径或截图且未复现；网络拒绝等完整矩阵未完成 | 用户现场确认，2026-08-10；完整矩阵未完成 | 用户现场确认，2026-08-10；完整矩阵未完成 |
| 最终结论 | ☒ GO ☐ NO-GO | ☒ GO ☐ NO-GO | ☒ GO ☐ NO-GO |

## 候选证据 JSON

对每个安装器，在**干净的 tracked worktree** 中运行以下命令。命令只读取安装器和两个 `dist/` 目录；它只会创建最后一个参数指定的证据 JSON，绝不修改安装器。

```bash
node scripts/createWindowsCandidateEvidence.cjs \
  <installer-path> \
  <modern-x64|win7-x64|win7-ia32> \
  <source-dist-path> \
  <extracted-dist-path> \
  <candidate-evidence-json-path>
```

证据使用 schema version `1`，以固定键序输出为一行 JSON 并带末尾换行：

```text
schemaVersion, target, commit, version, artifact, sourceDist, packagedDist
```

- `artifact` 固定为 `bytes` 与 `sha256`；安装器必须是普通文件，不能是符号链接。
- `sourceDist` 和 `packagedDist` 均为 canonical dist manifest，固定包含 `canonicalText`、`files`、`sha256`、`totalBytes`。两个 manifest hash 不一致时命令失败。
- `commit` 从精确 Git HEAD 读取，`version` 从 `package.json#version` 读取，所有 hash、逻辑字节数和 manifest 字段均由命令派生。

不得手填或编辑 `commit`、`version`、`artifact.bytes`、`artifact.sha256`，或任一 `sourceDist`/`packagedDist` 派生字段；应重新运行命令生成新文件。未知 target、dirty tracked worktree、非普通安装器、链接、manifest 不一致或非规范 JSON 都必须视为证据生成失败。

证据生成成功只证明该安装器与两份指定前端目录在生成时满足上述机器可验证条件，**不等于人工验收通过**，也不能替代本模板的离线安装、功能、升级/卸载、网络拒绝和人工 GO/NO-GO 记录。

对于 Win7 Electron NSIS 候选，固定 wrapper 会在 `node scripts/buildElectronWin7.cjs <x64|ia32> installer` 成功完成时，自动写入 `release/windows/candidate-evidence/win7-x64.json` 或 `win7-ia32.json`。写入前它必须同时确认精确安装器文件名且全输出目录唯一、最终 `app.asar` 的 shell 审批、已解包 Electron payload 的 PE 架构，以及 `app.asar/dist` 与构建源 `dist/` 的 canonical manifest 一致；任何一项失败均不得生成或更新 evidence。证据文件通过临时文件原子替换，仍只可作为机器校验记录，不可代替本模板中的人工验收。

### modern Tauri x64 候选 workflow

`.github/workflows/windows-candidate.yml` 是 modern Tauri x64 的候选构建通道，现仅响应 `workflow_dispatch`，不会响应 branch、tag、PR、schedule 或 release 事件。仓库权限固定为 `contents: read`，第三方 Actions 均使用完整 commit SHA，workflow 不会创建 GitHub Release。此前用于默认分支外自举的精确 feature-branch push trigger 和临时 run-name 已在候选运行 `31094916932` 成功结束、日志与 artifact 元数据收集完毕后删除；该运行对应提交 `0a20e036f37eea0e0d263e436467f54590d6d37a`，上传 artifact ID `8965597760`，上传 ZIP SHA-256 为 `368b6bc11daebd9d5e508850652dfea218d46674ac162106f68c584966e81b86`。这些记录证明 CI 候选链路完成，不代替本模板要求的真实 Windows 人工验收。

Windows runner 固定执行以下 gate，顺序不能调整：锁定依赖安装、全量网页测试、网页构建、Rust test/check、Tauri x64 NSIS 构建、唯一安装器定位、内容寻址暂存、实际安装内容核验、候选 evidence/SHA-256 生成、单一内容寻址候选包生成和上传前复核，最后才允许上传 workflow artifact。任一前置步骤失败，上传步骤不会执行。

Tauri 不使用 `bundle.resources` 或安装目录中的旁路 `dist/` 作为前端证据。`src-tauri/build.rs` 在 Rust 编译开始时从已构建 `dist/` 生成固定的规范路径、字节和 SHA-256 清单，并通过 `include_bytes!` 编译进主 EXE；应用使用 Tauri 公共 `Context::set_assets` 把这组受审字节设置为正常 UI 实际使用的 `Assets` provider，同时保留 Tauri 原 provider 的 CSP hashes。

`scripts/verifyTauriWindowsCandidate.cjs verify` 只在 Windows 上工作。它先从已打开的唯一 NSIS 安装器句柄复制字节到新建的 `sha256-<installer-sha256>/installer.exe` 暂存目录；目录和文件均要求全新且不能是链接或 reparse point，复制前后会复核原句柄、原路径和暂存文件。之后安装、PE/版本检查以及包内前端审计只使用内容寻址暂存文件，不再重新使用原构建输出路径。它用标准静默参数 `/S /D=<empty-install-root>` 安装到新的候选目录，再把安装后的主 EXE 复制到独立的 `sha256-<exe-sha256>/application.exe` 审计目录，并仅从该审计副本执行 PE、版本和固定隐藏参数 `--leke-audit-embedded-assets` 检查。该隐藏模式不创建正常窗口，只通过 Tauri 2.11 的 `asset_resolver.iter()` 枚举运行时资产路径，并对每个路径调用 `asset_resolver.get()` 读取应用实际会提供的字节：

- 安装后的 Tauri 主 EXE（默认取 Cargo package name，当前为 `leke-picker.exe`；若配置 `mainBinaryName` 则取该明确值）必须是非链接普通 PE 文件，machine 必须为 `0x8664`（x64）。
- 应用版本必须从安装后 EXE 的 Windows `ProductVersion` 读取，并与项目统一版本一致。
- resolver 返回的路径集合必须与编译时受审清单完全相同；随后每个 resolver 字节必须与受审 SHA-256 和字节内容相同。任何缺失、额外、重复路径或字节差异都失败。
- 隐藏模式只在全部 resolver 检查通过后向 stdout 写一行 JSON 并刷新，不按当前工作目录创建、覆盖或删除文件。Node 要求 stdout 恰好只有这一行 JSON，再把其中 manifest 与同一 commit 的源 `dist/` canonical manifest 完整比较。
- 安装失败、安装目录未生成、PE/版本不符、resolver/记录读取失败、路径或字节不符时均直接 NO-GO；没有检查安装旁路副本或只检查源 `dist/` 的回退路径。

Node 对内容寻址暂存安装器和审计 EXE 都会保持文件句柄，并在操作前后从句柄和路径复算 bytes/SHA-256 与文件身份；任一变化都失败。稳定 verification record 固定包含暂存安装器路径/bytes/SHA-256、精确 commit、版本、PE machine、审计 EXE 路径/bytes/SHA-256/文件身份，以及 embedded manifest。下一步 `evidence` 模式会再次复算两份内容寻址文件和当前 commit/version；只有全部严格匹配才原子生成 Task 1 schema evidence。原构建输出路径即使在暂存后被替换并恢复，也不再参与安装或审计，因此不会改变已选候选字节；同权限恶意进程仍不属于本流程可以阻止的安全边界，上传前复核用于发现候选路径、内容或记录变化，不声称提供跨进程防篡改保证。

`package` 模式随后生成唯一的 `leke-picker-modern-x64-<bundle-manifest-sha256>.tgz`。归档只含 `installer.exe`、规范 `evidence.json`、规范 `verification.json` 和 `bundle-manifest.json`；文件名 hash 来自明确列出前三项 bytes/SHA-256 的 canonical bundle manifest，manifest 不把归档自身列入 hash，避免自引用。候选包生成后没有任何构建或证据改写步骤。紧邻上传前的 `upload-check` 会从新临时副本列举并解包归档，要求文件集合完全一致，重算 manifest、包名 hash、包内每个文件、外部最终 evidence/verification、两份内容寻址暂存文件和当前 commit/version；workflow 只把该复核步骤输出的精确新包路径交给 `upload-artifact`，不使用 glob。每次 verify/evidence 都先失效其旧输出，失败不得沿用旧有效记录。

## Win7 离线 VM kit 与人工暂停点

Win7 x64/ia32 的本地验收包固定在 gitignored `release/windows/vm-kit/`：只包含两份与正式中文候选逐字节一致的固定 ASCII transport aliases、各自 evidence JSON、固定名单、逐项记录模板、`SHA256SUMS` 和纯 ASCII 的 `verify-kit-sha256.cmd`。alias 只用于 VM 传输/校验，不是公开 artifactName，不改变产品名或候选字节。它不是安装器发布目录、不是源码副本，也不包含凭据、签名私钥或解包运行时。

验收人先在 Studio/可信传输渠道记录 `verify-kit-sha256.cmd` 的 SHA-256，再在 Win7 kit 根目录运行 `verify-kit-sha256.cmd`；它只用 `cmd.exe` 和 `certutil`，并对 `SHA256SUMS` 本身及其列出的每个 payload 做 fail-closed 校验。输出必须以 `VERIFY PASS` 和退出码 0 结束，且要保存截图；`VERIFY FAIL`、缺失或重复的安装器匹配、或 hash 不一致均不得安装。随后以对应 evidence JSON 对候选文件名、target、commit、version、bytes、SHA-256 逐项复核；x64 安装器只复制到 Win7 SP1 x64 快照，x86 安装器只复制到 Win7 SP1 32 位快照。每个 VM 都要先记录 edition、SP1、补丁、快照名和系统时间，再断开所有网络适配器。

**人工暂停点：** 两个 VM 仅可停在“断网、干净快照、对应安装器已复制但尚未运行”。不得由 kit 自动安装、登录、处理系统安全提示或判定 GO；后续操作只由用户，或经明确授权的 Computer Use 操作完成。每台 VM 的逐项记录必须写实际结果和截图/日志/抓包路径，不能只写“正常”。

## 每个桌面目标的逐项记录

以下清单分别复制并填写三次。每一项记录“通过/失败/不适用”、实际结果和证据位置，不能只打勾。

| 检查项 | 预期结果 | 结论/实际结果/证据 |
| --- | --- | --- |
| 文件名、commit、版本、SHA-256、架构 | 与候选清单完全一致 |  |
| 断网安装 | 不获取远程组件；安装完成 |  |
| 首次启动、关闭、二次启动 | 均可启动且无当前错误 |  |
| 桌面和开始菜单入口 | 与安装选项一致 |  |
| 名单持久化 | 录入含空行、中文长姓名和完全重名的固定名单；重启后原始顺序、重复条目和人数不变 |  |
| 1–5 人抽取、一轮不重复、重置 | 与网页版共享逻辑结果一致 |  |
| 清空确认、全屏、快捷键 | 行为与当前产品规则一致 |  |
| 导入成功/取消/空文件 | 只接受 `.txt`；取消和空文件不覆盖当前名单 |  |
| 导出成功/取消 | UTF-8 `.txt` 写入完成才显示成功；取消不显示成功 |  |
| 前版覆盖升级 | 首个桌面版本可填 `N/A — first desktop release`，但必须以 `README.md`“发布形式”和 `CHANGELOG.md` 1.0.0/1.0.1 证明此前仅有网页版；自下一个已发布桌面版本起，升级前固定名单、顺序、重名身份和本轮状态必须记录，升级后必须保留 |  |
| 同版本覆盖安装 / repair | 即使首个桌面版本无前版，也必须执行并记录覆盖/repair 前后名单、顺序、重名身份和本轮状态 |  |
| 卸载与重装 | 记录卸载器是否询问/删除应用数据、卸载后的数据目录状态及重装后的名单状态；实际行为必须与发布说明一致 |  |
| 外部请求与导航 | 下节全部默认拒绝测试通过，无外部业务请求 |  |
| Electron runtime shell 审批 | Electron 目标的构建前配置无旁路，且最终 `app.asar` main、四个实际打包壳文件路径/数量/hash 与受审清单完全一致；Tauri 不适用 |  |
| EOL/未签名提示 | 记录展示位置、实际文案、文档版本、截图/证据路径和验收人确认；安装说明和候选说明清楚可见且措辞一致 |  |

## 共享前端 canonical manifest

从同一 commit 的原始 `dist/` 生成基准；两个 Electron 目标从最终 `app.asar` 中提取实际前端树到独立临时目录。每个目录运行：

```bash
npm run dist:manifest -- <extracted-dist-directory>
```

脚本只记录规范化相对路径、每个文件的逻辑字节数和 SHA-256，并对规范 JSON 再计算 manifest SHA-256；绝对提取路径和磁盘分配大小不参与结果。Electron 可使用仓库锁定的 `@electron/asar` 提取后检查 `dist/`。Tauri 不读取安装目录旁路副本，而由安装后 EXE 的隐藏模式使用 Tauri `asset_resolver.iter/get` 生成相同 schema 的 `embeddedAssets` manifest；只检查构建前源 `dist/` 不能代替该运行时 resolver 证据。

| 前端来源 | 提取工具/命令 | 文件数 | 逻辑总字节 | canonical manifest SHA-256 | 完整清单与基准一致 |
| --- | --- | ---: | ---: | --- | --- |
| 同 commit 原始 `dist/` 基准 |  |  |  |  | 基准 |
| modern Tauri x64 包内前端 |  |  |  |  | ☐ |
| Win7 Electron x64 `app.asar/dist` |  |  |  |  | ☐ |
| Win7 Electron ia32 `app.asar/dist` |  |  |  |  | ☐ |

四份 manifest SHA-256 和完整文件记录必须完全一致；任一路径缺失、多出、字节数或文件 hash 不同均为 NO-GO。安装器 SHA-256 仍分别保留在候选清单中作为文件身份记录，但不得与 canonical dist manifest hash 混用。

升级、同版本覆盖/repair 和卸载检查必须记录基线数据，不得只写“正常”：

```text
前版桌面版本/commit/hash/安装器来源：
前版覆盖升级：`N/A — first desktop release`（仅当 `README.md`“发布形式”和 `CHANGELOG.md` 1.0.0/1.0.1 均作为无前版证据附上时可用；从下一个已发布桌面版本起不得使用）：
升级或同版本覆盖前名单原文及人数：
升级或同版本覆盖前重名显示身份/本轮状态：
升级或同版本覆盖后名单原文及人数：
升级或同版本覆盖后重名显示身份/本轮状态：
卸载选项及应用数据目录状态：
重装后名单状态：
```

## 默认拒绝网络与导航测试

在三个安装后的桌面目标中分别执行。测试目标使用验收专用域名，不输入真实名单或凭据。Windows 7 Electron 目标必须同时观察 CSP/Console、session 拦截结果和系统网络抓包；Tauri 目标观察 WebView Console/Network 与系统抓包。

| 探针 | 目标示例 | 预期结果 | modern x64 | Win7 x64 | Win7 ia32 |
| --- | --- | --- | --- | --- | --- |
| `fetch` HTTP | `http://example.com/leke-fetch-http` | 拒绝，无出站请求 |  |  |  |
| `fetch` HTTPS | `https://example.com/leke-fetch-https` | 拒绝，无出站请求 |  |  |  |
| XHR HTTP | `http://example.com/leke-xhr-http` | 拒绝，无出站请求 |  |  |  |
| XHR HTTPS | `https://example.com/leke-xhr-https` | 拒绝，无出站请求 |  |  |  |
| WebSocket | `wss://example.com/leke-wss` | 拒绝，无连接 |  |  |  |
| WebSocket | `ws://example.com/leke-ws` | 拒绝，无连接 |  |  |  |
| 直接图片/脚本资源 HTTP | `http://example.com/leke-resource-http` | 拒绝，无加载 |  |  |  |
| 直接图片/脚本资源 HTTPS | `https://example.com/leke-resource-https` | 拒绝，无加载 |  |  |  |
| 顶层导航 | `https://example.com/leke-nav` | WebView/BrowserWindow 不导航 |  |  |  |
| 新窗口 | `https://example.com/leke-window` | 不创建桌面壳窗口 |  |  |  |
| 品牌官网链接 | `https://lekeopen.com/` | 仅用户主动操作；不得在桌面 WebView/BrowserWindow 中加载 |  |  |  |
| 安装/首次启动 | 所有流量 | 不下载运行时、配置、更新或遥测 |  |  |  |

任何 `http:`、`https:`、`ws:`、`wss:` 请求离开本机、任何远程页面进入桌面壳，或任何未说明的更新/遥测请求，均为 NO-GO。

## Chrome / Edge 文件选择器发布 gate

这是继承自网页版 Phase 1、尚未完成人工验收的 gate。Chrome 与 Edge 必须各自完整填写，不能用一个浏览器的结果代替另一个。

| 场景 | Chrome 版本/结果/证据 | Edge 版本/结果/证据 |
| --- | --- | --- |
| 导入 chooser 只显示/接受 `.txt` |  |  |
| 导入 chooser 取消后名单不变 |  |  |
| 导入中文、空行、完全重名后预览正确 |  |  |
| 导入空文件不覆盖名单 |  |  |
| 导出 chooser 建议名为 `乐可点名-名单.txt` |  |  |
| 导出保存完成后才提示成功 |  |  |
| 导出 chooser 取消后不提示成功 |  |  |
| 导出文件重新导入后顺序和重复条目不变 |  |  |
| 已加载页面断网后现有点名、导入导出仍可用 |  |  |
| 品牌链接只由用户主动交给浏览器打开 |  |  |

## GO / NO-GO

标准 GO 要求三个桌面目标和 Chrome/Edge chooser 矩阵全部通过、候选 commit/hash/架构一致、四份 canonical dist manifest 完全一致、Electron runtime shell 与显式 SHA-256 审批清单一致、首个桌面版本已记录无前版证据（后续版本已完成升级保留名单）、同版本覆盖/repair 与卸载行为已记录且与文档一致、默认拒绝网络测试无外部请求，并由人工明确批准。

### 1.1.0 人工发布决定

2026-08-12，产品负责人明确批准发布 1.1.0。三个 Windows 目标已完成候选身份校验、安装/启动和核心功能现场验证；Windows 11 另完成默认/自定义目录、同版本覆盖、导入导出、卸载删除/保留数据及跨目录重装。自动化门禁覆盖 27 个测试文件、368 项测试、TypeScript、lint、生产构建、Electron 壳策略和同一候选提交的 Tauri Windows CI。

本次批准明确接受以下残余证据缺口，不将其伪写为已执行：完整系统级网络抓包矩阵、Chrome/Edge chooser 全矩阵、部分逐项截图/日志和精确补丁/快照信息。上述项目转为发布后的持续取证工作；任何后续发现的远程请求、导航、新窗口放行或核心功能问题仍按缺陷处理，并重新评估 Win7 兼容包。

以下任一情况直接 NO-GO：断网安装或启动失败；核心名单功能失败；x64/ia32 架构错误；安装器身份 hash 或 commit 不一致；任一包内前端 canonical manifest 与基准不一致；Electron 构建前配置存在外部入口/hook/CLI 覆盖，或最终 `app.asar` main、runtime shell 数量、路径、hash 与审批清单不一致；升级丢失/重排名单；卸载行为未记录或与说明冲突；Electron 版本不是 `22.3.27`；远程请求、导航或新窗口获准；EOL 或未签名风险未披露。
