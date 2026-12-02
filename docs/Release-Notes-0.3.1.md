# Codex Context Viewer 0.3.1

这一版减少了长期跟随 Codex 时的 WebView2 内存占用。

- 紧凑浮层、全页工作台、伴生栏和托盘面板首次使用时创建。第二个 Codex 窗口出现时才启用对应承载。
- 重型视图关闭后保留短暂重开窗口，再释放对应 WebView2 窗口。重开恢复此前的路由和界面状态。
- 隐藏视图暂停前端刷新，并在原生 WebView2 支持时进入休眠。无人使用的分析和工作台派生快照会回收。

## 安装或更新

下载 [Windows x64 ZIP][zip] 和 [SHA256SUMS.txt][sha] 到同一目录，在 PowerShell 运行以下校验。通过后解压并运行 `Install.cmd`。已有安装可用 `Update.cmd` 应用新包。需要回退时运行 `Rollback.cmd`。详见[使用指南](https://github.com/zhulongqihan/CodexContextViewer/blob/v0.3.1/docs/%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97.md)。

```powershell
$expected = ((Get-Content -LiteralPath .\SHA256SUMS.txt -TotalCount 1) -split '\s+')[0]
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath .\CodexContextViewer-0.3.1-windows-x64.zip).Hash
if ($actual -ine $expected) { throw 'SHA256 mismatch' }
```

本版 Windows x64 构建未签名。

## English

This release reduces background WebView2 memory while Viewer follows Codex. The compact panel, workbench, companion and tray controls are created on demand. A closed view stays available for a brief reopening grace period and then releases its WebView2 window. Reopening restores the view state. Hidden views pause polling and can suspend their WebView2 instance. Unused analytics and workbench snapshots expire.

Download the [Windows x64 ZIP][zip] and [SHA256 file][sha], verify them with the PowerShell command above, and extract the package. Use `Install.cmd` for a fresh install, `Update.cmd` for an existing installation, and `Rollback.cmd` to restore the previous version. The build is unsigned.

[zip]: https://github.com/zhulongqihan/CodexContextViewer/releases/download/v0.3.1/CodexContextViewer-0.3.1-windows-x64.zip
[sha]: https://github.com/zhulongqihan/CodexContextViewer/releases/download/v0.3.1/SHA256SUMS.txt
