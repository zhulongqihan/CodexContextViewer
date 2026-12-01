#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9A-Fa-f]+$')][string[]]$SyntheticWindows,
    [Parameter(Mandatory)][switch]$ConfirmedSynthetic,
    [Parameter(Mandatory)][string]$RunRoot,
    [string[]]$SyntheticReferences
)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
if ($env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Live desktop following is disabled for this environment.' }
if (!$ConfirmedSynthetic -or $SyntheticWindows.Count -ne 2 -or $SyntheticWindows[0] -ieq $SyntheticWindows[1]) {
    throw 'Supply two distinct, confirmed synthetic window handles in A/B order.'
}
$runBase = $ccvRunRoot
$run = [IO.Path]::GetFullPath($RunRoot)
if (!$run.StartsWith($runBase + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'RunRoot must be inside the dedicated Viewer runtime.'
}
$temp = Join-Path $runBase 'm1-build-tmp'
$exe = Join-Path $runBase 'm1-target/debug/ccv-host.exe'
foreach ($path in @($run, $temp, $exe)) {
    for ($part = $path; $part; $part = Split-Path -LiteralPath $part) {
        $check = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if ($check -and ($check.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Reparse point in Viewer path.' }
    }
}

$oldTmp = $env:TMP
$oldTemp = $env:TEMP
try {
    $env:TMP = $temp
    $env:TEMP = $temp
    if (!('CcvRealPlacement' -as [type])) {
        Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class CcvRealPlacement
{
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; public Point(int x, int y) { X = x; Y = y; } }
    [StructLayout(LayoutKind.Sequential)] public struct Box { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct MonitorInfo { public uint Size; public Box Frame, Work; public uint Flags; }
    [StructLayout(LayoutKind.Sequential)] public struct Placement { public uint Size, Flags, Command; public Point Min, Max; public Box Normal; }
    public delegate bool MonitorCallback(IntPtr monitor, IntPtr dc, ref Box frame, IntPtr data);

    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flag);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Box frame);
    [DllImport("user32.dll")] private static extern bool GetWindowPlacement(IntPtr window, ref Placement placement);
    [DllImport("user32.dll")] private static extern bool SetWindowPlacement(IntPtr window, ref Placement placement);
    [DllImport("user32.dll")] private static extern IntPtr GetWindowLongPtrW(IntPtr window, int property);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr w,
        IntPtr l, uint flags, uint time, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y,
        int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint x, uint y, uint data, IntPtr extra);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr area, MonitorCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfoW(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern int GetPackageFullName(IntPtr process, ref uint length, StringBuilder name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint length);
    [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);

    private const string Package = "OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0";
    private const uint KeepBoundsAndFocus = 0x13;
    private const uint NoZOrderNoActivate = 0x14;

    private static long Scope(IntPtr window)
    {
        uint pid;
        if (GetAncestor(window, 2) != window || GetWindowThreadProcessId(window, out pid) == 0) return 0;
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return 0;
        try
        {
            var text = new StringBuilder(256);
            uint size = (uint)text.Capacity;
            if (GetPackageFullName(process, ref size, text) != 0 || text.ToString() != Package) return 0;
            text = new StringBuilder(4096);
            size = (uint)text.Capacity;
            if (!QueryFullProcessImageName(process, 0, text, ref size)
                || !text.ToString().EndsWith("\\ChatGPT.exe", StringComparison.OrdinalIgnoreCase)) return 0;
            long created, unused1, unused2, unused3;
            return GetProcessTimes(process, out created, out unused1, out unused2, out unused3) ? created : 0;
        }
        finally { CloseHandle(process); }
    }

    private static string Activate(IntPtr window, long instance)
    {
        if (instance == 0 || Scope(window) != instance || IsIconic(window)) return "scope-mismatch";
        if (GetForegroundWindow() == window) return "already-foreground";
        if (SetForegroundWindow(window) && GetForegroundWindow() == window) return "foreground-api";
        bool topmost = (GetWindowLongPtrW(window, -20).ToInt64() & 8) != 0;
        if (!topmost && !SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, KeepBoundsAndFocus)) return "lift-unavailable";
        try
        {
            Box box;
            if (!GetWindowRect(window, out box)) return "missing-frame";
            for (int y = box.T + 14; y < Math.Min(box.T + 65, box.B); y += 4)
            for (int x = box.L + (box.R - box.L) / 5; x < box.L + (box.R - box.L) * 4 / 5; x += 12)
            {
                var point = new Point(x, y);
                if (GetAncestor(WindowFromPoint(point), 2) != window) continue;
                IntPtr hit;
                if (SendMessageTimeoutW(window, 0x84, IntPtr.Zero, new IntPtr((y << 16) | (x & 0xffff)), 2, 80, out hit) == IntPtr.Zero
                    || hit.ToInt64() != 2) continue;
                Point old;
                if (!GetCursorPos(out old) || !SetCursorPos(x, y)) return "pointer-unavailable";
                try
                {
                    if (Scope(window) != instance || GetAncestor(WindowFromPoint(point), 2) != window) return "target-changed";
                    mouse_event(2, 0, 0, 0, IntPtr.Zero);
                    mouse_event(4, 0, 0, 0, IntPtr.Zero);
                    Thread.Sleep(200);
                    return GetForegroundWindow() == window ? "verified-caption-click" : "activation-not-confirmed";
                }
                finally { SetCursorPos(old.X, old.Y); }
            }
            return "verified-caption-unavailable";
        }
        finally { if (!topmost && Scope(window) == instance) SetWindowPos(window, new IntPtr(-2), 0, 0, 0, 0, KeepBoundsAndFocus); }
    }

    private static bool SameFrame(Box left, Box right)
    {
        return left.L == right.L && left.T == right.T && left.R == right.R && left.B == right.B;
    }

    public sealed class Outcome
    {
        public string AActivation, BActivation, BRestoredActivation;
        public uint InitialDpi, CrossDpi;
        public bool CrossMonitor, Narrow, Minimized, Restored, TopmostUnchanged, BothTargetsSurvived;
        public int NarrowWidthDip;
    }

    public static Outcome Run(IntPtr a, IntPtr b)
    {
        var value = new Outcome();
        IntPtr current = SetThreadDpiAwarenessContext(new IntPtr(-4));
        long aInstance = Scope(a), bInstance = Scope(b);
        if (aInstance == 0 || bInstance == 0)
        {
            SetThreadDpiAwarenessContext(current);
            throw new InvalidOperationException("Store window scope does not match.");
        }
        try
        {
            value.AActivation = Activate(a, aInstance);
            Thread.Sleep(1200);
            value.BActivation = Activate(b, bInstance);
            Thread.Sleep(1200);
            if (GetForegroundWindow() != b || IsIconic(b) || IsZoomed(b) || Scope(b) != bInstance) return value;
            Box original;
            var placement = new Placement { Size = 44 };
            if (!GetWindowRect(b, out original) || !GetWindowPlacement(b, ref placement)) return value;
            bool topmost = (GetWindowLongPtrW(b, -20).ToInt64() & 8) != 0;
            value.InitialDpi = GetDpiForWindow(b);
            var initialMonitor = MonitorFromWindow(b, 2);
            var other = IntPtr.Zero;
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr dc, ref Box box, IntPtr data)
            {
                if (monitor == initialMonitor) return true;
                other = monitor;
                return false;
            }, IntPtr.Zero);
            var info = new MonitorInfo { Size = 40 };
            try
            {
                if (Scope(b) == bInstance && other != IntPtr.Zero && GetMonitorInfoW(other, ref info))
                {
                    SetWindowPos(b, IntPtr.Zero, info.Work.L + 44, info.Work.T + 44,
                        original.R - original.L, original.B - original.T, NoZOrderNoActivate);
                    Thread.Sleep(1100);
                    value.CrossDpi = GetDpiForWindow(b);
                    value.CrossMonitor = MonitorFromWindow(b, 2) == other && value.CrossDpi != value.InitialDpi;
                    if (value.CrossDpi != 0 && Scope(b) == bInstance)
                    {
                        SetWindowPos(b, IntPtr.Zero, info.Work.L + 44, info.Work.T + 44,
                            (int)(390 * value.CrossDpi / 96), original.B - original.T, NoZOrderNoActivate);
                        Thread.Sleep(1050);
                        Box narrow;
                        if (GetWindowRect(b, out narrow))
                        {
                            value.NarrowWidthDip = (int)((narrow.R - narrow.L) * 96 / value.CrossDpi);
                            value.Narrow = value.NarrowWidthDip <= 560 && narrow.R - narrow.L < original.R - original.L;
                        }
                    }
                }
                if (Scope(b) == bInstance)
                {
                    ShowWindow(b, 6);
                    Thread.Sleep(650);
                    value.Minimized = IsIconic(b);
                }
            }
            finally
            {
                if (Scope(b) == bInstance)
                {
                    SetWindowPlacement(b, ref placement);
                    SetWindowPos(b, IntPtr.Zero, original.L, original.T,
                        original.R - original.L, original.B - original.T, NoZOrderNoActivate);
                    Thread.Sleep(650);
                    SetWindowPos(b, IntPtr.Zero, original.L, original.T,
                        original.R - original.L, original.B - original.T, NoZOrderNoActivate);
                    Box observed;
                    value.Restored = !IsIconic(b) && GetWindowRect(b, out observed) && SameFrame(original, observed);
                    value.TopmostUnchanged = ((GetWindowLongPtrW(b, -20).ToInt64() & 8) != 0) == topmost;
                    value.BRestoredActivation = Activate(b, bInstance);
                    Thread.Sleep(800);
                }
                value.BothTargetsSurvived = Scope(a) == aInstance && Scope(b) == bInstance;
            }
        }
        finally { SetThreadDpiAwarenessContext(current); }
        return value;
    }
}
'@
    }
    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    foreach ($value in @('--follow', '--run-root', $run, '--host', $SyntheticWindows[0], '--host', $SyntheticWindows[1], '--deadline-ms', '18500')) {
        $start.ArgumentList.Add($value)
    }
    if ($SyntheticReferences) {
        if ($SyntheticReferences.Count -ne 2) { throw 'Supply two separate synthetic references.' }
        $ids = @(foreach ($reference in $SyntheticReferences) {
            $value = [string]$reference -replace '^codex://threads/', ''
            $guid = [Guid]::Empty
            if (![Guid]::TryParseExact($value,'D',[ref]$guid) -or $guid -eq [Guid]::Empty) { throw 'An exact synthetic ID is invalid.' }
            $guid.ToString('D')
        })
        if ($ids[0] -eq $ids[1]) { throw 'Synthetic reference IDs must differ.' }
        $identity = Join-Path $runBase 'build\ContextViewer.Identity.exe'
        $item = Get-Item -LiteralPath $identity -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected identity helper link.' }
        $dataRoot = if ($env:CCV_TEST_CODEX_HOME) { $env:CCV_TEST_CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
        foreach ($value in @('--data-root',$dataRoot,'--identity-worker',$identity)) {
            $start.ArgumentList.Add($value)
        }
        $start.Environment['CCV_GATE_THREAD_A'] = $ids[0]
        $start.Environment['CCV_GATE_THREAD_B'] = $ids[1]
    }
    $start.WorkingDirectory = $runBase
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($entry in (Get-ViewerDevEnvironment).GetEnumerator()) { $start.Environment[$entry.Key] = $entry.Value }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $out = $process.StandardOutput.ReadToEndAsync()
        $err = $process.StandardError.ReadToEndAsync()
        $ready = Join-Path $run 'webview-ready.tmp'
        $elapsed = [Diagnostics.Stopwatch]::StartNew()
        while (!$process.HasExited -and !(Test-Path -LiteralPath $ready) -and $elapsed.ElapsedMilliseconds -lt 10000) {
            Start-Sleep -Milliseconds 80
        }
        if (!(Test-Path -LiteralPath $ready)) { throw 'WebView ready handshake missing.' }
        Start-Sleep -Milliseconds 1050
        $outcome = [CcvRealPlacement]::Run([intptr][Convert]::ToInt64($SyntheticWindows[0].Substring(2),16),
            [intptr][Convert]::ToInt64($SyntheticWindows[1].Substring(2),16))
        if (!$process.WaitForExit(24000)) { throw 'Follower did not exit within the observation budget.' }
        $null = $out.GetAwaiter().GetResult()
        $null = $err.GetAwaiter().GetResult()
        $summary = [ordered]@{
            scope = 'Two confirmed synthetic Store windows'
            nativeFollowerExitCode = $process.ExitCode
            operations = $outcome
            screenshotsTaken = $false
        }
        $summary | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $run 'operations.json') -Encoding utf8
        [pscustomobject]$summary
    }
    finally {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
}
finally {
    $env:TMP = $oldTmp
    $env:TEMP = $oldTemp
}
