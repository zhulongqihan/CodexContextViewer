# Codex Context Viewer

[简体中文](#简体中文) · [English](#english)

## 简体中文

Codex Context Viewer 是面向 Microsoft Store 版 Codex 的 Windows x64 独立监控工具。启动后，顶栏、圆球和紧凑浮层跟随 Codex 窗口。需要核对调用、回合或费用时，可以打开独立工作台或右侧伴生视图。

- **日常读数**涵盖上下文占用、长短周期额度快照、生成速度、累计 Token 与实时请求。
- **工作台**的 12 个模块支持日常、排障和自定义布局。总览可临时打开隐藏模块。用量明确区分最近请求、本会话累计和本机累计。费用明细区分 API 参考估算、缺费率和订阅实付。
- **会话跟随**在当前源码构建中会先核对窗口标题、侧栏选中的聊天和本地名称记录，再用可见正文确认读数。遇到同名或刚改名的聊天，会继续核对正文，也可以搜索聊天或粘贴官方会话链接来固定。
- **本机管理**支持简中、繁中和英文，可复制或导出脱敏诊断。安装、更新、回滚和卸载均由使用者明确触发。

### 截图

以下界面使用合成数据，展示 `main` 源码构建的界面。

| 顶栏与六瓣圆球 | 紧凑浮层 |
| --- | --- |
| ![顶栏和六瓣圆球](docs/assets/controls.png) | ![紧凑浮层](docs/assets/compact-panel.png) |
| [12 模块工作台](docs/assets/workbench.png) | [CTX-25 费用与缓存](docs/assets/cost-and-cache.png) |
| [用量与活动热力图](docs/assets/speed-and-activity.png) | [新设置首页](docs/assets/compact-settings.png) |
| [484 px 伴生栏](docs/assets/companion.png) | [深色设置](docs/assets/dark-settings.png) |
| [本机回环看板](docs/assets/loopback.png) | |

### 下载安装

需要 Windows 11 x64。安装时会检查 WebView2 Runtime 并提示下一步。下载 [v0.3.1 Windows x64 ZIP][zip] 和 [SHA256SUMS.txt][sha] 至同一目录，校验后解压并双击 `Install.cmd`。安装结束会显示版本、安装位置和下一步。切回 Codex 后，在顶栏点上下文环，或从圆球打开浮层。ZIP 包和可执行文件均未签名。

```powershell
$expected = ((Get-Content -LiteralPath .\SHA256SUMS.txt -TotalCount 1) -split '\s+')[0]
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath .\CodexContextViewer-0.3.1-windows-x64.zip).Hash
if ($actual -ine $expected) { throw 'SHA256 校验失败' }
```

在安装目录双击 `Status.cmd` 查看后台状态和跟随情况，双击 `Start.cmd` 可从已运行的实例打开控制面板。更新、回滚、自启和卸载各有独立入口。升级、数据保留和回滚见[使用指南](docs/使用指南.md)。版本区别见[发布说明](docs/Release-Notes-0.3.1.md)。

### 命令行与回环看板

在安装目录的终端运行下列命令。使用 `-Restart -BuildDirectory` 启用封存构建后，源码目录也可运行 `scripts\viewer-cli.ps1`。

```powershell
.\ViewerCLI.cmd --help
.\ViewerCLI.cmd usage --period week --source desktop --json
.\ViewerCLI.cmd monitor --once --json
.\ViewerCLI.cmd dashboard --port 0 --no-open
```

看板仅监听 `127.0.0.1`，启动后会打印包含临时访问路径的本机 URL。打开该 URL 查看用量，按 `Ctrl+C` 结束服务。

### 支持范围

当前验证基线为 Windows 11 x64（build 26200）及 Microsoft Store `OpenAI.Codex` `26.1120.6357.0`。后续宿主版本和其他发行渠道需单独验证。路线 B 使用 Viewer 自有窗口承载标题区、浮层、伴生视图与工作台，因此宿主输入框底栏、回复尾部与原生右侧标签不在支持范围内。常规运行只读使用本机 Codex 会话索引和 rollout 记录。额度、速度与费用以可观测数据为准，参考 API 费用与订阅实付分列。

## English

Codex Context Viewer is an independent Windows x64 overlay and workbench for the Microsoft Store edition of Codex. Its compact title-bar readings, radial shortcuts, and side companion follow the active Codex window. The workbench has 12 modules, quick daily and debugging layouts, and temporary access to hidden modules. Usage views distinguish the latest request, session totals, and device totals. Archive previews leave the current chat binding intact until you explicitly pin another chat. The screenshots above show the source build on `main` with synthetic data.

**Install** on Windows 11 x64. Download the [v0.3.1 ZIP][zip] and [SHA256 file][sha], verify the ZIP with the PowerShell check above, then extract it and double-click `Install.cmd`. The installer checks WebView2 and shows the installed version and next steps. Double-click `Status.cmd` for the process and follow state, or `Start.cmd` to reopen controls when Viewer is running. The binaries are unsigned. See the [User Guide](docs/使用指南.md) and [Release Notes](docs/Release-Notes-0.3.1.md) for updates, rollback, and data retention.

**CLI and dashboard** use `ViewerCLI.cmd --help` from the install directory. `usage --period week --json` returns UTC-aligned usage, `monitor --once --json` returns a local sample, and `dashboard --port 0 --no-open` prints the temporary loopback URL. The dashboard offers Today, 7 days, 30 days and All, plus paging, three languages, and light and dark themes. Periods use UTC. Timestamps appear in local browser time. Press `Ctrl+C` to close the server.

**Compatibility** was verified on Windows 11 x64 build 26200 and Microsoft Store `OpenAI.Codex` `26.1120.6357.0`. Viewer-owned windows provide attachment, docking, and the full workbench. The host composer, response footer, and native sidebar tabs are outside this integration. The current source build checks the header and selected sidebar chat against the read-only local title index, then verifies the visible messages before showing a reading. If titles are duplicated or a rename is still being saved, the viewer can use the visible messages or you can choose the chat. You can also paste an official chat link to pin it. Quota and timing reflect available logs, and estimated API costs are shown separately from subscription payments.

## 从源码构建 / Build from source

使用 Windows x64、PowerShell 7、Rust MSVC 工具链、Visual Studio 2022 的 C++ Build Tools 和 Windows SDK。渲染验收还需 Node.js、Playwright 和 Microsoft Edge。下列命令从任意盘符的仓库根目录执行。

Use PowerShell 7 on Windows x64 with the Rust MSVC toolchain, Visual Studio 2022 C++ Build Tools, and the Windows SDK. The render tests also need Node.js, Playwright, and Microsoft Edge. Run the commands from your checkout on any drive.

```powershell
git clone https://github.com/zhulongqihan/CodexContextViewer.git
Set-Location CodexContextViewer
$env:CCV_RUN_ROOT = Join-Path $env:LOCALAPPDATA 'CodexContextViewer-Dev'
.\scripts\start-viewer.ps1 -Build
.\scripts\start-viewer.ps1 -Status
```

`CCV_RUN_ROOT` 未设置时使用上述用户级目录。测试使用独立的合成记录。再次运行启动脚本或左键点击托盘图标，可以打开 Viewer 控制面板。启动前设 `CCV_DISABLE_ROLLOUTS=1` 可暂停会话读取，在控制面板可手动恢复。

`CCV_RUN_ROOT` defaults to the directory shown above. Tests use separate synthetic records. Run the launcher again or left-click the tray icon to open Viewer controls. Set `CCV_DISABLE_ROLLOUTS=1` before launch to pause session collection, then resume it from the controls.

```powershell
$testNode = Join-Path $env:CCV_RUN_ROOT 'browser-test'
npm install --prefix $testNode playwright
$env:CCV_PLAYWRIGHT_MODULE = Join-Path $testNode 'node_modules\playwright'
$sealed = .\scripts\stage-build.ps1
.\scripts\verify.ps1 -Suite Core -BuildDirectory $sealed.directory
.\scripts\verify.ps1 -Suite Workbench -BuildDirectory $sealed.directory
.\scripts\verify.ps1 -Suite HostIntegration -BuildDirectory $sealed.directory
.\scripts\verify.ps1 -Suite Release -BuildDirectory $sealed.directory
```

许可证 / License · [MIT](LICENSE)

[zip]: https://github.com/zhulongqihan/CodexContextViewer/releases/download/v0.3.1/CodexContextViewer-0.3.1-windows-x64.zip
[sha]: https://github.com/zhulongqihan/CodexContextViewer/releases/download/v0.3.1/SHA256SUMS.txt
