using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Automation;

// First-layer Spike only. The two admitted records and UIA matches stay in memory.
internal sealed class Spike2Identity
{
    internal sealed class Snapshot
    {
        internal readonly string Alias, ThreadId, Reason;
        internal readonly int CandidateCount;

        internal Snapshot(string alias, string threadId, string reason, int candidateCount)
        {
            Alias = alias;
            ThreadId = threadId;
            Reason = reason;
            CandidateCount = candidateCount;
        }
    }

    private sealed class Record
    {
        internal readonly string Alias, Id, AssistantText;
        internal readonly string[] UserViews;

        internal Record(string alias, string id, string userText, string assistantText)
        {
            Alias = alias;
            Id = id;
            UserViews = ProjectUserViews(userText);
            AssistantText = assistantText;
        }
    }

    private sealed class Match
    {
        internal Record Record;
        internal AutomationElement Document, AssistantText;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WindowFrame { public int Left, Top, Right, Bottom; }
    private delegate bool EnumChild(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hwnd, EnumChild callback, IntPtr state);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out WindowFrame frame, int size);

    private static readonly PropertyCondition Visible = new PropertyCondition(AutomationElement.IsOffscreenProperty, false);
    private static readonly Condition VisibleDocument = new AndCondition(Visible,
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
    private readonly Record[] admitted;
    private readonly Condition exactText;

    private Spike2Identity(Record[] records)
    {
        admitted = records;
        var textNames = new List<Condition>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (Record record in admitted)
        {
            var values = new List<string>(record.UserViews) { record.AssistantText };
            foreach (string text in values)
                if (seen.Add(text)) textNames.Add(new PropertyCondition(AutomationElement.NameProperty, text));
        }
        exactText = new AndCondition(Visible,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
            textNames.Count == 1 ? textNames[0] : new OrCondition(textNames.ToArray()));
    }

    private static string[] ProjectUserViews(string raw)
    {
        var views = new HashSet<string>(StringComparer.Ordinal) { raw, raw.TrimEnd() };
        string markdown = raw.Replace("\r\n", "\n").TrimEnd();
        string[] lines = markdown.Split('\n');
        // The admitted test prompts are either an inline code span or the same
        // span in an ordered list followed by an empty second item.
        string line = lines[0].TrimEnd();
        if (line.StartsWith("1. ", StringComparison.Ordinal)
            && (lines.Length == 1 || (lines.Length == 2 && lines[1] == "2.")))
            line = line.Substring(3);
        else if (lines.Length != 1)
            return new List<string>(views).ToArray();
        if (line.Length > 2 && line[0] == '`' && line[line.Length - 1] == '`')
            views.Add(line.Substring(1, line.Length - 2));
        return new List<string>(views).ToArray();
    }

    internal static Spike2Identity ReadIndex(TextReader input)
    {
        var records = new List<Record>();
        foreach (string alias in new[] { "A", "B" })
        {
            Guid id;
            if (!Guid.TryParseExact(input.ReadLine(), "D", out id) || id == Guid.Empty)
                throw new InvalidDataException("Invalid admitted thread ID.");
            records.Add(new Record(alias, id.ToString("D"), ReadText(input), ReadText(input)));
        }
        if (records[0].Id == records[1].Id) throw new InvalidDataException("Two distinct admitted IDs are required.");
        return new Spike2Identity(records.ToArray());
    }

    private static string ReadText(TextReader input)
    {
        string encoded = input.ReadLine();
        if (String.IsNullOrEmpty(encoded) || encoded.Length > 8192)
            throw new InvalidDataException("Missing or oversized admitted text.");
        string text = new UTF8Encoding(false, true).GetString(Convert.FromBase64String(encoded));
        if (String.IsNullOrWhiteSpace(text)) throw new InvalidDataException("Blank admitted text.");
        return text;
    }

    internal string ExpectedThreadId(string alias)
    {
        foreach (Record record in admitted)
            if (record.Alias == alias) return record.Id;
        return null;
    }

    internal bool Matches(string alias, Snapshot snapshot)
    {
        return snapshot != null && snapshot.Alias == alias && snapshot.ThreadId != null
            && String.Equals(ExpectedThreadId(alias), snapshot.ThreadId, StringComparison.Ordinal);
    }

    private static Snapshot Unknown(string reason, int count)
    {
        return new Snapshot("unknown", null, reason, count);
    }

    internal static Snapshot Inspect(IntPtr hwnd, Spike2Identity index)
    {
        try
        {
            uint pid;
            uint thread = GetWindowThreadProcessId(hwnd, out pid);
            if (thread == 0 || !ProbeWindowIdentity.IsCodex(hwnd) || !IsWindowVisible(hwnd) || IsIconic(hwnd))
                return Unknown("window-unavailable", 0);

            List<Match> first = index.FindMatches(hwnd, null);
            if (first.Count != 1)
                return Unknown(first.Count == 0 ? "no-exact-reply" : "ambiguous-exact-replies", first.Count);
            List<Match> second = index.FindMatches(hwnd, null);
            uint currentPid;
            if (GetWindowThreadProcessId(hwnd, out currentPid) != thread || currentPid != pid
                || !IsWindowVisible(hwnd) || IsIconic(hwnd) || second.Count != 1
                || !SameMatch(first[0], second[0]))
                return Unknown("window-or-body-changed", second.Count);

            Record record = second[0].Record;
            return new Snapshot(record.Alias, record.Id, "unique-stable-exact-reply", 1);
        }
        catch (ElementNotAvailableException) { return Unknown("uia-element-lost", 0); }
        catch (COMException) { return Unknown("uia-provider-error", 0); }
        catch (InvalidOperationException) { return Unknown("uia-scope-invalid", 0); }
    }

    private static bool SameMatch(Match first, Match second)
    {
        return first.Record == second.Record
            && Automation.Compare(first.Document, second.Document)
            && Automation.Compare(first.AssistantText, second.AssistantText);
    }

    internal static void Describe(IntPtr hwnd, Spike2Identity index)
    {
        if (!ProbeWindowIdentity.IsCodex(hwnd) || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return;
        index.FindMatches(hwnd, Console.Out);
    }

    private List<Match> FindMatches(IntPtr hwnd, TextWriter description)
    {
        var matches = new List<Match>();
        WindowFrame frame;
        if (DwmGetWindowAttribute(hwnd, 9, out frame, Marshal.SizeOf(typeof(WindowFrame))) != 0
            || frame.Left >= frame.Right || frame.Top >= frame.Bottom) return matches;
        var documents = FindDocuments(hwnd);
        if (description != null) description.WriteLine("fingerprint-documents\t{0}", documents.Count);
        foreach (AutomationElement document in documents)
        {
            var body = new Dictionary<string, List<AutomationElement>>(StringComparer.Ordinal);
            var rawHits = new Dictionary<string, int>(StringComparer.Ordinal);
            // UIA descendants and their Document share a coordinate system. DWM
            // is only a liveness check and may report a different mixed-DPI origin.
            Rect seen = document.Current.BoundingRectangle;
            if (seen.IsEmpty) continue;
            foreach (AutomationElement text in document.FindAll(TreeScope.Descendants, exactText))
            {
                string name = text.Current.Name;
                if (description != null)
                {
                    int count;
                    rawHits.TryGetValue(name, out count);
                    rawHits[name] = count + 1;
                }
                // The B prompt is an ordered Markdown list in the transcript.
                // List items can supply the prompt corroboration, never the reply.
                bool matchesReply = Array.Exists(admitted, record =>
                    String.Equals(record.AssistantText, name, StringComparison.Ordinal));
                var bounds = text.Current.BoundingRectangle;
                if (!Inside(bounds, seen) || !InTranscript(text, bounds, document, matchesReply)) continue;
                List<AutomationElement> elements;
                if (!body.TryGetValue(name, out elements)) body[name] = elements = new List<AutomationElement>();
                if (!elements.Exists(existing => Automation.Compare(existing, text))) elements.Add(text);
            }

            foreach (Record expected in admitted)
            {
                var user = new List<AutomationElement>();
                foreach (string view in expected.UserViews)
                {
                    List<AutomationElement> elements;
                    if (body.TryGetValue(view, out elements)) user.AddRange(elements);
                }
                List<AutomationElement> assistant;
                body.TryGetValue(expected.AssistantText, out assistant);
                if (description != null)
                {
                    description.WriteLine("fingerprint-structure\t{0}\t{1}\t{2}", expected.Alias,
                        user.Count, assistant == null ? 0 : assistant.Count);
                    int rawUser = 0, rawAssistant;
                    foreach (string view in expected.UserViews)
                    {
                        int count;
                        if (rawHits.TryGetValue(view, out count)) rawUser += count;
                    }
                    rawHits.TryGetValue(expected.AssistantText, out rawAssistant);
                    description.WriteLine("fingerprint-raw-structure\t{0}\t{1}\t{2}", expected.Alias, rawUser, rawAssistant);
                }
                if (assistant == null) continue;
                foreach (AutomationElement reply in assistant)
                {
                    matches.Add(new Match { Record = expected, Document = document, AssistantText = reply });
                    if (description == null) continue;
                    foreach (AutomationElement request in user)
                    {
                        ControlType scope = TranscriptPairScope(request, reply, document);
                        description.WriteLine("fingerprint-pair-scope\t{0}\t{1}",
                            expected.Alias, scope == null ? "none" : scope.ProgrammaticName);
                    }
                }
            }
        }
        return matches;
    }

    private static bool Inside(Rect text, Rect visible)
    {
        return !text.IsEmpty && text.Width > 0 && text.Height > 0
            && visible.Contains(text.Left + text.Width / 2, text.Top + text.Height / 2);
    }

    private static List<AutomationElement> FindDocuments(IntPtr hwnd)
    {
        var documents = new List<AutomationElement>();
        AddDocuments(hwnd, documents);
        if (documents.Count != 0) return documents;
        EnumChildWindows(hwnd, delegate(IntPtr child, IntPtr unused)
        {
            var name = new StringBuilder(128);
            GetClassName(child, name, name.Capacity);
            if (IsWindowVisible(child) && name.ToString() == "Chrome_RenderWidgetHostHWND")
                AddDocuments(child, documents);
            return true;
        }, IntPtr.Zero);
        return documents;
    }

    private static void AddDocuments(IntPtr hwnd, List<AutomationElement> documents)
    {
        var root = AutomationElement.FromHandle(hwnd);
        if (root.Current.ControlType == ControlType.Document && !root.Current.IsOffscreen
            && !documents.Exists(existing => Automation.Compare(existing, root))) documents.Add(root);
        foreach (AutomationElement element in root.FindAll(TreeScope.Descendants, VisibleDocument))
            if (!documents.Exists(existing => Automation.Compare(existing, element))) documents.Add(element);
    }

    private static bool InTranscript(AutomationElement element, Rect bounds, AutomationElement document, bool reply)
    {
        var walker = TreeWalker.RawViewWalker;
        bool hasBodyContainer = false;
        for (int depth = 0; element != null && depth < 96; depth++, element = walker.GetParent(element))
        {
            if (Automation.Compare(element, document)) return !reply || hasBodyContainer;
            ControlType type = element.Current.ControlType;
            if (type == ControlType.Edit || type == ControlType.Button || type == ControlType.Hyperlink
                || (type == ControlType.ListItem && reply) || type == ControlType.TreeItem || type == ControlType.Menu
                || type == ControlType.MenuItem || type == ControlType.TabItem || type == ControlType.ToolBar
                || type == ControlType.TitleBar || type == ControlType.Header || type == ControlType.HeaderItem)
                return false;
            if (reply && !hasBodyContainer && type == ControlType.Group
                && !element.Current.IsOffscreen && Inside(bounds, element.Current.BoundingRectangle))
                hasBodyContainer = true;
        }
        return false;
    }

    private static ControlType TranscriptPairScope(AutomationElement request, AutomationElement reply, AutomationElement document)
    {
        var requestBox = request.Current.BoundingRectangle;
        var replyBox = reply.Current.BoundingRectangle;
        if (requestBox.Bottom > replyBox.Top) return null;

        var walker = TreeWalker.RawViewWalker;
        var requestAncestors = new List<AutomationElement>();
        for (var current = walker.GetParent(request); current != null && !Automation.Compare(current, document)
             && requestAncestors.Count < 96; current = walker.GetParent(current))
            requestAncestors.Add(current);
        var replyParent = walker.GetParent(reply);
        for (int depth = 0; replyParent != null && !Automation.Compare(replyParent, document) && depth < 96;
             depth++, replyParent = walker.GetParent(replyParent))
        {
            if (!requestAncestors.Exists(ancestor => Automation.Compare(ancestor, replyParent))) continue;
            Rect bounds = replyParent.Current.BoundingRectangle;
            if (!Inside(requestBox, bounds) || !Inside(replyBox, bounds)) return null;
            return replyParent.Current.ControlType;
        }
        return null;
    }
}
