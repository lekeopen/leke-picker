# Windows 双壳运行时与安全政策

> 状态：1.1.0 正式运行时政策。Windows 10/11 x64 使用 Tauri，Windows 7 SP1 x64/ia32 使用固定 Electron 22 离线兼容包。

## 目的与适用范围

乐可点名的 Windows 桌面版使用两个独立的壳，复用同一份已构建的 React/Vite 静态文件：

| 用户系统 | 候选壳 | 运行时边界 |
| --- | --- | --- |
| Windows 10/11 x64 | Tauri 现代包 | 使用系统/安装器提供的 WebView2；本项目只面向 Windows 10/11 发布此包。 |
| Windows 7 SP1 x64/ia32 | Electron 离线兼容包 | 固定 Electron `22.3.27`，仅承载本地离线点名功能。 |

这是一项产品分发政策：尽管 Tauri 文档说明其 Windows WebView2 方案可覆盖 Windows 7 及以上版本，本项目不会把 Tauri 包作为 Windows 7 交付路径。Windows 7 只可评估下述锁定的 Electron 离线兼容包。

## 官方版本事实与支持结论

- Electron 官方公告说明：Electron 22 是最后支持 Windows 7、Windows 8 和 Windows 8.1 的主版本；Electron 23 及后续版本不再支持这些系统。
- Electron 官方发布记录显示，`22.3.27` 是 v22 的最终稳定版，内含 Chromium `108.0.5359.215`。Windows 7 兼容包必须精确锁定该版本，不得以范围依赖或运行时下载替换它。
- Electron 22（Chromium 108）的延长支持已于 **2023-10-10** 结束。它不是受当前安全维护支持的运行时；官方也明确说明不会再为 Windows 7/8/8.1 提供额外安全修复。
- Tauri 现代包只服务 Windows 10/11 x64。Tauri 官方 Windows 安装器文档说明，Windows 10（2018 年 4 月更新及以后）和 Windows 11 随系统分发 WebView2 运行时。

因此，Windows 7 Electron 包是为既有离线环境保留的、风险受限的兼容路径，不得宣传为获得当前安全支持的桌面客户端，也不得在未重新评估前扩大其使用场景。

## Windows 7 Electron 离线边界

Windows 7 包必须同时满足以下边界：

1. 生产环境只加载随包提供的本地 `dist/index.html` 及其相对静态资源。
2. 禁止导航到 `http:` 或 `https:` URL；禁止创建新窗口或打开外部页面。
3. 渲染进程不开放任意 Node.js、shell、网络或文件系统能力。任何本地文件能力都必须是最小化、经过校验的白名单接口，且只能服务名单 `.txt` 的用户显式导入或导出。
4. 不实现自动更新、后台下载、远程配置、遥测或联网服务。
5. 安装、启动和核心名单流程必须可在断网的 Windows 7 SP1 x64 与 ia32 验收环境中运行；任一核心流程失败即为该架构的发布 NO-GO。

这些限制用于缩小已停止维护的 Electron/Chromium 攻击面，不能消除其 EOL 风险。

## Electron 默认拒绝网络实施要求

上述离线边界必须由以下两层生产配置共同强制执行：

1. Electron 生产壳必须在加载页面前，对**该 BrowserWindow 使用的 session** 注册 `webRequest.onHeadersReceived`，向受控本地响应注入 Electron 专用 CSP。CSP 至少包含 `default-src 'self'`、`connect-src 'none'`、`base-uri 'none'`、`object-src 'none'`，并只为本地界面所需的脚本、样式和 `data:` 图片保留最小来源；不得以通配符、`http:`、`https:`、`ws:` 或 `wss:` 放开连接。由于同一份 `dist/` 还服务需要本地 IPC 来源的 Tauri 壳，批准的实现不在共享 `dist/index.html` 中嵌入 Electron 专用 CSP，也不得声称共享文件自身包含该策略。
2. Electron 主进程必须在同一次页面加载前，对该 session 注册 `webRequest.onBeforeRequest` 默认拒绝拦截。生产拦截器只能允许构建后和运行时均已枚举的 `dist/` 普通文件；其他 URL 一律取消。词法路径 containment 不是充分条件：构建检查和运行时检查都必须拒绝符号链接、junction/reparse 逃逸、realpath 越界和未列入 allowlist 的本地文件。尤其必须取消所有 `http:`、`https:`、`ws:` 和 `wss:` 出站请求，不能把 `file:` 协议作为对包外任意路径的豁免。
3. 导航和新窗口仍须独立默认拒绝：`will-navigate` 只允许当前受控的本地应用 URL，`setWindowOpenHandler` 始终拒绝。请求拦截不能替代这两项检查。

上述 CSP、请求拦截、权限、导航和窗口 hook 必须全部在 `loadFile`/`loadURL` 前完成注册。源码验收不得只搜索配置文本：不启动 Electron 的自动化合约测试必须实际执行依赖注入后的主进程注册逻辑，覆盖固定 BrowserWindow 安全参数、hook-before-load 顺序、权限拒绝、CSP 响应头、IPC sender/main-frame 拒绝、dialog 取消以及写入完成/错误语义；纯策略测试必须覆盖保留文件名、未列入 allowlist 的文件、符号链接/reparse 和 realpath 逃逸。

## Electron 壳文件审批门禁

构建安全承诺使用 file-level 默认拒绝，而不是宣称静态分析能够证明任意 JavaScript 安全：

1. `electron/shell-file-approval.json` 必须按固定路径和规范顺序，记录实际打包的四个 Electron runtime shell 文件及其精确 SHA-256：`electron/main.cjs`、`electron/mainRuntime.cjs`、`electron/preload.cjs`、`electron/securityPolicy.cjs`。
2. 独立工程检查 `npm run electron:policy` / `npm run build` 和权威 direct-node wrapper 内部直接调用的同一策略必须核对 `package.json#main` 以及 electron-builder 的完整、规范顺序 `build.files` 配置，并从中取得 runtime shell 清单。任一入口替换、文件字节变化、增加、缺失、路径替换、重复/重排、宽泛或否定路径配置、FileSet 对象或审批清单格式异常，都必须给出可操作错误并停止构建。
3. 校验过程只读取审批清单，绝不在校验失败时生成、覆盖或静默更新它。`npm run electron:policy:calculate` 只把当前四文件的规范路径/hash JSON 输出到标准输出，不写仓库文件，也不代表批准。
4. 有意修改 runtime shell 时，开发者必须先审查完整壳文件 diff 和相关安全测试，再运行只读计算命令核对新 hash；只有代码审查明确接受该安全边界变化后，才可在同一受审变更中显式修改 `electron/shell-file-approval.json`。不得把计算输出未经审查直接重定向覆盖审批清单。
5. TypeScript AST source policy 继续作为纵深防御，用来快速识别已建模的危险调用、模块、IPC 和 capability 使用。它不是通用 JavaScript 证明，也不承担 file-level default deny 的安全承诺；任何 AST 分析盲点都不能绕过 SHA-256 审批门禁。

构建前还必须拒绝可改变 electron-builder 有效应用根或最终包内容的旁路配置：`extraMetadata`、`directories.app`、`extends`、`extraResources`、`extraFiles`、`asarUnpack`、`beforePack`、`afterPack`、`afterSign` 及其他未列入受审配置的 hook/字段均不允许。`package.json` 不得提供 `electron:package:win7:*` 或 `electron:build:win7:*` npm 权威入口；只允许直接执行仓库内固定 wrapper。wrapper 只接受固定的 `x64|ia32` 与 `unpacked|installer` 参数组合，追加 `--config`、`--config.*` 或其他透传参数必须在 electron-builder 启动前失败。安装器文件名仅使用仓库内受审的 `artifactName` 配置，不从调用方接受覆盖。

任何针对 `electron:policy`、`build`、`dist:*` 或 Electron 打包/安装器名称的 npm `pre*` / `post*` hook 都必须在 preflight 阶段被拒绝。权威 wrapper 不得执行 `npm run`；必须用 Node 直接调用版本门禁、本地 TypeScript/Vite binary、dist/壳校验和 electron-builder，再重读 `package.json`，重新执行配置/壳审批并生成 canonical dist manifest；只有这些检查紧邻完成后才可启动 electron-builder。应用版本必须在 `package.json`、`package-lock.json`、Tauri 配置、Cargo 元数据和 Electron legacy 元数据中一致；Electron 与 electron-builder 必须分别精确为 `22.3.27` 和 `26.15.3`。

Electron Windows x64/ia32 官方 ZIP 的 SHA-256 必须固定在受审的 `electronDownload.checksums` 配置中，并必须显式设置 `unsafelyDisableChecksums: false`，以便 electron-builder `26.15.3` 进入 ElectronGetOptions 分支并真正传递 hashes；设为 `true`、缺失 hashes 或参数未到达下载器均为失败。安装器对外架构名固定为 `x64` 或 `x86`；`ia32` 只作为 electron-builder 内部目标名，不出现在公开产物文件名中。

electron-builder 成功后，固定 wrapper 必须立即检查实际输出目录中的 `resources/app.asar`，而不是复用构建前源码结论：

- `app.asar` 必须是普通非链接文件，且包内 `package.json#main` 必须精确为 `electron/main.cjs`；
- 包内 `electron/` 只允许四个受审 runtime shell 和 `legacy-package.json`，不得增加、缺失或替换路径；
- 从最终 `app.asar` 提取的四个 runtime shell 必须逐字节匹配审批清单 SHA-256；
- `resources/app/`、`app.asar.unpacked/electron/` 或额外 `resources/electron/` 中不得存在旁路壳内容。

`node scripts/buildElectronWin7.cjs x64 unpacked` / `node scripts/buildElectronWin7.cjs ia32 unpacked` 只生成 unpacked 目录并自动执行上述检查；将末参数改为 `installer` 生成安装器时也必须在成功后自动执行同一检查。post-package 校验失败必须使脚本非零退出，产物不得进入验收。

审批清单的 hash 只证明“正在构建的 runtime shell 字节与已审查基线完全一致”。它不能替代运行时合约测试、断网 Windows VM 验收、代码审查或人工发布批准。

验收必须在 Windows 7 x64 和 ia32 断网环境中保留可复核证据：对 `fetch`、XHR、WebSocket 和直接资源请求分别尝试 `http:`、`https:`、`ws:`、`wss:` 目标，确认都被 CSP 和/或 session 拦截拒绝；同时证明远程导航和新窗口均被拒绝。测试应记录 Electron 版本、安装包/commit、尝试 URL、预期拒绝点和实际结果。任一请求可离开本地包、任一远程导航或新窗口获准，均为发布 NO-GO。

## 联网功能变更规则

如将来提出登录、同步、远程内容、在线更新、遥测或其他联网功能：

- Windows 7 包默认**不启用**该功能，也不得通过例外配置、远程开关或加载外部页面绕过此政策。
- 必须重新评估目标系统、运行时支持状态、威胁模型、最小权限设计、离线替代方案和 Windows 7 x64/ia32 断网验收结果。
- 只有完成上述重新评估并形成新的明确发布决策后，才可修改此政策或为 Windows 7 包引入联网行为。

## 实施与发布闸门

后续实现必须把本政策落实为可审查的壳配置与验收证据：Electron 固定为 `22.3.27`，仅使用经过构建/运行时双重检查的本地 `dist/` 普通文件，并通过加载前注入的 Electron 专用 CSP、session 请求拦截、远程导航/窗口拒绝和权限拒绝实现默认拒绝。四个 runtime shell 必须同时通过显式 SHA-256 审批门禁；任何壳文件字节变化、版本升级、网络能力、自动更新或面向 Windows 7 的安装方式变更，都应视为需要重新评审的安全边界变更。

Tauri 现代壳必须从 `create: false` 的配置窗口手动建立主 WebView，并在建立时注册 navigation 与 new-window 默认拒绝回调：生产仅允许 Tauri 本地应用 URL，debug 只额外允许固定 `http://127.0.0.1:5173`，所有新窗口都拒绝。Tauri 名单适配器不得仅依赖 dialog filter；必须在读写前对用户返回的完整路径再做不区分大小写的 `.txt` 扩展名校验。

桌面包必须完成对应的构建、兼容性验收、EOL 风险告知和人工发布批准后，才可提供安装包或下载链接。

## 官方来源

- Electron，[《Farewell, Windows 7/8/8.1》](https://www.electronjs.org/blog/windows-7-to-8-1-deprecation-notice)（Electron 22 的 Windows 7/8/8.1 支持边界、Chromium 108、2023-10-10 支持结束与安全修复说明）。
- Electron Releases，[v22.3.27](https://releases.electronjs.org/release/v22.3.27)（v22 最终稳定版及 Chromium 108.0.5359.215）。
- Electron，[《Electron 27.0.0》](https://www.electronjs.org/blog/electron-27-0)（确认 22.x.y 延长支持已经结束）。
- Tauri，[Windows Installer](https://tauri.app/distribute/windows-installer/)（Windows 10/11 的 WebView2 安装器与运行时说明）。
