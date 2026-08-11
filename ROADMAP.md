# 乐可点名路线图

本文档仅记录后续方向与正在准备的工作，不代表承诺的发布时间或功能范围。

## 1.1.0 已完成

- Windows 双壳桌面版（Tauri modern x64、Electron 22 Win7 x64/ia32）已完成构建、主要实机验收和发布
- 双壳自动门禁已覆盖 Tauri 远程导航/新窗口拒绝、`.txt` 路径二次校验、Electron runtime shell 审批、无 npm lifecycle 的 direct-node 打包、构建输入防绕过、官方 ZIP 强制 SHA-256、版本一致性和双架构 post-package 校验
- Windows 11、Windows 7 SP1 x64 和 Windows 7 SP1 x86 安装与核心流程验收
- 默认/自定义目录安装、同版本覆盖、卸载时保留或删除名单、跨目录重装验收

## 正在准备

- 评估桌面安装器签名；未签名前保持清晰风险提示
- 持续补充 Chrome/Edge 文件选择器和网络拒绝的人工证据

## 未来方向

- 多班级名单
- 历史记录
- 自定义主题
- 音效开关
- 签名与公证
