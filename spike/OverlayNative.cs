using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class OverlayNative
{
    internal const uint ForegroundEvent = 3;
    internal const uint MinimizeStart = 0x16;
    internal const uint MinimizeEnd = 0x17;
    internal const uint DestroyEvent = 0x8001;
    internal const uint LocationEvent = 0x800b;
    private const uint QueryLimitedInformation = 0x1000;
    private const int ExtendedFrameBounds = 9;
    private const int Cloaked = 14;

    [StructLayout(LayoutKind.Sequential)]
    internal struct Rect
    {
        internal int Left, Top, Right, Bottom;
        internal Rectangle DrawingRect { get { return Rectangle.FromLTRB(Left, Top, Right, Bottom); } }
    }

    internal delegate bool EnumCallback(IntPtr hwnd, IntPtr data);
    internal delegate void WinEventCallback(IntPtr hook, uint kind, IntPtr hwnd, int objectId,
                                           int childId, uint thread, uint time);

    [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] internal static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] internal static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] internal static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll")] internal static extern IntPtr GetAncestor(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowText(IntPtr hwnd, StringBuilder title, int length);
    [DllImport("user32.dll")] internal static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] internal static extern bool EnumWindows(EnumCallback callback, IntPtr data);
    [DllImport("user32.dll")] internal static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] internal static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] internal static extern void mouse_event(uint flags, uint x, uint y, uint data, IntPtr extra);
    [DllImport("user32.dll")] internal static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] internal static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] internal static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] internal static extern int GetWindowRgn(IntPtr hwnd, IntPtr region);
    [DllImport("gdi32.dll")] internal static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")] internal static extern bool DeleteObject(IntPtr handle);
    [DllImport("user32.dll")] internal static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module,
        WinEventCallback callback, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] internal static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] private static extern int DwmRect(IntPtr hwnd, int attr, out Rect rect, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] private static extern int DwmInt(IntPtr hwnd, int attr, out int value, int size);
    [DllImport("shcore.dll")] private static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern int GetPackageFullName(IntPtr process, ref uint len, StringBuilder name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref uint size);

    internal static uint Pid(IntPtr hwnd)
    {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return pid;
    }

    internal static bool IsTarget(IntPtr hwnd, string package, string fixtureImage)
    {
        if (hwnd == IntPtr.Zero || GetAncestor(hwnd, 2) != hwnd) return false;
        IntPtr process = OpenProcess(QueryLimitedInformation, false, Pid(hwnd));
        if (process == IntPtr.Zero) return false;

        try
        {
            var image = new StringBuilder(32768);
            uint imageLength = (uint)image.Capacity;
            if (!QueryFullProcessImageName(process, 0, image, ref imageLength)) return false;
            if (fixtureImage != null)
                return String.Equals(image.ToString(), fixtureImage, StringComparison.OrdinalIgnoreCase);
            if (!String.Equals(Path.GetFileName(image.ToString()), "ChatGPT.exe", StringComparison.OrdinalIgnoreCase))
                return false;

            var packageName = new StringBuilder(256);
            uint packageLength = (uint)packageName.Capacity;
            return GetPackageFullName(process, ref packageLength, packageName) == 0
                && String.Equals(packageName.ToString(), package, StringComparison.Ordinal);
        }
        finally
        {
            CloseHandle(process);
        }
    }

    internal static List<IntPtr> TopLevelWindows()
    {
        var windows = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr data) { windows.Add(hwnd); return true; }, IntPtr.Zero);
        return windows;
    }

    internal static bool VisibleWindow(IntPtr hwnd)
    {
        int cloaked;
        return IsWindowVisible(hwnd) && !IsIconic(hwnd)
            && DwmInt(hwnd, Cloaked, out cloaked, sizeof(int)) == 0 && cloaked == 0;
    }

    internal static Rectangle Frame(IntPtr hwnd)
    {
        Rect rect;
        return DwmRect(hwnd, ExtendedFrameBounds, out rect, Marshal.SizeOf(typeof(Rect))) == 0
            ? rect.DrawingRect
            : Rectangle.Empty;
    }

    internal static uint MonitorDpi(IntPtr hwnd)
    {
        if (GetAwarenessFromDpiAwarenessContext(GetWindowDpiAwarenessContext(hwnd)) == 2)
            return GetDpiForWindow(hwnd);
        int scale;
        var monitor = MonitorFromWindow(hwnd, 2);
        return monitor != IntPtr.Zero && GetScaleFactorForMonitor(monitor, out scale) == 0 && scale > 0
            ? (uint)Math.Round(scale * .96, MidpointRounding.AwayFromZero)
            : 0;
    }
}
