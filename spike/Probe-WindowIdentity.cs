using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;

internal static class ProbeWindowIdentity
{
    private const string PackageFamily = "OpenAI.Codex_2p2nqsd0c76g0";
    private const string LinkPrefix = "codex://threads/";
    private static readonly string[] Markers = { "CCV-SPIKE-ALPHA", "CCV-SPIKE-BETA" };
    private static readonly Regex TechnicalId = new Regex(@"^thread\.id[=:]\s*(.+)$", RegexOptions.CultureInvariant);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    private delegate bool EnumWindow(IntPtr window, IntPtr state);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, EnumWindow callback, IntPtr state);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetPackageFamilyName(IntPtr process, ref uint size, StringBuilder value);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder value, ref uint size);

    internal static bool IsCodex(IntPtr window)
    {
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) == 0) return false;
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return false;
        try
        {
            uint size = 256;
            var family = new StringBuilder((int)size);
            if (GetPackageFamilyName(process, ref size, family) != 0 || family.ToString() != PackageFamily)
                return false;
            size = 1024;
            var image = new StringBuilder((int)size);
            return QueryFullProcessImageName(process, 0, image, ref size) &&
                image.ToString().EndsWith("\\ChatGPT.exe", StringComparison.OrdinalIgnoreCase);
        }
        finally { CloseHandle(process); }
    }

    private static void ListWindows()
    {
        IntPtr foreground = GetForegroundWindow();
        EnumWindows(delegate(IntPtr window, IntPtr unused)
        {
            if (!IsWindowVisible(window) || !IsCodex(window)) return true;
            Rect frame;
            if (DwmGetWindowAttribute(window, 9, out frame, Marshal.SizeOf(typeof(Rect))) != 0) return true;
            Console.WriteLine("0x{0:X}\t{1}\t{2}\t{3}\t{4}\t{5}\t{6}\t{7}", window.ToInt64(), frame.Left, frame.Top,
                frame.Right, frame.Bottom, GetDpiForWindow(window), IsIconic(window) ? "minimized" : "visible",
                window == foreground ? "foreground" : "background");
            return true;
        }, IntPtr.Zero);
    }

    private static string ParseReference(string value)
    {
        if (String.IsNullOrWhiteSpace(value)) return null;
        value = value.Trim();
        if (value.StartsWith(LinkPrefix, StringComparison.OrdinalIgnoreCase)) value = value.Substring(LinkPrefix.Length);
        Guid id;
        return Guid.TryParseExact(value, "D", out id) && id != Guid.Empty ? id.ToString("D") : null;
    }

    private static string ReadString(AutomationElement element, AutomationProperty property)
    {
        return element.GetCurrentPropertyValue(property, true) as string;
    }

    private static AutomationElement FindNamedMarker(AutomationElement root, string marker)
    {
        var condition = new AndCondition(
            new OrCondition(
                new PropertyCondition(AutomationElement.NameProperty, marker),
                new PropertyCondition(AutomationElement.NameProperty, "仅回复 " + marker + "，不使用工具、不读写文件")),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        return root.FindFirst(TreeScope.Descendants, condition);
    }

    private static AutomationElement FindMarker(AutomationElement root, string marker, AutomationElementCollection documents,
        out string via)
    {
        AutomationElement byName = FindNamedMarker(root, marker);
        via = "Name";
        if (byName != null) return byName;
        via = "TextPattern.FindText";
        foreach (AutomationElement document in documents)
        {
            object pattern;
            if (document.Current.IsOffscreen || !document.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) continue;
            var text = (TextPattern)pattern;
            if (text.DocumentRange.FindText(marker, false, false) != null) return document;
        }
        via = "";
        return null;
    }

    private static void CheckMetadata(AutomationElement element, AutomationProperty property,
        IDictionary<string, string> candidates)
    {
        string value = ReadString(element, property);
        if (String.IsNullOrEmpty(value)) return;
        var explicitId = TechnicalId.Match(value);
        if (!value.StartsWith(LinkPrefix, StringComparison.OrdinalIgnoreCase) && !explicitId.Success) return;
        string id = ParseReference(explicitId.Success ? explicitId.Groups[1].Value : value);
        if (id != null) candidates[id] = property.ProgrammaticName;
    }

    internal static string[] Inspect(IntPtr window, string[] references)
    {
        if (!IsCodex(window) || !IsWindowVisible(window) || IsIconic(window))
            return new[] { "none", "unknown", "0", "window-unavailable", "", "", "0" };

        var handles = new List<IntPtr> { window };
        EnumChildWindows(window, delegate(IntPtr child, IntPtr unused)
        {
            var name = new StringBuilder(128);
            GetClassName(child, name, name.Capacity);
            if (name.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(child)) handles.Add(child);
            return true;
        }, IntPtr.Zero);

        var documentCondition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
        AutomationElement root = null, alpha = null, beta = null;
        int documentCount = 0;
        foreach (IntPtr handle in handles)
        {
            root = AutomationElement.FromHandle(handle);
            var documents = root.FindAll(TreeScope.Descendants, documentCondition);
            documentCount += documents.Count;
            string alphaVia, betaVia;
            alpha = FindMarker(root, Markers[0], documents, out alphaVia);
            beta = FindMarker(root, Markers[1], documents, out betaVia);
            if (alpha != null || beta != null) break;
        }
        string countedDocuments = documentCount.ToString();
        if ((alpha == null) == (beta == null))
            return new[] { alpha == null ? "none" : "ambiguous", "unknown", "0", "marker-unconfirmed", "", "", countedDocuments };

        int active = alpha != null ? 0 : 1;
        var element = alpha ?? beta;
        var candidates = new Dictionary<string, string>();
        int depth = 0;
        var walker = TreeWalker.RawViewWalker;
        while (element != null && depth < 128)
        {
            depth++;
            // Inspect only the synthetic marker and its ancestor chain. No titles, names,
            // sibling thread elements, document text or raw property values are exported.
            if (element.Current.ControlType != ControlType.Text &&
                element.Current.ControlType != ControlType.Edit)
            {
                CheckMetadata(element, AutomationElement.HelpTextProperty, candidates);
                CheckMetadata(element, AutomationElement.ItemStatusProperty, candidates);
                CheckMetadata(element, AutomationElement.ItemTypeProperty, candidates);
                CheckMetadata(element, ValuePattern.ValueProperty, candidates);
                if (element.Current.ControlType == ControlType.Document)
                    CheckMetadata(element, AutomationElement.NameProperty, candidates);
            }
            if (Automation.Compare(element, root)) break;
            element = walker.GetParent(element);
        }

        string alias = active == 0 ? "A" : "B";
        string property;
        // A fresh marker check prevents attribution across a switch during the UIA read.
        var freshDocuments = root.FindAll(TreeScope.Descendants, documentCondition);
        string markerVia, otherVia;
        var stillActive = FindMarker(root, Markers[active], freshDocuments, out markerVia);
        if (stillActive == null || FindMarker(root, Markers[1 - active], freshDocuments, out otherVia) != null || !IsCodex(window))
            return new[] { "unstable", "unknown", depth.ToString(), "marker-changed", "", "", countedDocuments };
        if (candidates.Count == 1 && candidates.TryGetValue(references[active], out property))
            return new[] { alias, alias, depth.ToString(), "corroborated-candidate", property, markerVia, countedDocuments };
        string reason = candidates.Count == 0 ? "no-technical-property-in-scope" : "technical-property-not-unambiguous";
        return new[] { alias, "unknown", depth.ToString(), reason, "", markerVia, countedDocuments };
    }

    [MTAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "list") { ListWindows(); return 0; }
        if (args.Length != 3 || args[0] != "probe") return 2;

        var references = new[] { ParseReference(Console.ReadLine()), ParseReference(Console.ReadLine()) };
        if (references[0] == null || references[1] == null || references[0] == references[1]) return 2;
        var windows = new List<IntPtr>();
        for (int i = 1; i < args.Length; i++)
        {
            long handle;
            if (!args[i].StartsWith("0x", StringComparison.Ordinal) ||
                !Int64.TryParse(args[i].Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out handle)) return 2;
            windows.Add(new IntPtr(handle));
        }
        if (windows[0] == windows[1]) return 2;
        for (int i = 0; i < windows.Count; i++)
        {
            string[] result;
            try { result = Inspect(windows[i], references); }
            catch (ElementNotAvailableException) { result = new[] { "none", "unknown", "0", "element-lost", "", "", "0" }; }
            catch (COMException) { result = new[] { "none", "unknown", "0", "provider-error", "", "", "0" }; }
            Console.WriteLine("W{0}\t{1}", i + 1, String.Join("\t", result));
        }
        return 0;
    }
}
