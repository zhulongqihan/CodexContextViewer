#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$RunRoot,
    [Parameter(Mandatory)][string[]]$SyntheticReferences,
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9a-fA-F]+$')][string[]]$SyntheticWindows,
    [ValidateSet('All', 'Switches', 'PinAndReply')][string]$Part = 'All',
    [ValidateRange(1, 15)][int]$Minutes = 15,
    [switch]$Automatic
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$runtime = $ccvRunRoot
if ($env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'The current environment permits Viewer-owned HostGate fixtures only.' }
$run = [IO.Path]::GetFullPath($RunRoot)
if (!$run.StartsWith($runtime + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or
    (Test-Path -LiteralPath $run)) { throw 'Use an unused directory under the Viewer runtime.' }
$native = Join-Path $run 'native'
$program = Join-Path $runtime 'm1-target/debug/ccv-host.exe'
$helper = Join-Path $runtime 'build/ContextViewer.Identity.exe'
$helperNative = Join-Path $runtime 'build/ContextViewer.Identity.Native.dll'
foreach ($path in @($run, $program, $helper, $helperNative)) {
    for ($component = $path; $component; $component = Split-Path -LiteralPath $component) {
        $item = Get-Item -LiteralPath $component -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'HostGate live verification rejects reparse points.'
        }
    }
}
if (!$IsWindows -or !$env:USERPROFILE -or !(Test-Path -LiteralPath $program -PathType Leaf) -or
    !(Test-Path -LiteralPath $helper -PathType Leaf) -or !(Test-Path -LiteralPath $helperNative -PathType Leaf)) {
    throw 'The Windows HostGate build is required.'
}
if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne [Threading.ApartmentState]::STA) {
    throw 'Start the interactive verifier using pwsh -STA.'
}
if ($SyntheticReferences.Count -ne 2 -or $SyntheticWindows.Count -ne 2 -or $SyntheticWindows[0] -ieq $SyntheticWindows[1]) {
    throw 'Two official synthetic references and two verified native windows are required in A/B order.'
}
if ($Automatic -and $Part -eq 'PinAndReply') { throw 'Automatic pin and reply require the preceding switch oracle in the same process.' }

function Parse-Reference([string]$Value, [switch]$RequireLink) {
    if ($Value -cmatch '^codex://threads/(?<id>[0-9a-fA-F-]{36})$') { $Value = $Matches.id }
    elseif ($RequireLink) { return $null }
    $id = [guid]::Empty
    if ([guid]::TryParseExact($Value, 'D', [ref]$id) -and $id -ne [guid]::Empty) { return $id }
    $null
}

$references = @($SyntheticReferences | ForEach-Object { Parse-Reference $_ })
if ($references.Count -ne 2 -or $references -contains $null -or $references[0] -eq $references[1]) {
    throw 'The synthetic references are malformed or not distinct.'
}
if ($Automatic) {
    $project = Split-Path -Parent $PSScriptRoot
    $actionSource = Join-Path $project 'tests/hostgate/desktop-actions.cs'
    if ((Get-Item -LiteralPath $actionSource).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid actions source.' }
    $oldTemp = $env:TEMP
    $oldTmp = $env:TMP
    try {
        $env:TEMP = Join-Path $runtime 'm1-build-tmp'
        $env:TMP = $env:TEMP
        if (!('CcvDesktopActions' -as [type])) { Add-Type -Path $actionSource }
    }
    finally { $env:TEMP = $oldTemp; $env:TMP = $oldTmp }
    $scope = [ordered]@{}
    foreach ($referenceWindow in $SyntheticWindows) {
        $handle = [IntPtr][Convert]::ToInt64($referenceWindow.Substring(2),16)
        $target = [CcvDesktopActions]::Inspect($handle)
        if (!$target) { throw 'Both authorized synthetic windows must be present for the automated run.' }
        $scope[$referenceWindow] = $target
    }
}
else { Add-Type -AssemblyName System.Windows.Forms, System.Drawing }

function Unix-Millis { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

function Read-DesktopStep([string]$Instruction, [int[]]$Expected, [string]$Action = '确认') {
    if ($process.HasExited) { return $null }
    $dialog = [Windows.Forms.Form]::new()
    $dialog.Text = 'Codex Context Viewer · HostGate 独立真值'
    $dialog.StartPosition = 'CenterScreen'
    $dialog.Width = 590
    $dialog.Height = 320
    $dialog.MinimizeBox = $true
    $dialog.MaximizeBox = $false
    $dialog.Font = [Drawing.Font]::new('Microsoft YaHei UI', 10)
    $instructions = [Windows.Forms.Label]::new()
    $instructions.Text = $Instruction
    $instructions.SetBounds(18, 16, 536, 90)
    $dialog.Controls.Add($instructions)
    $fields = [Collections.Generic.List[Windows.Forms.TextBox]]::new()
    for ($index = 0; $index -lt $Expected.Count; $index++) {
        $label = [Windows.Forms.Label]::new()
        $label.Text = ('窗口 {0} 当前深链' -f $(if ($index -eq 0) { 'A' } else { 'B' }))
        $label.SetBounds(18, (112 + 36 * $index), 145, 28)
        $dialog.Controls.Add($label)
        $field = [Windows.Forms.TextBox]::new()
        $field.MaxLength = 90
        $field.SetBounds(164, (112 + 36 * $index), 390, 28)
        $dialog.Controls.Add($field)
        $fields.Add($field)
    }
    $errorText = [Windows.Forms.Label]::new()
    $errorText.ForeColor = [Drawing.Color]::Firebrick
    $errorText.SetBounds(18, 186, 536, 25)
    $dialog.Controls.Add($errorText)
    $ok = [Windows.Forms.Button]::new()
    $ok.SetBounds(344, 222, 102, 34)
    $ok.Text = $Action
    $ok.Add_Click({
        for ($i = 0; $i -lt $fields.Count; $i++) {
            $value = Parse-Reference ($fields[$i].Text.Trim()) -RequireLink
            if ($value -ne $references[$Expected[$i]]) {
                $errorText.Text = '当前深链与本步预期不符，请从对应窗口重新复制。'
                $fields[$i].Focus() | Out-Null
                return
            }
        }
        $dialog.DialogResult = [Windows.Forms.DialogResult]::OK
    })
    $dialog.Controls.Add($ok)
    $dialog.AcceptButton = $ok
    $cancel = [Windows.Forms.Button]::new()
    $cancel.SetBounds(453, 222, 102, 34)
    $cancel.Text = '停止验证'
    $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
    $dialog.Controls.Add($cancel)
    $minimize = [Windows.Forms.Button]::new()
    $minimize.SetBounds(18, 222, 124, 34)
    $minimize.Text = '最小化验证器'
    $minimize.Add_Click({ $dialog.WindowState = [Windows.Forms.FormWindowState]::Minimized })
    $dialog.Controls.Add($minimize)
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 500
    $timer.Add_Tick({
        if ($process.HasExited) { $dialog.Close() }
    })
    try {
        $timer.Start()
        if ($dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) { return (Unix-Millis) }
        $null
    }
    finally {
        $timer.Stop()
        $timer.Dispose()
        $dialog.Dispose()
    }
}

[IO.Directory]::CreateDirectory($run) | Out-Null
$pinTools = $null
if ($Automatic -and $Part -eq 'All') {
    $pinTools = & (Join-Path $PSScriptRoot 'hostgate-live-pin.ps1') -RunRoot (Join-Path $run 'pin-build') -BuildOnly
}
$start = [Diagnostics.ProcessStartInfo]::new($program)
$start.WorkingDirectory = $run
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
foreach ($arg in @('--follow', '--run-root', $native, '--deadline-ms', ($Minutes * 60000),
    '--host', $SyntheticWindows[0].ToLowerInvariant(), '--host', $SyntheticWindows[1].ToLowerInvariant(),
    '--data-root', $(if ($env:CCV_TEST_CODEX_HOME) { $env:CCV_TEST_CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }), '--identity-worker', $helper)) {
    $start.ArgumentList.Add([string]$arg)
}
$start.Environment['CCV_GATE_THREAD_A'] = $references[0].ToString('D')
$start.Environment['CCV_GATE_THREAD_B'] = $references[1].ToString('D')
$start.Environment['TEMP'] = $run
$start.Environment['TMP'] = $run
foreach ($entry in (Get-ViewerDevEnvironment).GetEnumerator()) { $start.Environment[$entry.Key] = $entry.Value }
$process = [Diagnostics.Process]::Start($start)
$stdout = $process.StandardOutput.ReadToEndAsync()
$stderr = $process.StandardError.ReadToEndAsync()
$oracle = [ordered]@{
    version = 1
    method = if ($Automatic) { 'automated-official-deep-link' } else { 'manual-official-deep-link' }
    part = $Part
    binarySha256 = @{
        host = (Get-FileHash -LiteralPath $program).Hash
        identityWorker = (Get-FileHash -LiteralPath $helper).Hash
        identityNative = (Get-FileHash -LiteralPath $helperNative).Hash
    }
    startedAtUnixMs = Unix-Millis
    initial = $null
    steps = [Collections.Generic.List[object]]::new()
    pin = $null
    liveReply = $null
    finishedAtUnixMs = $null
}
$switchArgs = $null

try {
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    $ready = Join-Path $native 'webview-ready.tmp'
    while (!$process.HasExited -and !(Test-Path -LiteralPath $ready) -and $deadline.ElapsedMilliseconds -lt 12000) {
        Start-Sleep -Milliseconds 80
    }
    if (!(Test-Path -LiteralPath $ready)) { throw 'Viewer did not acknowledge WebView readiness.' }
    if ($Automatic) {
        $confirm = {
            param([string]$Window,[string]$Thread)
            $target = $scope[$Window]
            if (!$target -or !$target.Activate()) { return $false }
            $target.VerifyExactLink('codex://threads/' + $Thread) -ceq 'exact'
        }.GetNewClosure()
        if (!(& $confirm $SyntheticWindows[0] $references[0].ToString('D'))) { throw 'Synthetic A could not be verified independently.' }
        Start-Sleep -Milliseconds 550
        if (!(& $confirm $SyntheticWindows[1] $references[1].ToString('D'))) { throw 'Synthetic B could not be verified independently.' }
        Start-Sleep -Milliseconds 550
        $result = & (Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1') -RunRoot (Join-Path $run 'switch') `
            -Mode Run -SyntheticWindows $SyntheticWindows -SyntheticReferences $SyntheticReferences -ConfirmWindow $confirm
        $oracle.initial = $result.initial
        foreach ($step in $result.steps) { $oracle.steps.Add($step) }
        $oracle.switchRestored = $result.restored
        $oracle.switchStoppedAt = $result.stoppedAt
        if ($Part -ne 'All' -or !$result.restored -or $result.steps.Count -ne 20) { return }

        $switchArgs = @{
            RunRoot = Join-Path $run 'switch'
            SyntheticWindows = $SyntheticWindows
            SyntheticReferences = $SyntheticReferences
            ConfirmWindow = $confirm
        }
        $target = $scope[$SyntheticWindows[0]]
        if (!(& $confirm $SyntheticWindows[0] $references[0].ToString('D'))) { throw 'Synthetic A is unconfirmed before the Viewer form test.' }
        $panel = $target.OpenViewerPanel($program)
        if (!$panel) { throw 'Could not open the verified Viewer panel.' }
        $panelHandle = '0x{0:X}' -f $panel.Window.ToInt64()
        $pinEntry = Join-Path $PSScriptRoot 'hostgate-live-pin.ps1'
        $pinCommon = @{
            PanelHwnd = $panelHandle; ViewerWorkerPid = $panel.Pid; ConfirmedHostHwnd = $SyntheticWindows[0]
            SyntheticReferenceB = $references[1].ToString('D')
        }
        function Viewer-Form([string]$Operation,[string]$Case) {
            $path = Join-Path $run $Case
            [IO.Directory]::CreateDirectory($path) | Out-Null
            Copy-Item -LiteralPath $pinTools -Destination (Join-Path $path 'own-panel-pin.exe')
            & $pinEntry @pinCommon -RunRoot $path -Operation $Operation
        }
        $pinned = Viewer-Form Pin 'pin-initial'
        if ($pinned.exitCode -ne 0 -or !$pinned.pinnedB) { throw 'Visible Viewer did not acknowledge the fixed synthetic B binding.' }
        $toB = & (Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1') @switchArgs -Mode Step -Target B
        if (!$target.Activate()) { throw 'Synthetic left window could not be activated after the switch.' }
        $holdB = Viewer-Form Observe 'pin-held-with-B'
        if ($holdB.exitCode -ne 0 -or !$holdB.pinnedB) { throw 'Viewer did not preserve the fixed reading while the host showed B.' }
        $toA = & (Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1') @switchArgs -Mode Step -Target A
        if (!$target.Activate()) { throw 'Synthetic left window could not be activated after restoration.' }
        $holdA = Viewer-Form Observe 'pin-held-with-A'
        if ($holdA.exitCode -ne 0 -or !$holdA.pinnedB) { throw 'Viewer did not preserve the fixed reading after host restoration to A.' }
        $clear = Viewer-Form Unpin 'pin-clear'
        if ($clear.exitCode -ne 0 -or !$clear.unpinned) { throw 'Visible Viewer did not acknowledge removal of the manual binding.' }
        $oracle.pin = @{
            hostA='A'; fixedThread='B'; armedAtUnixMs=$pinned.pinAtUnixMs; verifiedAtUnixMs=$pinned.pinnedBUiAtUnixMs
            hostBVerifiedAtUnixMs=$toB.leftExactAtUnixMs; hostARestoredAtUnixMs=$toA.leftExactAtUnixMs
            unpinAtUnixMs=$clear.unpinAtUnixMs; unpinVerifiedAtUnixMs=$clear.unpinnedUiAtUnixMs
        }

        $sent = & (Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1') @switchArgs -Mode Send
        if ($sent.exitCode -ne 0 -or !$sent.submitted) { throw 'The single synthetic send did not report a confirmed submission.' }
        $replyClock = [Diagnostics.Stopwatch]::StartNew()
        while (!$process.HasExited -and $replyClock.Elapsed.TotalSeconds -lt 105) { Start-Sleep -Milliseconds 500 }
        $oracle.liveReply = @{ A='A'; sendCount=1; armedAtUnixMs=$sent.armedAtUnixMs; verifiedAtUnixMs=(Unix-Millis) }
        return
    }
    $checked = Read-DesktopStep '保持两个合成窗并排。窗口 A 打开原会话 A，窗口 B 打开原会话 B。分别激活两窗，等 Viewer 读数稳定，再从当前聊天复制官方 codex://threads/… 深链并分别粘贴。' @(0, 1)
    if (!$checked) { return }
    $oracle.initial = @{ A = 'A'; B = 'B'; verifiedAtUnixMs = $checked }

    if ($Part -ne 'PinAndReply') {
        for ($step = 1; $step -le 20; $step++) {
            $target = if ($step % 2) { 1 } else { 0 }
            $alias = @('A', 'B')[$target]
            $armed = Unix-Millis
            $checked = Read-DesktopStep "第 $step / 20 轮。将窗口 A 切到会话 $alias，等 Viewer 状态稳定。分别激活两窗并复制两窗当前聊天的官方深链。窗口 B 不切会话。" @($target, 1)
            if (!$checked) { return }
            $oracle.steps.Add(@{ step = $step; armedAtUnixMs = $armed; verifiedAtUnixMs = $checked; A = $alias; B = 'B' })
        }
    }
    if ($Part -eq 'Switches') { return }

    $armed = Read-DesktopStep '固定测试。确认后保持窗口 A 显示原会话 A。在窗口 A 的 Viewer 面板正常粘贴会话 B 的官方深链，点击“固定会话”。' @() '开始固定'
    if (!$armed) { return }
    $checked = Read-DesktopStep '维持窗口 A 原聊天。Viewer 面板显示已固定会话 B 后，从 Codex 窗口 A 当前聊天复制官方深链。' @(0)
    if (!$checked) { return }
    $clear = Read-DesktopStep '解除固定测试。确认后返回窗口 A 的 Viewer 面板，点击“恢复自动”。' @() '开始解除'
    if (!$clear) { return }
    $restored = Read-DesktopStep 'Viewer 重新自动显示会话 A 后，从 Codex 窗口 A 当前聊天复制官方深链。' @(0)
    if (!$restored) { return }
    $oracle.pin = @{ hostA = 'A'; fixedThread = 'B'; armedAtUnixMs = $armed; verifiedAtUnixMs = $checked; unpinAtUnixMs = $clear; unpinVerifiedAtUnixMs = $restored }

    $armed = Read-DesktopStep '真实新增回复测试。确认后只在合成会话 A 发一次简短的合成请求。回复完成后保持窗口可见，直到 Viewer 用量刷新。' @() '开始记录'
    if (!$armed) { return }
    $checked = Read-DesktopStep '新回复已写入且 Viewer 刷新后，从当前 Codex 窗口 A 复制官方深链。然后可在 Viewer 控制条点击 × 收尾。' @(0)
    if (!$checked) { return }
    $oracle.liveReply = @{ A = 'A'; armedAtUnixMs = $armed; verifiedAtUnixMs = $checked }
}
catch {
    if (!$Automatic) { throw }
    # Preserve the completed steps even if a later desktop action declines.
    $oracle.automationInterrupted = $true
    Write-Verbose $_.Exception.Message
}
finally {
    if ($Automatic -and $switchArgs) {
        try {
            $oracle.switchRestored = & (Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1') @switchArgs -Mode Restore
        }
        catch { $oracle.switchRestored = $false }
    }
    $oracle.finishedAtUnixMs = Unix-Millis
    $oracle | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $run 'oracle.json') -Encoding utf8NoBOM
    if ($Automatic -and !$process.HasExited) {
        [IO.File]::WriteAllText((Join-Path $native 'gate-stop.tmp'), 'stop')
        if (!$process.WaitForExit(15000)) { throw 'Automated desktop Viewer did not complete graceful release.' }
    }
    elseif (!$process.HasExited -and !$process.WaitForExit(15000)) {
        $null = Read-DesktopStep '本轮操作已结束。回到任一合成窗口，在 Viewer 控制条点击 × 退出并保存证据。若不操作，Viewer 会在本轮时限到达后自动退出。' @() '关闭提示'
        $process.WaitForExit()
    }
    $null = $stdout.GetAwaiter().GetResult()
    $null = $stderr.GetAwaiter().GetResult()
    $process.Dispose()
    $validated = & (Join-Path $PSScriptRoot 'hostgate-live-validate.ps1') -RunRoot $run
    $validated | ConvertTo-Json -Depth 15 | Set-Content -LiteralPath (Join-Path $run 'validated.json') -Encoding utf8NoBOM
    $validated
}
