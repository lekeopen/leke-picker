# Win7 x64/x86 离线 VM 验收执行手册

> 状态：1.1.0 人工验收执行记录。本手册用于准备候选和记录证据；最终发布决定及已接受的残余证据缺口以 `docs/release/hybrid-desktop-acceptance.md` 为准。

## 1. 候选身份与架构防错

本次离线验收只使用下表的精确文件名及随附 evidence JSON。不得从构建输出、解包目录、下载目录或 glob 重新选择安装器。

| VM | 唯一可用安装器 | 唯一 evidence | target | 候选 commit | 版本 | 安装器 SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| Win7 SP1 x64 快照 | 正式：`乐可点名-Win7-x64-Offline.exe`；kit alias：`leke-picker-win7-x64-offline.exe` | `win7-x64.json` | `win7-x64` | `4ea28feff5b33fc8a83096ba2d13dae1c3637ea4` | `1.1.0` | `b729fd01a9d2ae8dbb916e787c3a566a9376120e5564938728e6af1b00843319` |
| Win7 SP1 32 位快照 | 正式：`乐可点名-Win7-x86-Offline.exe`；kit alias：`leke-picker-win7-x86-offline.exe` | `win7-ia32.json` | `win7-ia32` | `4ea28feff5b33fc8a83096ba2d13dae1c3637ea4` | `1.1.0` | `c14ed8a476457a23ecaf4a1490fb7c3c0373f77494269627814d336e646e1380` |

`win7-ia32` 是内部 target 名；面向验收人的安装器公开架构名是 `x86`。kit alias 仅用于离线传输与校验，不能替代上述正式 artifactName，也不改变安装器字节或产品名。x64 安装器只能进入 x64 VM，x86 安装器只能进入 32 位 VM；任一错配、alias 与正式候选字节不一致、target/commit/版本/sha256 不一致，立即停止该 VM 并记录为失败，不能尝试安装。

GitHub Release 使用 `leke-picker-Win7-x64-Offline.exe` / `leke-picker-Win7-x86-Offline.exe` 作为下载传输名，以避免托管平台截断中文。两份文件必须与上表中文正式构建产物逐字节一致；下载名不改变安装器内部产品名、架构或候选身份。

两个 evidence 的 source/packaged canonical dist manifest SHA-256 均为 `4cee8f58f0b4bab0126dbb972138f12b87645fcf4d5ca4f440d58eb948aac368`。这只证明候选文件身份与打包前端绑定，不是 VM 人工验收通过。

## 2. 断网 VM 准备与人工暂停点

每个目标独立按以下顺序执行：

1. 恢复对应的干净 Win7 SP1 快照。记录 VM 名、快照名、Windows edition、系统位数、SP1、可见补丁状态和系统时间。
2. 在启动安装器前断开所有网络适配器；确认该 VM 无网络连接。不得登录、下载组件、关闭 SmartScreen/杀毒或绕过任何系统安全提示。
3. 在 Studio/可信传输渠道先记录 `verify-kit-sha256.cmd` 的 SHA-256；它是 Win7 离线校验的 root trust。将 `release/windows/vm-kit/` 原样复制到 VM 后，在 kit 根目录先运行 `chcp`，只记录当前 code page 到验收证据（不更改 code page，也不是校验前提），再运行：

   ```cmd
   verify-kit-sha256.cmd
   ```

   此脚本只使用 Win7 SP1 自带的 `cmd.exe` 和 `certutil -hashfile ... SHA256`，不依赖 `shasum`、PowerShell `Get-FileHash` 或网络，也不解析中文文件路径。每个 batch 子程序显式返回结果，调用点立即累积失败；它只读取固定 ASCII alias。每次 hash 在新建临时目录中运行，`certutil` 非零、输出不是“一个非空 header、一个完整 hash、一个完成行”、alias 缺失、SHA-256 不一致或临时目录清理失败都会打印 `VERIFY FAIL` 并以非零退出。只有每行均为 `OK:` 且最后为 `VERIFY PASS`、退出码为 `0` 时才可继续。保存 `chcp` 与 verifier 输出截图；任何 `VERIFY FAIL` 都不得安装。

   `SHA256SUMS` 为可在 Studio 上独立复算的交付清单，列出除自身和 root-trust 脚本外的所有 payload；脚本内嵌该清单的预期 hash，故也会验证清单本身而没有自校验循环。随后以对应 evidence JSON 再核对该安装器的文件名、target、commit、version、bytes 和 SHA-256。
4. 在验收记录中写下“断网已确认、干净快照已恢复、对应安装器已复制、尚未运行”，并保存该状态的截图或 VM 记录路径。
5. **人工暂停点：到此停止。** 两个 VM 应保持断网、干净快照、各自对应安装器已复制但尚未运行。后续安装、系统安全提示、登录和所有人工判断只能由用户，或取得明确授权后的 Computer Use 操作完成。

## 3. 固定名单夹具

只使用 kit 的 UTF-8 `fixed-roster.txt`。内容必须逐字节保持如下五行（第二行为空，末尾换行）：

```text
张伟

李娜
张伟
欧阳夏丹测试长姓名
```

预期为 4 个有效条目，顺序不变，两个“张伟”是独立条目；空行不生成学生。所有名单相关步骤都要记录人数、顺序、每个同名条目的显示/抽取身份和截图或日志路径。

## 4. 每台 VM 的逐项人工执行与取证

对 x64 和 x86 VM 分别完整填写 `acceptance-record-template.md`，不得用“正常”“没问题”“已测”等笼统词代替实际结果和证据。每一项必须写“通过 / 失败 / 不适用”、实际观察、证据文件或截图路径；没有证据路径的项目不得写通过。

依次执行并逐项记录：

1. 候选身份、系统/快照与断网起点。
2. 断网安装；首次启动、关闭和二次启动；桌面/开始菜单入口。
3. 固定名单录入后的持久化；分别进行 1、2、3、4、5 人抽取；一轮不重复；重置。
4. 清空确认、全屏和快捷键。
5. `.txt` 导入成功、选择器取消、空文件导入；导出成功和导出取消。
6. 两个同名“张伟”的独立身份；全程断网下核心流程。
7. 默认拒绝的 HTTP/HTTPS fetch、XHR、WebSocket、直接资源请求，以及外部导航和新窗口；保存 CSP/Console、session 拦截和系统抓包证据。
8. 当前候选没有已发布的桌面前版：前版覆盖升级栏必须填写 `N/A — first desktop release`，并引用 `README.md`“发布形式”（1.0.1 仅网页版）和 `CHANGELOG.md` 的 1.0.0/1.0.1 发布历史作为证据；不得伪造升级测试。仍须执行同版本覆盖安装/repair，以及卸载与重装，记录各自的名单、顺序、重名身份和应用数据目录结果。

任何远程请求离开本机、远程导航/新窗口获准、安装/启动/核心名单流程失败、架构不符或身份不符，均为该目标 NO-GO。未完成的记录不是通过，也不可以用其他架构结果代替。

## 5. 记录交付与结论边界

将两个完成的记录与其截图、Console/网络/抓包日志以可追溯路径保存，并把结论同步填入 `docs/release/hybrid-desktop-acceptance.md` 对应的 Win7 x64 与 Win7 ia32 列。只有该总表全部硬门槛通过且人工明确批准，才可 GO；本手册、kit、证据 JSON 或安装器存在都不构成发布批准。
