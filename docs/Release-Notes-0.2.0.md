# Codex Context Viewer 0.2.0

2026-12-01 · Windows x64

- 从 Codex 窗口标题栏快速查看真实上下文、额度快照、速度和累计 Token。浮层新增「打开独立全页」文字按钮，与「打开右侧伴生视图」并列。
- 独立全页提供 12 模块工作台、用量与缓存费用、调用轨迹、速度比较及会话洞察。「工具调用」计数可直达上下文解剖的工具分类。已知 rollout 事件类型和状态支持简体、繁体和英文。
- 设置提供模型窗口和连接来源说明、额度余量提醒、缓存命中诊断、脱敏诊断复制与导出，以及可重建统计缓存维护。宿主设置和账号操作由 Codex 的正式入口管理。
- Windows x64 ZIP 提供当前用户安装、退出回收、保留 Viewer 数据的升级、回滚和卸载。更新需要显式确认。发布资产带 SHA256 校验清单。

本版验证基线为 Windows 11 build 26200 上的 Microsoft Store `OpenAI.Codex` 26.1120.6357.0 x64。读数受本机日志覆盖和窗口绑定影响。安装版在同机隔离目录中复验了 WebView2 启动、升级、失败回滚及数据保留。

### 下载与校验 / Download and verify

这是在 Windows x64 本机封存的构建，二进制未签名。将 [Windows x64 ZIP](https://github.com/zhulongqihan/CodexContextViewer/releases/download/v0.2.0/CodexContextViewer-0.2.0-windows-x64.zip) 和 [SHA256SUMS.txt](https://github.com/zhulongqihan/CodexContextViewer/releases/download/v0.2.0/SHA256SUMS.txt) 放至同一目录，运行以下命令。校验通过后解压并运行 `Install.cmd`。 [使用指南](https://github.com/zhulongqihan/CodexContextViewer/blob/v0.2.0/docs/%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97.md)

This locally built Windows x64 package contains unsigned binaries. Compare the ZIP against `SHA256SUMS.txt`, then extract it and run `Install.cmd`.

```powershell
$expected = ((Get-Content -LiteralPath .\SHA256SUMS.txt -TotalCount 1) -split '\s+')[0]
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath .\CodexContextViewer-0.2.0-windows-x64.zip).Hash
if ($actual -ine $expected) { throw 'SHA256 mismatch' }
```
