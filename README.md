# 乐可点名

课堂随机点名工具｜[乐可开源出品](https://lekeopen.com/)。

教师可以直接录入、粘贴或导入学生名单，按人数随机抽取学生，并在一轮内避免重复点名。

## 功能

- 每行录入一个姓名，支持整段名单粘贴
- 支持导入和导出 `.txt` 名单文件：每行一个姓名，并保留原有顺序与重复条目，便于在不同设备间迁移
- 名单中的每一行独立参与抽取；完全重名时自动编号并提示补充区分信息
- 名单修改后自动保存
- 每次随机抽取 1～5 人
- 同一轮内已抽学生不重复
- 支持重置本轮和带确认保护的清空名单
- 支持空格键点名、R 键重置、F 键全屏、数字键 1～5 选择人数
- 实时统计名单总人数、已抽人数和剩余人数
- 全屏展示与点名音效
- 尊重系统“减少动态效果”偏好，自动关闭非必要动画

## 数据与隐私

学生名单只在本机处理和保存，不会上传到服务器或任何第三方服务。网页版清除站点数据、桌面版卸载时选择“删除用户数据和名单”，都会清除已保存名单；请通过导出 `.txt` 文件自行备份。

网页版与桌面版使用相同的 `.txt` 名单格式：每行一个姓名，并保留原有顺序与重复条目，方便在不同设备和版本之间迁移数据。桌面版程序安装目录与名单数据目录相互独立；卸载时不选择删除用户数据，改换安装目录重装后名单仍可保留。

## Windows 桌面版

版本 `1.1.0` 提供三个 Windows 安装包：

| 使用环境 | 安装包 |
| --- | --- |
| Windows 10/11 64 位 | `leke-picker_1.1.0_x64-setup.exe` |
| Windows 7 SP1 64 位 | `leke-picker-Win7-x64-Offline.exe` |
| Windows 7 SP1 32 位 | `leke-picker-Win7-x86-Offline.exe` |

普通用户只需选择与系统匹配的安装包，不需要安装 Node.js、Git、浏览器运行环境或开发工具。Windows 7 包包含离线运行时，安装和核心点名功能不依赖网络。

GitHub 下载资产使用兼容性更好的 ASCII 文件名；安装器界面、快捷方式和应用名称仍为“乐可点名”。这些下载资产与验收时的中文构建产物逐字节相同，SHA-256 不变。

三个安装器当前均未进行代码签名，Windows 可能显示未知发布者提示；不得为安装本软件而关闭 SmartScreen、杀毒软件或其他系统安全保护。Windows 7 包使用已经结束维护的 Electron `22.3.27`，仅用于兼容确有需要的旧电脑，不代表继续提供 Windows 7 或其运行时的安全支持。

## 安装与运行

环境要求：Node.js 20 或更高版本，npm 10 或更高版本。

```bash
npm ci
npm run dev
```

开发服务器启动后，按终端显示的本地地址在浏览器中打开应用。

## 构建

```bash
npm run build
```

生产构建输出到 `dist/`，该目录不纳入 Git 版本控制。可用以下命令在本机预览构建结果：

```bash
npm run preview
```

## 工程检查

```bash
npm test
npx tsc -b --pretty false
npm run lint
npm run desktop:versions
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

当前项目使用 Vitest 覆盖名单解析、重名身份、最新名单准备、随机抽取以及桌面壳安全契约。生产构建首先要求四个 Electron runtime shell 文件与显式审查的路径/SHA-256 清单完全一致，再运行 AST 规则作为已知危险模式的纵深防御；AST 检查不被视为通用 JavaScript 安全证明。有意修改壳文件时必须审查完整 diff，并显式更新审批清单。界面交互仍需配合真实浏览器与 Windows 验收，并通过类型检查、lint、生产构建和 Rust 检查。

Windows 7 Electron 包必须通过下列 direct-node 权威入口生成；`package.json` 不提供任何 npm 打包/安装器入口，因此 npm pre/post lifecycle 不会抢先执行。wrapper 只直接调用固定的 Node 脚本和本地 TypeScript/Vite/electron-builder binary，并拒绝恶意 hook、外部 electron-builder 配置和透传覆盖。每次打包立即重跑壳策略、版本一致性、生产构建与 canonical dist 审批，并在 electron-builder 完成后读取最终 `app.asar` 核对包内 main、壳文件路径/数量/hash。Electron `22.3.27` 与 electron-builder `26.15.3` 均精确锁定，官方 x64/ia32 ZIP 传入明确启用的 SHA-256 校验：

```bash
node scripts/buildElectronWin7.cjs x64 unpacked
node scripts/buildElectronWin7.cjs ia32 unpacked
```

以上两个命令只生成本地 unpacked 验证目录，不生成安装器。安装器参数组合为 `x64 installer` / `ia32 installer`，同样内置 post-package 校验，但仍受 Windows VM 和人工发布批准约束。

## 技术栈

- React 19
- TypeScript 6
- Vite 8
- Vitest
- Oxlint

## 版本

当前正式版本：**1.1.0**

## 发布形式

当前正式版本为 **1.1.0**，同时提供网页版和 Windows 桌面版。Windows 10/11 x64 使用现代 Tauri 包，Windows 7 SP1 x64/ia32 使用固定 Electron 22 的离线兼容包；三个目标复用同一份 React/Vite 业务代码和名单规则。

完整运行时边界见[Windows 双壳运行时与安全政策](docs/release/windows-runtime-policy.md)，发布验收记录见[Windows 双壳桌面候选验收记录](docs/release/hybrid-desktop-acceptance.md)。

乐可开源官网使用 `npm run build:web:lekeopen` 生成固定路径 `/products/leke-picker/app/` 的静态产物。该命令会生成并验证内容清单，确保在线版不包含 Clarity、本机绝对路径或开发凭据；构建产物本身不提交到 Git。

## 公开仓库说明

本仓库从经过发布审计的 1.1.0 源码建立独立公开快照，不携带内部开发历史或验收环境网络信息。后续公开开发从本仓库的 `main` 分支继续。

## 开源许可与品牌

源代码按 [Apache License 2.0](LICENSE) 授权，版权与归属声明见 [NOTICE](NOTICE)。参与贡献前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

“乐可点名”“乐可开源”、公司名称、Logo、图标及其他品牌识别不因代码开源而自动授权。使用或再分发时请遵守 [TRADEMARKS.md](TRADEMARKS.md)，不得让修改版或第三方构建看起来是官方发行版。
