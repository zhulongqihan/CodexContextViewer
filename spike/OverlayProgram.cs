using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.Windows.Forms;

internal static class OverlayProgram
{
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (!OverlayNative.SetProcessDpiAwarenessContext(new IntPtr(-4)))
                throw new InvalidOperationException("Per Monitor V2 DPI awareness setup failed.");

            switch (args[0])
            {
                case "check": return Check(args[1]);
                case "fixture": return OverlayFixture.Run(args[1]);
                case "follow": return Follow(args[1], args[2], null, Int32.Parse(args[3], CultureInfo.InvariantCulture));
                case "fixture-target": return Follow(args[1], null, Application.ExecutablePath, 30);
                default: return 2;
            }
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine(exception.GetType().Name + ": " + exception.Message);
            return 1;
        }
    }

    private static int Check(string package)
    {
        Console.WriteLine("screens={0}|dpiMode=per-monitor-v2|interactive={1}",
            Screen.AllScreens.Length, Environment.UserInteractive);
        int targets = 0;
        foreach (IntPtr hwnd in OverlayNative.TopLevelWindows())
        {
            if (!OverlayNative.IsTarget(hwnd, package, null)) continue;
            Rectangle frame = OverlayNative.Frame(hwnd);
            if (frame.IsEmpty || !OverlayNative.VisibleWindow(hwnd)) continue;
            targets++;
            Console.WriteLine("storeWindow={0}|frameWidthPx={1}|frameHeightPx={2}|windowDpi={3}|monitorDpi={4}|foreground={5}",
                targets, frame.Width, frame.Height, OverlayNative.GetDpiForWindow(hwnd),
                OverlayNative.MonitorDpi(hwnd), OverlayNative.GetForegroundWindow() == hwnd);
        }
        Console.WriteLine("visibleStoreWindows={0}", targets);
        return 0;
    }

    private static int Follow(string handle, string package, string fixtureImage, int seconds)
    {
        var hwnd = new IntPtr(Int64.Parse(handle, CultureInfo.InvariantCulture));
        if (!OverlayNative.IsTarget(hwnd, package, fixtureImage))
        {
            Console.Error.WriteLine("Explicit target did not match the requested window process.");
            return 3;
        }
        Console.WriteLine("targetScope={0}", fixtureImage == null ? "confirmed-synthetic-store-window" : "owned-fixture-window");
        using (var overlay = new OverlaySurface(hwnd, seconds))
        {
            overlay.FormClosed += delegate { Application.ExitThread(); };
            overlay.StartTracking();
            Application.Run();
        }
        return 0;
    }
}
