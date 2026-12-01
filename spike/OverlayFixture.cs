using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class OverlayFixture
{
    private sealed class Cover : NativeWindow, IDisposable
    {
        internal void Show(Rectangle bounds)
        {
            CreateHandle(new CreateParams
            {
                Caption = "Viewer Spike owned cover",
                Style = unchecked((int)0x80000000), // WS_POPUP
                ExStyle = 0x08000000 | 0x80,
                X = bounds.X,
                Y = bounds.Y,
                Width = bounds.Width,
                Height = bounds.Height
            });
            OverlayNative.SetWindowPos(Handle, new IntPtr(-1), bounds.X, bounds.Y, bounds.Width,
                bounds.Height, 0x10 | 0x40); // HWND_TOPMOST, SWP_NOACTIVATE | SWP_SHOWWINDOW
        }

        public void Dispose() { if (Handle != IntPtr.Zero) DestroyHandle(); }
    }

    private static void Emit(string name, bool passed)
    {
        Console.WriteLine("fixture={0}|passed={1}", name, passed);
    }

    internal static int Run(string evidenceDirectory)
    {
        Rectangle work = Screen.PrimaryScreen.WorkingArea;
        using (var host = new Form
        {
            Text = "Viewer Spike · synthetic window",
            StartPosition = FormStartPosition.Manual,
            BackColor = Color.FromArgb(231, 237, 241),
            Size = new Size(Math.Min(640, work.Width - 40), Math.Min(440, work.Height - 40)),
            Location = new Point(work.Left + 20, work.Top + 20)
        })
        using (var cover = new Cover())
        using (var other = new Form { Text = "Viewer Spike · owned focus target", ShowInTaskbar = false })
        {
            host.Show();
            host.Activate();
            Pause(100);
            if (OverlayNative.GetForegroundWindow() != host.Handle)
            {
                bool assisted = ActivateOwnedCaption(host);
                Console.WriteLine("ownedFixtureCaptionActivation={0}", assisted);
            }
            using (Process follower = StartFollower(host.Handle))
            {
                try
                {
                    IntPtr overlay = FindFollower(follower.Id);
                    bool foreground = OverlayNative.GetForegroundWindow() == host.Handle;
                    bool visible = foreground && Wait(() => OverlayNative.IsWindowVisible(overlay), 2000);
                    Emit("owned-host-foreground", foreground);
                    Emit("visible", visible);
                    if (!visible)
                    {
                        if (overlay != IntPtr.Zero)
                            OverlayNative.PostMessage(overlay, 0x10, IntPtr.Zero, IntPtr.Zero);
                        if (!Wait(() => follower.HasExited, 1200)) KillOwned(follower);
                        ReadProcess(follower);
                        return 4;
                    }
                    Emit("initial-anchor", AnchorOkay(host.Handle, overlay));
                    var box = NativeRect(overlay);
                    int radiusOffset = Dip(host.Handle, 51);
                    var ball = new Point(box.Width - radiusOffset, box.Height - radiusOffset);
                    var empty = new Point(box.Left + 12, box.Top + 48);
                    Emit("blank-hit-goes-to-owned-host",
                        OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(empty), 2) == host.Handle);
                    var caption = new Point(OverlayNative.Frame(host.Handle).Right - 22, OverlayNative.Frame(host.Handle).Top + 14);
                    Emit("caption-hit-goes-to-owned-host",
                        OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(caption), 2) == host.Handle);
                    Emit("ball-hit-goes-to-viewer",
                        OverlayNative.WindowFromPoint(new Point(box.Left + ball.X, box.Top + ball.Y)) == overlay);

                    Mouse(overlay, 0x201, ball);
                    Mouse(overlay, 0x202, ball);
                    Point upperPetal = new Point(box.Left + ball.X, box.Top + ball.Y - Dip(host.Handle, 30));
                    Emit("six-petal-open", Wait(() => OverlayNative.WindowFromPoint(upperPetal) == overlay, 800)
                        && Petals(h => OverlayNative.WindowFromPoint(h) == overlay, host.Handle, box, ball) == 6);

                    Point dropped = new Point(ball.X - Dip(host.Handle, 85), ball.Y - Dip(host.Handle, 69));
                    Mouse(overlay, 0x201, ball);
                    Mouse(overlay, 0x200, dropped);
                    Mouse(overlay, 0x202, dropped);
                    Emit("ball-drag", Wait(() =>
                        OverlayNative.WindowFromPoint(new Point(box.Left + dropped.X, box.Top + dropped.Y)) == overlay
                        && OverlayNative.WindowFromPoint(new Point(box.Left + ball.X, box.Top + ball.Y)) != overlay, 800));
                    Emit("owned-window-screenshot", SaveOwnedImage(host.Handle, overlay, Path.Combine(evidenceDirectory, "fixture-six-petals.png")));

                    host.Location = new Point(host.Left + 70, host.Top + 45);
                    Emit("move-anchor", Wait(() => AnchorOkay(host.Handle, overlay), 1500));
                    host.Width = 300;
                    Emit("narrow-anchor", Wait(() => AnchorOkay(host.Handle, overlay), 1500));
                    Emit("owned-narrow-screenshot", SaveOwnedImage(host.Handle, overlay, Path.Combine(evidenceDirectory, "fixture-narrow.png")));
                    cover.Show(new Rectangle(NativeRect(overlay).Right - 70, NativeRect(overlay).Top, 75, 75));
                    Emit("occlusion", Wait(() => OverlayNative.GetForegroundWindow() == host.Handle
                        && !OverlayNative.IsWindowVisible(overlay), 1300));
                    cover.Dispose();
                    Emit("uncover", Wait(() => OverlayNative.IsWindowVisible(overlay), 1300));

                    other.Show();
                    other.Activate();
                    Emit("focus-loss", Wait(() => OverlayNative.GetForegroundWindow() == other.Handle
                        && !OverlayNative.IsWindowVisible(overlay), 1300));
                    host.Activate();
                    Emit("focus-return", Wait(() => OverlayNative.GetForegroundWindow() == host.Handle
                        && OverlayNative.IsWindowVisible(overlay), 1300));
                    other.Hide();

                    host.WindowState = FormWindowState.Minimized;
                    Emit("minimize", Wait(() => OverlayNative.IsIconic(host.Handle)
                        && !OverlayNative.IsWindowVisible(overlay), 1300));
                    host.WindowState = FormWindowState.Normal;
                    host.Activate();
                    Emit("restore", Wait(() => OverlayNative.GetForegroundWindow() == host.Handle
                        && OverlayNative.IsWindowVisible(overlay) && AnchorOkay(host.Handle, overlay), 1300));

                    CrossScreen(host, overlay, evidenceDirectory);
                    var close = new Point(NativeRect(overlay).Width - Dip(host.Handle, 20), Dip(host.Handle, 14));
                    Mouse(overlay, 0x201, close);
                    Mouse(overlay, 0x202, close);
                    bool exited = Wait(() => follower.HasExited, 1800);
                    Emit("normal-stop", exited && follower.ExitCode == 0 && !OverlayNative.IsWindow(overlay)
                        && OverlayNative.IsWindow(host.Handle));
                    if (exited) ReadProcess(follower);
                }
                finally
                {
                    KillOwned(follower);
                }
            }

            using (Process follower = StartFollower(host.Handle))
            {
                try
                {
                    IntPtr overlay = FindFollower(follower.Id);
                    bool visible = Wait(() => OverlayNative.IsWindowVisible(overlay), 800);
                    bool killed = KillOwned(follower);
                    Emit("force-stop", visible && killed && follower.HasExited && !OverlayNative.IsWindow(overlay)
                        && OverlayNative.IsWindow(host.Handle));
                    Emit("repeat-stop", KillOwned(follower) && !OverlayNative.IsWindow(overlay));
                }
                finally
                {
                    KillOwned(follower);
                }
            }
        }
        return 0;
    }

    private static int Petals(Func<Point, bool> hit, IntPtr host, Rectangle box, Point ball)
    {
        int count = 0;
        for (int i = 0; i < 6; i++)
        {
            double angle = (i * 60 - 90) * Math.PI / 180.0;
            int x = box.Left + ball.X + (int)Math.Round(Dip(host, 30) * Math.Cos(angle));
            int y = box.Top + ball.Y + (int)Math.Round(Dip(host, 30) * Math.Sin(angle));
            if (hit(new Point(x, y))) count++;
        }
        return count;
    }

    private static bool ActivateOwnedCaption(Form host)
    {
        IntPtr hwnd = host.Handle;
        if (OverlayNative.Pid(hwnd) != Process.GetCurrentProcess().Id) return false;
        const uint keepBoundsAndFocus = 0x13;
        if (!OverlayNative.SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, keepBoundsAndFocus)) return false;
        try
        {
            Rectangle frame = OverlayNative.Frame(hwnd);
            for (int y = frame.Top + Dip(hwnd, 8); y < frame.Top + Dip(hwnd, 28); y += 3)
            {
                for (int x = frame.Left + frame.Width / 4; x < frame.Left + frame.Width * 3 / 4; x += 12)
                {
                    var point = new Point(x, y);
                    if (OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(point), 2) != hwnd) continue;
                    var coordinate = new IntPtr((y << 16) | (x & 0xffff));
                    if (OverlayNative.SendMessage(hwnd, 0x84, IntPtr.Zero, coordinate).ToInt64() != 2) continue; // HTCAPTION

                    Point previous;
                    if (!OverlayNative.GetCursorPos(out previous) || !OverlayNative.SetCursorPos(x, y)) return false;
                    try
                    {
                        if (OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(point), 2) != hwnd) return false;
                        OverlayNative.mouse_event(2, 0, 0, 0, IntPtr.Zero);
                        OverlayNative.mouse_event(4, 0, 0, 0, IntPtr.Zero);
                        return Wait(() => OverlayNative.GetForegroundWindow() == hwnd, 600);
                    }
                    finally
                    {
                        OverlayNative.SetCursorPos(previous.X, previous.Y);
                    }
                }
            }
            return false;
        }
        finally
        {
            OverlayNative.SetWindowPos(hwnd, new IntPtr(-2), 0, 0, 0, 0, keepBoundsAndFocus);
        }
    }

    private static void CrossScreen(Form host, IntPtr overlay, string evidenceDirectory)
    {
        var original = Screen.FromHandle(host.Handle);
        foreach (Screen screen in Screen.AllScreens)
        {
            if (screen.DeviceName == original.DeviceName) continue;
            int before = (int)OverlayNative.MonitorDpi(host.Handle);
            host.Location = new Point(screen.WorkingArea.Left + 20, screen.WorkingArea.Top + 20);
            bool moved = Wait(() => Screen.FromHandle(host.Handle).DeviceName == screen.DeviceName
                && Screen.FromHandle(overlay).DeviceName == screen.DeviceName && AnchorOkay(host.Handle, overlay), 2000);
            Emit("cross-monitor", moved);
            Console.WriteLine("crossMonitorDpi={0}->{1}", before, OverlayNative.MonitorDpi(host.Handle));
            Emit("owned-cross-monitor-screenshot", moved && SaveOwnedImage(host.Handle, overlay,
                Path.Combine(evidenceDirectory, "fixture-after-cross-monitor.png")));
            return;
        }
        Console.WriteLine("fixture=cross-monitor|status=one-monitor");
    }

    private static Process StartFollower(IntPtr target)
    {
        return Process.Start(new ProcessStartInfo(Application.ExecutablePath,
            "fixture-target " + target.ToInt64().ToString(CultureInfo.InvariantCulture))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        });
    }

    private static void ReadProcess(Process follower)
    {
        Console.Write(follower.StandardOutput.ReadToEnd());
        string error = follower.StandardError.ReadToEnd();
        if (error.Length != 0) Console.Error.Write(error);
    }

    private static bool KillOwned(Process follower)
    {
        try
        {
            if (!follower.HasExited) follower.Kill();
            return follower.WaitForExit(1800);
        }
        catch (InvalidOperationException)
        {
            return follower.HasExited;
        }
    }

    private static IntPtr FindFollower(int pid)
    {
        IntPtr result = IntPtr.Zero;
        var title = new StringBuilder(80);
        Wait(() =>
        {
            result = OverlayNative.TopLevelWindows().Find(hwnd =>
            {
                if (OverlayNative.Pid(hwnd) != pid) return false;
                OverlayNative.GetWindowText(hwnd, title, title.Capacity);
                return title.ToString() == OverlaySurface.FixtureWindowTitle;
            });
            return result != IntPtr.Zero;
        }, 2500);
        return result;
    }

    private static int Dip(IntPtr window, int value)
    {
        return (int)Math.Round(value * OverlayNative.MonitorDpi(window) / 96.0, MidpointRounding.AwayFromZero);
    }

    private static Rectangle NativeRect(IntPtr window)
    {
        OverlayNative.Rect rect;
        return OverlayNative.GetWindowRect(window, out rect) ? rect.DrawingRect : Rectangle.Empty;
    }

    private static bool AnchorOkay(IntPtr target, IntPtr overlay)
    {
        var frame = Rectangle.Intersect(OverlayNative.Frame(target), Screen.FromHandle(target).WorkingArea);
        var actual = NativeRect(overlay);
        return OverlayNative.IsWindowVisible(overlay) && !actual.IsEmpty
            && Math.Abs(actual.Right - (frame.Right - Dip(target, 14))) <= Dip(target, 4)
            && Math.Abs(actual.Top - (frame.Top + Dip(target, 82))) <= Dip(target, 4);
    }

    private static void Mouse(IntPtr hwnd, uint message, Point point)
    {
        var position = new IntPtr((point.Y << 16) | (point.X & 0xffff));
        OverlayNative.PostMessage(hwnd, message, message == 0x202 ? IntPtr.Zero : new IntPtr(1), position);
        Pause(90);
    }

    private static bool Wait(Func<bool> condition, int timeout)
    {
        Stopwatch elapsed = Stopwatch.StartNew();
        do
        {
            Application.DoEvents();
            if (condition()) return true;
            Thread.Sleep(20);
        } while (elapsed.ElapsedMilliseconds < timeout);
        return false;
    }

    private static void Pause(int milliseconds)
    {
        Wait(() => false, milliseconds);
    }

    private static bool SaveOwnedImage(IntPtr host, IntPtr overlay, string output)
    {
        Rectangle hostBox = NativeRect(host);
        Rectangle overlayBox = NativeRect(overlay);
        IntPtr shape = OverlayNative.CreateRectRgn(0, 0, 0, 0);
        try
        {
            if (OverlayNative.GetWindowRgn(overlay, shape) <= 1) return false;
            using (var fixture = new Bitmap(hostBox.Width, hostBox.Height))
            using (var controls = new Bitmap(overlayBox.Width, overlayBox.Height))
            using (var clip = Region.FromHrgn(shape))
            {
                if (!PrintOwnedWindow(host, fixture) || !PrintOwnedWindow(overlay, controls)) return false;
                int offsetX = overlayBox.Left - hostBox.Left;
                int offsetY = overlayBox.Top - hostBox.Top;
                clip.Translate(offsetX, offsetY);
                using (Graphics graphics = Graphics.FromImage(fixture))
                {
                    graphics.Clip = clip;
                    graphics.DrawImageUnscaled(controls, offsetX, offsetY);
                }
                fixture.Save(output, ImageFormat.Png);
            }
            return true;
        }
        finally
        {
            OverlayNative.DeleteObject(shape);
        }
    }

    private static bool PrintOwnedWindow(IntPtr hwnd, Bitmap bitmap)
    {
        using (Graphics graphics = Graphics.FromImage(bitmap))
        {
            IntPtr dc = graphics.GetHdc();
            try { return OverlayNative.PrintWindow(hwnd, dc, 2); }
            finally { graphics.ReleaseHdc(dc); }
        }
    }
}
