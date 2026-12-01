using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows.Forms;

internal static class ProbeQuota
{
    private static readonly string[] SettingsMarkers = {
        "General", "General settings", "常规", "一般", "常规设置", "Appearance", "外观", "Keyboard shortcuts", "键盘快捷键", "快捷键",
        "Personalization", "个性化", "Notifications", "通知"
    };
    private static readonly string[] UsageNames = {
        "Usage", "Usage & billing", "用量", "使用量", "用量与账单", "用量和账单", "用量与计费", "使用情况", "额度"
    };
    private static readonly string[] UsageLabels = {
        "Usage overview", "Usage history", "Usage limits", "Usage statistics", "Usage limit", "Rate limits", "Rate limit",
        "Codex usage", "Codex limits", "Plan usage", "Token activity", "Credits", "Balance", "Overview", "General",
        "用量概览", "用量统计", "用量历史", "用量限制", "使用量限制", "使用限制", "速率限制", "速率限额",
        "令牌活动", "Token 活动", "剩余额度", "额度限制", "积分", "总览", "概览", "常规", "返回", "完成", "关闭"
    };
    private static readonly string[] RestoreNames = {
        "Back to chat", "Back to conversation", "Back to app", "Return to chat", "Close settings", "关闭设置",
        "返回聊天", "返回对话", "返回应用", "Back", "返回"
    };
    private static readonly Regex Period = new Regex(@"(?<!\d)5\s*小时|\b5(?:[\s\u2010-\u2015-]+)?hours?\b|\bweekly\b|每周|周额度|周用量|周限额", RegexOptions.IgnoreCase);
    private static readonly Regex Rate = new Regex(@"(?<!\d)(?<amount>(?:100|[0-9]{1,2})(?:\.[0-9]{1,2})?)\s*[%％](?!\d)");
    private static readonly Regex Reset = new Regex(@"(?:resets?(?:\s+(?:at|on|in))?|重置(?:时间|于)?[：:]?)\s*(?<time>(?:\d{1,4}|[:：/.,\- ]|[年月日点时分秒天小周]|AM|PM|上午|下午|today|tomorrow|Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?|Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|UTC|GMT|\+){1,45})", RegexOptions.IgnoreCase);

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    private delegate bool EnumWindow(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hwnd, EnumWindow callback, IntPtr state);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);

    private static AutomationElementCollection FindNames(AutomationElement root, IEnumerable<string> names)
    {
        var exact = names.Select(name => (Condition)new PropertyCondition(AutomationElement.NameProperty, name, PropertyConditionFlags.IgnoreCase));
        return root.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false), new OrCondition(exact.ToArray())));
    }

    private static List<AutomationElement> FindNav(AutomationElement root, string[] names)
    {
        return FindNames(root, names).Cast<AutomationElement>()
            .Where(e => e.Current.ControlType == ControlType.Button || e.Current.ControlType == ControlType.TabItem ||
              e.Current.ControlType == ControlType.ListItem || e.Current.ControlType == ControlType.Hyperlink)
            .ToList();
    }

    private static bool InvokeNav(IEnumerable<AutomationElement> entries)
    {
        var callable = new List<InvokePattern>();
        foreach (var e in entries)
        {
            object invoke;
            if (e.Current.IsEnabled && e.Current.ControlType != ControlType.Hyperlink &&
                e.TryGetCurrentPattern(InvokePattern.Pattern, out invoke)) callable.Add((InvokePattern)invoke);
        }
        if (callable.Count != 1) return false;
        callable[0].Invoke();
        return true;
    }

    private static AutomationElement FindSettingsRoot(IntPtr window)
    {
        var candidates = new List<IntPtr> { window };
        EnumChildWindows(window, delegate(IntPtr child, IntPtr state)
        {
            var className = new StringBuilder(128);
            GetClassName(child, className, className.Capacity);
            if (className.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(child)) candidates.Add(child);
            return candidates.Count < 6;
        }, IntPtr.Zero);
        foreach (var hwnd in candidates)
        {
            var root = AutomationElement.FromHandle(hwnd);
            if (FindNav(root, SettingsMarkers).Count >= 2) return root;
        }
        return null;
    }

    private static bool ActivateCaption(IntPtr window)
    {
        SetForegroundWindow(window);
        if (GetForegroundWindow() == window) return true;
        var frame = OverlayNative.Frame(window);
        if (frame.IsEmpty) return false;
        for (int y = frame.Top + 8; y < frame.Top + 40; y += 4)
        {
            for (int x = frame.Left + frame.Width / 4; x < frame.Left + frame.Width * 3 / 4; x += 20)
            {
                var point = new Point(x, y);
                if (OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(point), 2) != window) continue;
                var coordinate = new IntPtr((y << 16) | (x & 0xffff));
                if (OverlayNative.SendMessage(window, 0x84, IntPtr.Zero, coordinate).ToInt64() != 2) continue;
                Point previous;
                if (!OverlayNative.GetCursorPos(out previous) || !OverlayNative.SetCursorPos(x, y)) return false;
                try
                {
                    if (OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(point), 2) != window) return false;
                    OverlayNative.mouse_event(2, 0, 0, 0, IntPtr.Zero);
                    OverlayNative.mouse_event(4, 0, 0, 0, IntPtr.Zero);
                    for (int i = 0; i < 20 && GetForegroundWindow() != window; i++) System.Threading.Thread.Sleep(20);
                    return GetForegroundWindow() == window;
                }
                finally { OverlayNative.SetCursorPos(previous.X, previous.Y); }
            }
        }
        return false;
    }

    private static List<string> ReadPeriodRows(AutomationElement root)
    {
        var results = new List<string>();
        var texts = root.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        // Only call this after identifying a Settings navigation surface.
        foreach (AutomationElement element in texts)
        {
            var properties = element.Current;
            var value = properties.Name ?? "";
            if (value.Length > 160) continue;
            var period = Period.Match(value);
            var percent = Rate.Match(value);
            var reset = Reset.Match(value);
            var bounds = element.Current.BoundingRectangle;
            if (bounds.IsEmpty || !(period.Success || percent.Success || reset.Success)) continue;

            string kind = period.Success ? (period.Value.StartsWith("5", StringComparison.Ordinal) ? "5h" : "week") : "";
            decimal candidate;
            string amount = percent.Success &&
                Decimal.TryParse(percent.Groups["amount"].Value, NumberStyles.Number, CultureInfo.InvariantCulture, out candidate) &&
                candidate <= 100 ? candidate.ToString(CultureInfo.InvariantCulture) : "";
            string meaning = Regex.IsMatch(value, @"\b(used|consumed)\b|已用|已消耗", RegexOptions.IgnoreCase)
                ? "used" : Regex.IsMatch(value, @"\b(left|remaining)\b|剩余|剩餘|可用", RegexOptions.IgnoreCase)
                    ? "remaining" : "";
            if (!reset.Success && period.Success && percent.Success)
                reset = Reset.Match(properties.HelpText ?? "");
            string resetTime = reset.Success ? reset.Groups["time"].Value.Trim() : "";
            if (!Regex.IsMatch(resetTime, @"\d")) resetTime = "";
            var row = String.Format(CultureInfo.InvariantCulture, "{0}\t{1}\t{2}\t{3}\t{4:F0}\t{5:F0}\t{6:F0}\t{7:F0}",
                kind, amount, meaning, resetTime, bounds.Left, bounds.Top, bounds.Right, bounds.Bottom);
            if (!results.Contains(row)) results.Add(row);
        }
        return results;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        OverlayNative.SetProcessDpiAwarenessContext(new IntPtr(-4));
        long raw;
        if (args.Length != 2 || !args[1].StartsWith("0x", StringComparison.Ordinal) ||
            !Int64.TryParse(args[1].Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out raw)) return 2;
        var window = new IntPtr(raw);
        if (!ProbeWindowIdentity.IsCodex(window) || !IsWindowVisible(window) || IsIconic(window))
        {
            Console.WriteLine("unavailable");
            return 0;
        }

        var root = FindSettingsRoot(window);
        bool settingsScope = root != null;
        bool foreground = GetForegroundWindow() == window;
        if (args[0] == "OpenSettings")
        {
            if (!foreground && !ActivateCaption(window)) { Console.WriteLine("foreground-required"); return 0; }
            if (GetForegroundWindow() != window) { Console.WriteLine("foreground-required"); return 0; }
            if (!settingsScope) SendKeys.SendWait("^,");
            Console.WriteLine(settingsScope ? "already-settings" : "settings-shortcut");
            return 0;
        }
        if (!settingsScope)
        {
            Console.WriteLine("settings-scope-unconfirmed");
            return 0;
        }
        var usage = FindNav(root, UsageNames);
        var restore = FindNav(root, RestoreNames);
        switch (args[0])
        {
            case "OpenUsage":
                if (usage.Count != 1 || (!foreground && !ActivateCaption(window)))
                {
                    Console.WriteLine("usage-entry-unconfirmed");
                    return 0;
                }
                object expandable;
                if (usage[0].TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out expandable))
                {
                    var pane = (ExpandCollapsePattern)expandable;
                    var before = pane.Current.ExpandCollapseState;
                    if (before == ExpandCollapseState.Collapsed) pane.Expand();
                    Console.WriteLine("usage-disclosure\t{0}\t{1}", before, pane.Current.ExpandCollapseState);
                    return 0;
                }
                Console.WriteLine(InvokeNav(usage) ? "usage-opened" : "usage-entry-unconfirmed");
                return 0;
            case "Restore":
                Console.WriteLine((foreground || ActivateCaption(window)) && InvokeNav(restore) ? "restored" : "restore-entry-unconfirmed");
                return 0;
            case "Escape":
            case "Back":
                if (!foreground && !ActivateCaption(window)) { Console.WriteLine("foreground-required"); return 0; }
                if (GetForegroundWindow() != window) { Console.WriteLine("foreground-required"); return 0; }
                SendKeys.SendWait(args[0] == "Escape" ? "{ESC}" : "^{[}");
                Console.WriteLine(args[0] == "Escape" ? "settings-escape" : "settings-back");
                return 0;
            case "Capture":
                if (!foreground) { Console.WriteLine("foreground-required"); return 0; }
                var rows = ReadPeriodRows(root).Select(s => s.Split('\t'))
                    .Where(row => row[0] != "" && row[1] != "").ToArray();
                if (rows.Length != 1) { Console.WriteLine("row-unconfirmed"); return 0; }
                int[] edges = rows[0].Skip(4).Select(s => Int32.Parse(s, CultureInfo.InvariantCulture)).ToArray();
                var area = Rectangle.FromLTRB(edges[0], edges[1], edges[2], edges[3]);
                var corners = new[] { area.Location, new Point(area.Right - 1, area.Bottom - 1) };
                if (area.Width > 600 || area.Height > 200 || !OverlayNative.Frame(window).Contains(area) ||
                    corners.Any(p => OverlayNative.GetAncestor(OverlayNative.WindowFromPoint(p), 2) != window))
                {
                    Console.WriteLine("row-obscured");
                    return 0;
                }
                using (var picture = new Bitmap(area.Width, area.Height))
                using (var graphics = Graphics.FromImage(picture))
                using (var stream = new MemoryStream())
                {
                    graphics.CopyFromScreen(area.Location, Point.Empty, area.Size);
                    picture.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                    Console.WriteLine(Convert.ToBase64String(stream.ToArray()));
                }
                return 0;
            case "Inspect":
                Console.WriteLine("settings-scope\t{0}\t{1}\t{2}", foreground, usage.Count, restore.Count);
                foreach (var entry in usage)
                {
                    Console.WriteLine("usage-nav\t{0}\t{1}\t{2}\t{3}", entry.Current.Name,
                        entry.Current.ControlType.ProgrammaticName, entry.Current.BoundingRectangle.ToString(CultureInfo.InvariantCulture),
                        String.Join(",", entry.GetSupportedPatterns().Select(p => p.ProgrammaticName)));
                    object pattern;
                    if (entry.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
                        Console.WriteLine("usage-nav-state\t{0}", ((ExpandCollapsePattern)pattern).Current.ExpandCollapseState);
                }
                foreach (AutomationElement label in FindNames(root, UsageLabels))
                    Console.WriteLine("known-label\t{0}\t{1}\t{2}", label.Current.Name, label.Current.ControlType.ProgrammaticName,
                        label.Current.BoundingRectangle.ToString(CultureInfo.InvariantCulture));
                foreach (var row in ReadPeriodRows(root)) Console.WriteLine(row);
                return 0;
            default:
                return 2;
        }
    }
}

