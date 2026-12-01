using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;

internal static class ProbeTwentySwitches
{
    private const string SyntheticTitle = "CCV Spike";
    private static readonly string[] NoReferences = { "A", "B" };

    [StructLayout(LayoutKind.Sequential)]
    private struct Frame { public int Left, Top, Right, Bottom; }
    private delegate bool EnumWindow(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, EnumWindow callback, IntPtr state);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Frame value, int size);

    private sealed class Row
    {
        public AutomationElement Element;
        public Rect Bounds;
        public Action Open;
        public string Pattern;
    }

    private sealed class ProbeStoppedException : Exception
    {
        public ProbeStoppedException(string reason) : base(reason) { }
    }

    private static Frame GetFrame(IntPtr window)
    {
        Frame frame;
        if (!ProbeWindowIdentity.IsCodex(window) || !IsWindowVisible(window) || IsIconic(window) ||
            DwmGetWindowAttribute(window, 9, out frame, Marshal.SizeOf(typeof(Frame))) != 0)
            throw new ProbeStoppedException("synthetic-window-unavailable");
        return frame;
    }

    private static IEnumerable<IntPtr> Roots(IntPtr window)
    {
        var handles = new List<IntPtr> { window };
        EnumChildWindows(window, delegate(IntPtr child, IntPtr unused)
        {
            var name = new StringBuilder(128);
            GetClassName(child, name, name.Capacity);
            if (name.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(child)) handles.Add(child);
            return true;
        }, IntPtr.Zero);
        return handles;
    }

    private static bool InSidebar(Rect bounds, Rect document)
    {
        return !bounds.IsEmpty && bounds.Width > 0 && bounds.Height > 0 &&
            bounds.Left >= document.Left && bounds.Right <= document.Left + 0.46 * document.Width &&
            bounds.Top >= document.Top + document.Height / 16 && bounds.Bottom <= document.Top + 2 * document.Height / 3;
    }

    private static Row AsRow(AutomationElement match, Rect document)
    {
        var target = match.Current;
        if ((target.ControlType != ControlType.Button && target.ControlType != ControlType.Group) || !target.IsEnabled || target.IsOffscreen ||
            target.BoundingRectangle.Width < 80 || target.BoundingRectangle.Height > 80) return null;
        var element = TreeWalker.RawViewWalker.GetParent(match);
        for (int depth = 0; depth < 4 && element != null; depth++)
        {
            var current = element.Current;
            Rect bounds = current.BoundingRectangle;
            if (!InSidebar(bounds, document) || !current.IsEnabled || current.IsOffscreen) return null;
            // The exact-title action must belong to an exact-title list row.
            if (current.ControlType == ControlType.ListItem && current.Name == SyntheticTitle &&
                bounds.Width >= 80 && bounds.Height <= 80 && bounds.Contains(target.BoundingRectangle))
            {
                object pattern;
                if (match.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
                    return new Row { Element = match, Bounds = target.BoundingRectangle, Open = ((InvokePattern)pattern).Invoke, Pattern = "Invoke" };
            }
            element = TreeWalker.RawViewWalker.GetParent(element);
        }
        return null;
    }

    private static List<Row> Rows(IntPtr window, bool describe)
    {
        GetFrame(window);
        var condition = new PropertyCondition(AutomationElement.NameProperty, SyntheticTitle);
        var documentCondition = new AndCondition(condition,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        var result = new List<Row>();
        foreach (IntPtr handle in Roots(window))
        {
            var root = AutomationElement.FromHandle(handle);
            var documents = root.FindAll(TreeScope.Descendants, documentCondition);
            if (documents.Count == 0) continue;
            if (documents.Count != 1) throw new ProbeStoppedException("synthetic-document-not-unique");
            var document = documents[0];
            Rect documentBounds = document.Current.BoundingRectangle;
            int visibleRows = 0;
            foreach (AutomationElement match in document.FindAll(TreeScope.Descendants, condition))
            {
                Rect bounds = match.Current.BoundingRectangle;
                bool inside = InSidebar(bounds, documentBounds) && !match.Current.IsOffscreen;
                if (inside && match.Current.ControlType == ControlType.ListItem) visibleRows++;
                Row row = inside ? AsRow(match, documentBounds) : null;
                if (describe)
                    Console.WriteLine("match\t{0}\t{1:F0}\t{2:F0}\t{3:F0}\t{4:F0}\t{5}\t{6}",
                        match.Current.ControlType.ProgrammaticName,
                        bounds.Left - documentBounds.Left, bounds.Top - documentBounds.Top, bounds.Width, bounds.Height,
                        inside ? "sidebar" : "outside-or-offscreen", row == null ? "none" : row.Pattern);
                if (row != null && !result.Exists(item => Automation.Compare(item.Element, row.Element))) result.Add(row);
            }
            if (visibleRows != 2) throw new ProbeStoppedException("visible-synthetic-rows-not-unique");
            break;
        }
        result.Sort((a, b) => a.Bounds.Top.CompareTo(b.Bounds.Top));
        if (result.Count != 2 || result[0].Bounds.Bottom > result[1].Bounds.Top)
            throw new ProbeStoppedException("actionable-synthetic-rows-not-unique");
        if (describe) Console.WriteLine("unique-actionable-rows\t2\t{0}\t{1}", result[0].Pattern, result[1].Pattern);
        return result;
    }

    internal static bool AreSeparateWindows(IntPtr left, IntPtr right)
    {
        return GetFrame(left).Right <= GetFrame(right).Left;
    }

    internal static void CheckSyntheticRows(IntPtr window)
    {
        Rows(window, false);
    }

    internal static void OpenSyntheticRow(IntPtr window, string alias)
    {
        if (alias != "A" && alias != "B") throw new ArgumentException("Unknown synthetic alias.", "alias");
        Rows(window, false)[alias == "B" ? 0 : 1].Open();
    }

    private static bool IsExpected(IntPtr window, string expected)
    {
        try
        {
            var snapshot = ProbeWindowIdentity.Inspect(window, NoReferences);
            return snapshot[0] == expected && snapshot[1] == "unknown" && snapshot[3] == "no-technical-property-in-scope";
        }
        catch (ElementNotAvailableException) { return false; }
        catch (COMException) { return false; }
    }

    private static bool Restore(IntPtr left, IntPtr right)
    {
        if (!AwaitExpected(right, "B")) return false;
        if (IsExpected(left, "A")) return true;
        if (!AwaitExpected(left, "B")) return false;
        Rows(left, false)[1].Open();
        return AwaitExpected(left, "A") && IsExpected(right, "B");
    }

    private static bool AwaitExpected(IntPtr window, string expected)
    {
        var elapsed = Stopwatch.StartNew();
        do
        {
            if (IsExpected(window, expected)) return true;
            Thread.Sleep(100);
        } while (elapsed.ElapsedMilliseconds < 3000);
        return false;
    }

    [MTAThread]
    private static int Main(string[] args)
    {
        long leftNumber, rightNumber;
        if (args.Length != 3 || (args[0] != "discover" && args[0] != "switch" && args[0] != "restore") ||
            !long.TryParse(args[1], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out leftNumber) ||
            !long.TryParse(args[2], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out rightNumber) ||
            leftNumber == rightNumber) return 2;
        var left = new IntPtr(leftNumber);
        var right = new IntPtr(rightNumber);
        bool touched = false;
        try
        {
            if (args[0] == "restore")
            {
                if (GetFrame(left).Right > GetFrame(right).Left || !Restore(left, right))
                    throw new ProbeStoppedException("restoration-unconfirmed");
                Console.WriteLine("restored\tA\tB");
                return 0;
            }
            if (GetFrame(left).Right > GetFrame(right).Left || !IsExpected(left, "A") || !IsExpected(right, "B"))
                throw new ProbeStoppedException("two-synthetic-windows-not-confirmed");
            Rows(left, true);
            if (args[0] == "discover") return 0;
            for (int step = 1; step <= 20; step++)
            {
                bool toB = step % 2 == 1;
                if (!AwaitExpected(left, toB ? "A" : "B") || !AwaitExpected(right, "B"))
                    throw new ProbeStoppedException("synthetic-window-state-changed-before-action");
                touched = true;
                Rows(left, false)[toB ? 0 : 1].Open();
                string expected = toB ? "B" : "A";
                if (!AwaitExpected(left, expected) || !AwaitExpected(right, "B"))
                    throw new ProbeStoppedException("synthetic-window-state-not-corroborated");
                Console.WriteLine("step\t{0}\t{1}\tunknown\tB\tunknown", step, expected);
                Thread.Sleep(125);
            }
            Console.WriteLine("restored\tA\tB");
            return 0;
        }
        catch (ProbeStoppedException failure)
        {
            Console.WriteLine("stopped\t{0}", failure.Message);
        }
        catch (Exception failure)
        {
            Console.WriteLine("stopped\t{0}", failure.GetType().Name);
        }
        if (touched)
        {
            try { Console.WriteLine(Restore(left, right) ? "restored\tA\tB" : "restoration-unconfirmed"); }
            catch (Exception failure) { Console.WriteLine("restoration-unconfirmed\t{0}", failure.GetType().Name); }
        }
        return 1;
    }
}
