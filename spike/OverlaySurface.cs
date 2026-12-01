using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.Windows.Forms;

internal sealed class OverlaySurface : Form
{
    internal const string FixtureWindowTitle = "Viewer Spike follower";
    private readonly IntPtr target;
    private readonly uint targetPid;
    private readonly OverlayNative.WinEventCallback eventHandler;
    private readonly List<IntPtr> hooks = new List<IntPtr>();
    private readonly Timer timer = new Timer { Interval = 75 };
    private readonly Stopwatch elapsed = Stopwatch.StartNew();
    private readonly int maxSeconds;
    private readonly List<Rectangle> petals = new List<Rectangle>();
    private Rectangle bar, ball;
    private Point ballCenter;
    private Point dragStart, initialBall;
    private bool pressingBall, dragging, expanded, dirty = true, movedBall;
    private int dpi, ticks;
    private Rectangle previousBounds;
    private string previousState;
    private double peakAnchorError;
    private int visibleSamples, locationEvents, targetEvents, foregroundEvents, dragCount;
    private bool hooksReleased;

    internal OverlaySurface(IntPtr target, int maxSeconds)
    {
        this.target = target;
        this.maxSeconds = maxSeconds;
        targetPid = OverlayNative.Pid(target);
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        Text = FixtureWindowTitle;
        TopMost = true;
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        Enabled = true;
        eventHandler = OnWinEvent;
        timer.Tick += delegate { Tick(); };
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams parameters = base.CreateParams;
            // Tool window + no activation. The region limits both visible pixels and hit testing.
            parameters.ExStyle |= 0x80 | 0x08000000;
            return parameters;
        }
    }

    internal void StartTracking()
    {
        CreateHandle();
        try
        {
            AddHook(OverlayNative.ForegroundEvent, OverlayNative.ForegroundEvent, 0);
            AddHook(OverlayNative.MinimizeStart, OverlayNative.MinimizeEnd, targetPid);
            AddHook(OverlayNative.DestroyEvent, OverlayNative.DestroyEvent, targetPid);
            AddHook(OverlayNative.LocationEvent, OverlayNative.LocationEvent, targetPid);
            timer.Start();
        }
        catch
        {
            StopTracking();
            throw;
        }
    }

    private void AddHook(uint first, uint last, uint pid)
    {
        IntPtr hook = OverlayNative.SetWinEventHook(first, last, IntPtr.Zero, eventHandler, pid, 0, 0);
        if (hook == IntPtr.Zero) throw new InvalidOperationException("WinEvent hook setup failed.");
        hooks.Add(hook);
    }

    private void OnWinEvent(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint time)
    {
        if (kind == OverlayNative.ForegroundEvent)
        {
            foregroundEvents++;
            dirty = true;
        }
        else if (hwnd == target && objectId == 0 && childId == 0)
        {
            targetEvents++;
            if (kind == OverlayNative.LocationEvent) locationEvents++;
            dirty = true;
        }
    }

    private void Tick()
    {
        if (!OverlayNative.IsWindow(target) || OverlayNative.Pid(target) != targetPid
            || (maxSeconds > 0 && elapsed.Elapsed.TotalSeconds >= maxSeconds))
        {
            Close();
            return;
        }
        if (!dirty && ++ticks % 5 != 0) return;
        dirty = false;

        if (OverlayNative.IsIconic(target)) { HideFor("minimized"); return; }
        if (!OverlayNative.VisibleWindow(target)) { HideFor("hidden"); return; }
        if (OverlayNative.GetForegroundWindow() != target) { HideFor("unfocused"); return; }

        int nextDpi = (int)OverlayNative.MonitorDpi(target);
        if (nextDpi == 0) { HideFor("dpi-unavailable"); return; }
        Rectangle frame = OverlayNative.Frame(target);
        var usable = Rectangle.Intersect(frame, Screen.FromHandle(target).WorkingArea);
        int right = usable.Right - Dip(14, nextDpi);
        int top = usable.Top + Dip(82, nextDpi);
        if (frame.IsEmpty || right - usable.Left < Dip(110, nextDpi) || usable.Bottom - top < Dip(105, nextDpi))
        { HideFor("insufficient-space"); return; }

        var bounds = Rectangle.FromLTRB(usable.Left, top, right, usable.Bottom);
        if (bounds != previousBounds || nextDpi != dpi)
        {
            if (dpi != 0 && dpi != nextDpi)
            {
                ballCenter.X = (int)Math.Round(ballCenter.X * (double)nextDpi / dpi);
                ballCenter.Y = (int)Math.Round(ballCenter.Y * (double)nextDpi / dpi);
            }
            dpi = nextDpi;
            previousBounds = bounds;
            Bounds = bounds;
            BuildHitRegion();
            Console.WriteLine("position=updated|ms={0}|dpi={1}|widthPx={2}|heightPx={3}",
                elapsed.ElapsedMilliseconds, dpi, Width, Height);
        }
        if (HasCoveringWindow()) { HideFor("occluded"); return; }

        if (!Visible) Show();
        OverlayNative.Rect actual;
        if (OverlayNative.GetWindowRect(Handle, out actual))
        {
            double error = Math.Max(Math.Abs(actual.Left + bar.Right - right),
                Math.Abs(actual.Top + bar.Top - top)) * 96.0 / dpi;
            visibleSamples++;
            peakAnchorError = Math.Max(peakAnchorError, error);
        }
        RecordState("visible");
    }

    private bool HasCoveringWindow()
    {
        // A foreground host may still be partially covered by an always-on-top tool.
        for (var window = OverlayNative.GetWindow(target, 3); window != IntPtr.Zero;
             window = OverlayNative.GetWindow(window, 3))
        {
            if (window == Handle || !OverlayNative.VisibleWindow(window)) continue;
            long style = OverlayNative.GetWindowLongPtr(window, -20).ToInt64();
            if ((style & 0x20) != 0) continue; // Click-through overlay or compositor surface.
            Rectangle cover = OverlayNative.Frame(window);
            if (cover.IsEmpty || cover.Width <= 0 || cover.Height <= 0) continue;
            cover.Offset(-Left, -Top);
            if (cover.IntersectsWith(bar) || cover.IntersectsWith(ball)) return true;
            foreach (Rectangle petal in petals)
                if (cover.IntersectsWith(petal)) return true;
        }
        return false;
    }

    private void HideFor(string state)
    {
        if (Visible)
        {
            Capture = false;
            pressingBall = dragging = false;
            Hide();
        }
        RecordState(state);
    }

    private void RecordState(string state)
    {
        if (previousState == state) return;
        previousState = state;
        Console.WriteLine("state={0}|ms={1}|dpi={2}|widthPx={3}|heightPx={4}|visibleSamples={5}",
            state, elapsed.ElapsedMilliseconds, dpi, Width, Height, visibleSamples);
    }

    private static int Dip(int value, int forDpi)
    {
        return (int)Math.Round(value * (double)forDpi / 96, MidpointRounding.AwayFromZero);
    }

    private int Dip(int value) { return Dip(value, dpi); }

    private void BuildHitRegion()
    {
        int barWidth = ClientSize.Width < Dip(375) ? Dip(86) : Dip(148);
        bar = new Rectangle(ClientSize.Width - barWidth, 0, barWidth, Dip(29));
        int radius = Dip(16);
        int margin = Dip(51);
        int horizontalMargin = Math.Min(margin, ClientSize.Width / 2);
        int verticalMargin = Math.Min(margin, Math.Max(radius, (ClientSize.Height - bar.Bottom) / 2));
        if (!movedBall)
            ballCenter = new Point(ClientSize.Width - horizontalMargin, ClientSize.Height - verticalMargin);
        ballCenter = new Point(
            Math.Max(horizontalMargin, Math.Min(ClientSize.Width - horizontalMargin, ballCenter.X)),
            Math.Max(bar.Bottom + verticalMargin, Math.Min(ClientSize.Height - verticalMargin, ballCenter.Y)));
        ball = Circle(ballCenter, radius);
        petals.Clear();

        using (var path = new GraphicsPath())
        {
            path.AddRectangle(bar);
            path.AddEllipse(ball);
            if (expanded)
            {
                for (int i = 0; i < 6; i++)
                {
                    double angle = (i * 60 - 90) * Math.PI / 180.0;
                    int x = ballCenter.X + (int)Math.Round(Dip(30) * Math.Cos(angle));
                    int y = ballCenter.Y + (int)Math.Round(Dip(30) * Math.Sin(angle));
                    Rectangle petal = Circle(new Point(x, y), Dip(11));
                    petals.Add(petal);
                    path.AddEllipse(petal);
                }
            }
            path.FillMode = FillMode.Winding;
            Region = new Region(path);
        }
        Invalidate();
    }

    private static Rectangle Circle(Point center, int radius)
    {
        return new Rectangle(center.X - radius, center.Y - radius, radius * 2, radius * 2);
    }

    private Rectangle CloseButton()
    {
        int width = Dip(40);
        return new Rectangle(bar.Right - width, bar.Top, width, bar.Height);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (dpi == 0) return;
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        using (var background = new SolidBrush(Color.FromArgb(18, 36, 49)))
        using (var accent = new SolidBrush(Color.FromArgb(0, 115, 109)))
        using (var ink = new SolidBrush(Color.White))
        using (var font = new Font("Microsoft YaHei UI", Dip(12), GraphicsUnit.Pixel))
        using (var centered = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
        {
            e.Graphics.FillRectangle(background, bar);
            Rectangle close = CloseButton();
            Rectangle title = Rectangle.FromLTRB(bar.Left, bar.Top, close.Left, bar.Bottom);
            e.Graphics.DrawString(bar.Width < Dip(100) ? "未知" : "会话未知", font, ink, title, centered);
            e.Graphics.FillRectangle(accent, close);
            e.Graphics.DrawString("×", font, ink, close, centered);
            e.Graphics.FillEllipse(accent, ball);
            e.Graphics.DrawString(expanded ? "×" : "?", font, ink, ball, centered);
            for (int i = 0; i < petals.Count; i++)
            {
                e.Graphics.FillEllipse(background, petals[i]);
                e.Graphics.DrawString((i + 1).ToString(CultureInfo.InvariantCulture), font, ink, petals[i], centered);
            }
        }
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button == MouseButtons.Left && ball.Contains(e.Location))
        {
            pressingBall = true;
            dragging = false;
            dragStart = e.Location;
            initialBall = ballCenter;
            Capture = true;
        }
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (!pressingBall) return;
        var offset = new Size(e.X - dragStart.X, e.Y - dragStart.Y);
        if (!dragging && Math.Abs(offset.Width) + Math.Abs(offset.Height) < Dip(4)) return;
        dragging = movedBall = true;
        ballCenter = initialBall + offset;
        BuildHitRegion();
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        if (pressingBall)
        {
            pressingBall = false;
            Capture = false;
            if (!dragging) expanded = !expanded;
            else dragCount++;
            dragging = false;
            BuildHitRegion();
        }
        else if (CloseButton().Contains(e.Location))
        {
            Close();
        }
        else if (petals.Exists(petal => petal.Contains(e.Location)))
        {
            expanded = false;
            BuildHitRegion();
        }
    }

    private void StopTracking()
    {
        timer.Stop();
        hooksReleased = true;
        foreach (IntPtr hook in hooks)
            hooksReleased &= OverlayNative.UnhookWinEvent(hook);
        hooks.Clear();
        GC.KeepAlive(eventHandler);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        StopTracking();
        Console.WriteLine("summary=closed|hooksReleased={0}|visibleSamples={1}|peakAnchorErrorDip={2}|locationEvents={3}|targetEvents={4}|foregroundEvents={5}|dragCount={6}",
            hooksReleased, visibleSamples, peakAnchorError.ToString("0.###", CultureInfo.InvariantCulture),
            locationEvents, targetEvents, foregroundEvents, dragCount);
        base.OnFormClosed(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && hooks.Count > 0) StopTracking();
        if (disposing) timer.Dispose();
        base.Dispose(disposing);
    }
}
