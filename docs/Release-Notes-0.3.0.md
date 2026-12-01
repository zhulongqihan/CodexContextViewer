# Codex Context Viewer 0.3.0

面向 Windows 11 x64 的 Microsoft Store Codex。此次更新改进了会话读数、工作台、安装维护和本机浏览器看板。

## 日常查看

- 顶栏区分剩余额度和上下文占用。自动选择有效额度，旧快照标示采样时间。会话状态显示识别进度或冲突，必要时可搜索历史、粘贴深链并固定。
- 紧凑浮层汇总上下文余量、额度、上轮速度和本会话参考费用。刷新时保留输入、筛选和滚动。托盘与重复启动都可以打开控制面板。
- 工作台支持日常、排障与自定义布局。费用区分最近请求、会话累计、设备累计和订阅实付。趋势、轨迹、文件和其他记录可以跳到相关回合。历史档案预览与固定是两个独立动作。
- 用量、速度、账号额度和跨会话洞察按页面取数，支持本地日期和分页。浏览器看板支持四个统计周期、会话翻页、三种语言与主题选择。

## 安装与升级

1. 下载 `CodexContextViewer-0.3.0-windows-x64.zip` 和 `SHA256SUMS.txt` 至同一目录。
2. 在 PowerShell 运行以下校验。通过后解压，双击 `Install.cmd`。安装器会报告 WebView2 状态、安装位置和下一步。
3. 在安装目录可双击 `Status.cmd` 查看 PID、版本和跟随状态。已有安装可以通过 `Update.cmd` 校验新 ZIP，确认版本变更后应用。使用 `Rollback.cmd` 可恢复上一版本。默认卸载保留 Viewer 数据。

```powershell
$expected = ((Get-Content -LiteralPath .\SHA256SUMS.txt -TotalCount 1) -split '\s+')[0]
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath .\CodexContextViewer-0.3.0-windows-x64.zip).Hash
if ($actual -ine $expected) { throw 'SHA256 校验失败' }
```

本版 Windows x64 构建未签名。请从本仓库的正式发布页下载，再按前述步骤核对 SHA256。

## English

This Windows x64 release improves session readings, usage and cost breakdowns, and the desktop workbench. Viewer explains stale quota and ambiguous chats, remembers the current view while refreshing, and offers a separate read-only archive preview before pinning. The local browser dashboard now has period switches, pagination, language and theme controls.

Download the ZIP and the checksum file, verify the SHA256 as shown above, and extract the ZIP. Double-click `Install.cmd` to check WebView2 and install. Installed commands provide status, upgrade, rollback, auto-start and uninstall. Upgrades retain Viewer data, and uninstall keeps it by default. This build is unsigned.
