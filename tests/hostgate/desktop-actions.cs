using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class CcvDesktopActions
{
    private const string StorePackage = "OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0";

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect frame);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect frame, int size);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetWindowLongPtrW(IntPtr window, int property);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr position, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint kind);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] private static extern bool OpenClipboard(IntPtr window);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetPackageFullName(IntPtr process, ref uint length, StringBuilder name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder path, ref uint length);
    [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("user32.dll")] private static extern uint SendInput(uint count, Input[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)] private struct Keyboard { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] private struct Mouse { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Explicit)] private struct Payload { [FieldOffset(0)] public Keyboard Key; [FieldOffset(0)] public Mouse Mouse; }
    [StructLayout(LayoutKind.Sequential)] private struct Input { public uint Kind; public Payload Payload; }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; public Point(int x, int y) { X = x; Y = y; } }

    public sealed class Target
    {
        public IntPtr Window { get; private set; }
        public uint Pid { get; private set; }
        public long Started { get; private set; }

        internal Target(IntPtr window, uint pid, long started) { Window = window; Pid = pid; Started = started; }

        public bool IsForeground()
        {
            return GetForegroundWindow() == Window && IsCurrent();
        }

        private bool IsCurrent() => GetWindowThreadProcessId(Window, out var pid) != 0 && pid == Pid
            && Inspect(Window)?.Started == Started;

        public bool Activate()
        {
            if (IsForeground()) return true;
            if (!IsCurrent()) return false;
            if (SetForegroundWindow(Window) && IsForeground()) return true;
            var dpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (dpi == IntPtr.Zero) return false;
            var topmost = (GetWindowLongPtrW(Window, -20).ToInt64() & 8) != 0;
            const uint noActivateOrGeometry = 0x13;
            var lifted = !topmost && SetWindowPos(Window, new IntPtr(-1), 0, 0, 0, 0, noActivateOrGeometry);
            try
            {
                if ((!topmost && !lifted) || !GetWindowRect(Window, out var box)) return false;
                var startedForeground = GetForegroundWindow();
                for (var y = box.Top + 12; y < Math.Min(box.Top + 70, box.Bottom); y += 5)
                for (var x = box.Left + (box.Right - box.Left) / 5; x < box.Left + (box.Right - box.Left) * 4 / 5; x += 20)
                {
                    var point = new Point(x, y);
                    if (GetAncestor(WindowFromPoint(point), 2) != Window) continue;
                    var coordinates = new IntPtr((y << 16) | (x & 0xffff));
                    if (SendMessageTimeoutW(Window, 0x84, IntPtr.Zero, coordinates, 2, 60, out var result) == IntPtr.Zero || result.ToInt64() != 2) continue;
                    if (!GetCursorPos(out var original) || !SetCursorPos(x, y)) return false;
                    try
                    {
                        if (!IsCurrent() || GetForegroundWindow() != startedForeground || GetAncestor(WindowFromPoint(point), 2) != Window) return false;
                        var clicks = new[] { MouseEvent(2), MouseEvent(4) };
                        if (SendInput(2, clicks, Marshal.SizeOf<Input>()) != 2) return false;
                        for (var attempt = 0; attempt < 10 && !IsForeground(); attempt++) Thread.Sleep(30);
                        return IsForeground();
                    }
                    finally { SetCursorPos(original.X, original.Y); }
                }
                return false;
            }
            finally
            {
                if (lifted && IsCurrent()) SetWindowPos(Window, new IntPtr(-2), 0, 0, 0, 0, noActivateOrGeometry);
                SetThreadDpiAwarenessContext(dpi);
            }
        }

        public Panel OpenViewerPanel(string viewerImage)
        {
            if (string.IsNullOrEmpty(viewerImage) || !Activate()) return null;
            var dpiMode = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (dpiMode == IntPtr.Zero) return null;
            try
            {
                if (DwmGetWindowAttribute(Window, 9, out var box, Marshal.SizeOf<Rect>()) != 0) return null;
                var dpi = GetDpiForWindow(Window);
                if (dpi == 0) return null;
                var point = new Point(box.Right - Scale(146, dpi), box.Top + Scale(100, dpi));
                Panel bar = null;
                for (var attempt = 0; attempt < 20 && IsForeground(); attempt++)
                {
                    bar = OwnedViewer(GetAncestor(WindowFromPoint(point), 2), viewerImage);
                    if (bar != null) break;
                    Thread.Sleep(80);
                }
                if (bar == null || !GetCursorPos(out var original) || !SetCursorPos(point.X, point.Y)) return null;
                try
                {
                    if (!IsForeground() || GetAncestor(WindowFromPoint(point), 2) != bar.Window) return null;
                    if (SendInput(2, new[] { MouseEvent(2), MouseEvent(4) }, Marshal.SizeOf<Input>()) != 2) return null;
                    for (var attempt = 0; attempt < 18; attempt++)
                    {
                        Thread.Sleep(50);
                        var panel = OwnedViewer(GetForegroundWindow(), viewerImage);
                        if (panel != null && panel.Window != bar.Window && panel.Pid == bar.Pid) return panel;
                    }
                    return null;
                }
                finally { SetCursorPos(original.X, original.Y); }
            }
            finally { SetThreadDpiAwarenessContext(dpiMode); }
        }

        public string VerifyExactLink(string link)
        {
            if (!CanonicalLink(link) || !IsForeground() || !IdleModifiers()) return "preflight";
            var sequence = GetClipboardSequenceNumber();
            if (!Keys(new[] { Key(0x11), Key(0x12), Key(0x4c), Key(0x4c, 2), Key(0x12, 2), Key(0x11, 2) })) return "key-delivery";
            for (var attempt = 0; attempt < 32 && IsForeground(); attempt++)
            {
                Thread.Sleep(30);
                if (GetClipboardSequenceNumber() == sequence || !ClipboardOwned()) continue;
                var match = MatchOwnedClipboard(link);
                if (match == null) continue;
                return match.Value ? "exact" : "mismatch";
            }
            if (!IsForeground()) return "focus-changed";
            if (GetClipboardSequenceNumber() == sequence) return "clipboard-not-written";
            return ClipboardOwned() ? "clipboard-unreadable" : "clipboard-owner-changed";
        }

        private bool ClipboardOwned()
        {
            var owner = GetClipboardOwner();
            return owner != IntPtr.Zero && GetWindowThreadProcessId(owner, out var pid) != 0 && pid == Pid;
        }

        private bool? MatchOwnedClipboard(string expected)
        {
            if (!ClipboardOwned() || !OpenClipboard(IntPtr.Zero)) return null;
            try
            {
                if (!ClipboardOwned()) return null;
                var value = GetClipboardData(13);
                if (value == IntPtr.Zero) return null;
                var size = GlobalSize(value).ToUInt64();
                if (size < 106 || size > 256) return false;
                var text = GlobalLock(value);
                if (text == IntPtr.Zero) return null;
                try
                {
                    if (Marshal.ReadInt16(text, 104) != 0) return false;
                    // Compare in place. No clipboard text or arbitrary link is materialized.
                    for (var index = 0; index < expected.Length; index++)
                    {
                        if ((char)Marshal.ReadInt16(text, 2 * index) != expected[index]) return false;
                    }
                    return true;
                }
                finally { GlobalUnlock(value); }
            }
            finally { CloseClipboard(); }
        }

        private bool Keys(Input[] events) => IsForeground() && SendInput((uint)events.Length, events, Marshal.SizeOf<Input>()) == events.Length;
    }

    private static bool IdleModifiers() => (GetAsyncKeyState(0x10) & 0x8000) == 0
        && (GetAsyncKeyState(0x11) & 0x8000) == 0 && (GetAsyncKeyState(0x12) & 0x8000) == 0;

    private static Input Key(ushort key, uint flags = 0) => new Input {
        Kind = 1, Payload = new Payload { Key = new Keyboard { Key = key, Flags = flags } }
    };

    private static Input MouseEvent(uint flags) => new Input { Payload = new Payload { Mouse = new Mouse { Flags = flags } } };

    public sealed class Panel
    {
        public IntPtr Window { get; private set; }
        public uint Pid { get; private set; }
        internal Panel(IntPtr window, uint pid) { Window = window; Pid = pid; }
    }

    private static int Scale(int logical, uint dpi) => (int)((logical * dpi + 48) / 96);

    private static Panel OwnedViewer(IntPtr window, string viewerImage)
    {
        if (window == IntPtr.Zero || GetAncestor(window, 2) != window || !IsWindowVisible(window) ||
            GetWindowThreadProcessId(window, out var pid) == 0) return null;
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return null;
        try
        {
            uint length = 1024;
            var path = new StringBuilder((int)length);
            return QueryFullProcessImageNameW(process, 0, path, ref length) &&
                string.Equals(path.ToString(), viewerImage, StringComparison.OrdinalIgnoreCase) ? new Panel(window, pid) : null;
        }
        finally { CloseHandle(process); }
    }

    public static bool CanonicalLink(string link)
    {
        return link != null && link.Length == 52 && link.StartsWith("codex://threads/", StringComparison.Ordinal)
            && Guid.TryParseExact(link.Substring(16), "D", out var id) && id != Guid.Empty
            && string.Equals(link.Substring(16), id.ToString("D"), StringComparison.Ordinal);
    }

    public static Target Inspect(IntPtr window)
    {
        if (window == IntPtr.Zero || GetAncestor(window, 2) != window || !IsWindowVisible(window) || IsIconic(window)
            || GetWindowThreadProcessId(window, out var pid) == 0) return null;
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return null;
        try
        {
            uint length = 256;
            var name = new StringBuilder((int)length);
            if (GetPackageFullName(process, ref length, name) != 0 || name.ToString() != StorePackage) return null;
            length = 1024;
            var path = new StringBuilder((int)length);
            if (!QueryFullProcessImageNameW(process, 0, path, ref length)
                || !path.ToString().EndsWith("\\ChatGPT.exe", StringComparison.OrdinalIgnoreCase)) return null;
            if (!GetProcessTimes(process, out var started, out _, out _, out _) || started == 0) return null;
            return new Target(window, pid, started);
        }
        finally { CloseHandle(process); }
    }
}
