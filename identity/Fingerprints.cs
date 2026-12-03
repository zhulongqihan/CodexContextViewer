using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace ContextViewer.Identity
{
    internal sealed class SourceThread
    {
        public string id { get; set; }
        public SourceMessage[] messages { get; set; }
        public bool? replace { get; set; }
    }

    internal sealed class SourceMessage
    {
        public long turn { get; set; }
        public string role { get; set; }
        public string text { get; set; }
        public bool completed { get; set; }
    }

    internal sealed class VisiblePart
    {
        public string Role;
        public long Turn;
        public int Message;
        public int Block;
        public bool WholeMessage;
        public bool WholeBlock;
        public bool AllowLinkLabels;
        public bool ViewportLine;
        public string Text;
    }

    internal sealed class VisibleFrame
    {
        public string ScopeToken;
        public bool ViewportFragments;
        public bool RelativeOrderProven;
        public VisiblePart[] Parts;
    }

    internal sealed class MatchResult
    {
        internal bool Extended;
        public string status { get; set; }
        public string reason { get; set; }
        public int candidateCount { get; set; }
        public string matchKind { get; set; }
        public string threadId { get; set; }

        public static MatchResult Unknown(string reason, int count = 0)
        {
            return new MatchResult { status = "unknown", reason = reason, candidateCount = count };
        }

        public static MatchResult Bound(string id, string kind)
        {
            return new MatchResult { status = kind == "fixed" ? "fixed" : "bound", reason = "unique", candidateCount = 1, matchKind = kind, threadId = id };
        }
    }

    internal static class ThreadLink
    {
        private const string Prefix = "codex://threads/";

        internal static string CanonicalId(string value)
        {
            Guid id;
            return value != null && value.Length == 36 && Guid.TryParseExact(value, "D", out id) && id != Guid.Empty
                ? id.ToString("D") : null;
        }

        internal static string Parse(string link)
        {
            if (link == null || !link.StartsWith(Prefix, StringComparison.Ordinal)) return null;
            return CanonicalId(link.Substring(Prefix.Length));
        }
    }

    internal sealed class FingerprintIndex
    {
        private const int MaxMessageChars = 128 * 1024;
        private const int MaxThreads = 4096;
        private const int MaxMessages = 2048;
        private const int MaxPostings = 150000;
        private const int MaxLivePostings = 1800000;
        private const int MaxLiveThreadPostings = 10000;
        private const int MaxViewportPositionChecks = 200000;
        private static readonly Regex Link = new Regex(@"(?<![!\\])\[([^\[\]\r\n]+)\]\(https?://[^\s()]+\)", RegexOptions.CultureInvariant);
        private static readonly Regex CodeLine = new Regex(@"^\s*(?:```|~~~|(?:using|import|public|private|package|function|class|def|fn|let|const)\s+\S+|[{}]\s*$)", RegexOptions.CultureInvariant);
        private static readonly Regex StructuredLine = new Regex(@"^(?:\s{4}|\t|\s*[-*+]\s|\s*\d+[.)]\s|\s*[>|#]|\s*```|\s*~~~)", RegexOptions.CultureInvariant);

        private sealed class Anchor
        {
            public string Id;
            public long Turn;
            public int Message;
            public int Block;
            public int Start;
            public int End;
            public ViewportTextProof Proof;
            public bool ExactViewportSpan;
        }

        private sealed class Observation
        {
            public VisiblePart Part;
            public string[] Keys;
        }

        private sealed class ViewportObservation
        {
            public string Text;
            public bool Line;
        }

        private sealed class MatchBudget
        {
            public int Remaining = MaxViewportPositionChecks;
            public bool Exhausted { get { return Remaining < 0; } }
        }

        private sealed class ThreadState
        {
            public int NextMessage;
            public long LastTurn = -1;
            public readonly List<KeyValuePair<string, Anchor>> Entries = new List<KeyValuePair<string, Anchor>>();
        }

        private readonly Dictionary<string, ThreadState> threads = new Dictionary<string, ThreadState>(StringComparer.Ordinal);
        private readonly Dictionary<string, List<Anchor>> postings = new Dictionary<string, List<Anchor>>(StringComparer.Ordinal);
        private int postingCount;
        private readonly int postingBudget;
        private readonly int threadPostingBudget;
        internal long Generation { get; private set; }
        internal bool CoverageComplete { get; private set; }
        internal int ThreadCount { get { return threads.Count; } }

        internal FingerprintIndex(long generation, bool complete, SourceThread[] source, bool activeScope = false)
        {
            postingBudget = activeScope ? MaxLivePostings : MaxPostings;
            threadPostingBudget = activeScope ? MaxLiveThreadPostings : MaxPostings;
            Apply(generation, complete, source, null);
        }

        internal void Apply(long generation, bool complete, SourceThread[] updates, string[] removals)
        {
            if (generation <= Generation || updates == null || updates.Length > MaxThreads || (removals != null && removals.Length > MaxThreads))
                throw new ArgumentException("index-request-invalid");
            var replacing = new HashSet<string>(StringComparer.Ordinal);
            foreach (var value in removals ?? new string[0])
            {
                var id = ThreadLink.CanonicalId(value);
                if (id == null || !replacing.Add(id)) throw new ArgumentException("thread-removal-invalid");
            }
            var pending = new Dictionary<string, ThreadState>(StringComparer.Ordinal);
            int plannedPostings = postingCount;
            using (var hash = SHA256.Create())
            {
                foreach (var source in updates)
                {
                    var id = source == null ? null : ThreadLink.CanonicalId(source.id);
                    if (id == null || pending.ContainsKey(id) || replacing.Contains(id) || source.messages == null || source.messages.Length > MaxMessages)
                        throw new ArgumentException("thread-index-invalid");
                    ThreadState prior = null;
                    if (source.replace == false) threads.TryGetValue(id, out prior);
                    else replacing.Add(id);
                    var prepared = PrepareThread(hash, id, source.messages, prior);
                    pending.Add(id, prepared);
                    plannedPostings += prepared.Entries.Count;
                    if (prepared.Entries.Count > threadPostingBudget || plannedPostings > 2 * postingBudget)
                        throw new ArgumentException("index-budget-exceeded");
                }
            }
            plannedPostings -= replacing.Where(id => threads.ContainsKey(id)).Sum(id => threads[id].Entries.Count);
            int plannedThreads = threads.Keys.Count(id => !replacing.Contains(id)) + pending.Keys.Count(id => !threads.ContainsKey(id) || replacing.Contains(id));
            if (plannedThreads > MaxThreads || plannedPostings > postingBudget) throw new ArgumentException("index-budget-exceeded");

            // Validate and fingerprint the whole change before applying it. Failed
            // batches leave both authorization coverage and the old generation intact.
            foreach (var id in replacing) Remove(id);
            foreach (var update in pending)
            {
                ThreadState stored;
                if (!threads.TryGetValue(update.Key, out stored)) threads[update.Key] = stored = new ThreadState();
                stored.NextMessage = update.Value.NextMessage;
                stored.LastTurn = update.Value.LastTurn;
                foreach (var entry in update.Value.Entries)
                {
                    List<Anchor> candidates;
                    if (!postings.TryGetValue(entry.Key, out candidates)) postings[entry.Key] = candidates = new List<Anchor>();
                    candidates.Add(entry.Value);
                    stored.Entries.Add(entry);
                }
            }
            postingCount = plannedPostings;
            Generation = generation;
            CoverageComplete = complete;
        }

        private static ThreadState PrepareThread(HashAlgorithm hash, string id, SourceMessage[] messages, ThreadState prior)
        {
            var state = new ThreadState();
            if (prior != null)
            {
                state.NextMessage = prior.NextMessage;
                state.LastTurn = prior.LastTurn;
            }
            foreach (var message in messages)
            {
                if (message == null || message.turn < 0 || message.turn < state.LastTurn || !ValidRole(message.role) ||
                    message.text == null || message.text.Length > MaxMessageChars)
                    throw new ArgumentException("message-index-invalid");
                state.LastTurn = message.turn;
                int order = checked(state.NextMessage++);
                if (!message.completed || String.IsNullOrWhiteSpace(message.text)) continue;
                var whole = new Anchor { Id = id, Turn = message.turn, Message = order, Block = -1 };
                IndexText(state, hash, message.role, whole, message.text);
                var parts = Blocks(message.text);
                for (int block = 0; block < parts.Count; block++)
                {
                    var part = new Anchor { Id = id, Turn = message.turn, Message = order, Block = block };
                    IndexText(state, hash, message.role, part, parts[block]);
                }
                IndexViewportText(state, hash, id, order, message.text);
            }
            return state;
        }

        private void Remove(string id)
        {
            ThreadState previous;
            if (!threads.TryGetValue(id, out previous)) return;
            foreach (var entry in previous.Entries)
            {
                var values = postings[entry.Key];
                values.Remove(entry.Value);
                if (values.Count == 0) postings.Remove(entry.Key);
            }
            threads.Remove(id);
        }

        private static bool ValidRole(string role) { return role == "user" || role == "assistant"; }

        private static void IndexText(ThreadState state, HashAlgorithm hash, string role, Anchor anchor, string text)
        {
            foreach (var key in Keys(hash, role, anchor.Block < 0, text, WholeCanProject(text)))
                AddPosting(state, key, anchor);
        }

        private static void AddPosting(ThreadState state, string key, Anchor anchor)
        {
            if (state.Entries.Count >= MaxPostings) throw new ArgumentException("index-budget-exceeded");
            state.Entries.Add(new KeyValuePair<string, Anchor>(key, anchor));
        }

        private static void IndexViewportText(ThreadState state, HashAlgorithm hash, string id, int message, string text)
        {
            var spans = new List<Tuple<int, int>>();
            var inlineSpans = new HashSet<long>();
            string projected = ViewportText.Project(text, (start, length) => spans.Add(Tuple.Create(start, length)),
                (start, length) => inlineSpans.Add(((long)start << 32) | (uint)length));
            if (projected.Length < ViewportText.MinimumLength) return;
            if (spans.Count > 1) spans.Add(Tuple.Create(0, projected.Length));
            foreach (var span in spans)
            {
                string value = projected.Substring(span.Item1, span.Item2);
                if (ViewportText.IsEvidence(value))
                    AddPosting(state, ViewportText.ExactPrefix + Digest(hash, value), new Anchor {
                        Id = id, Message = message, Start = span.Item1, End = span.Item1 + span.Item2, ExactViewportSpan = true
                    });
            }
            var proof = new ViewportTextProof(hash, projected, inlineSpans);
            for (int start = 0; start + ViewportText.AnchorLength <= projected.Length; start += ViewportText.AnchorStride)
            {
                var key = ViewportText.WindowPrefix + Digest(hash, projected.Substring(start, ViewportText.AnchorLength));
                AddPosting(state, key, new Anchor { Id = id, Message = message, Start = start, Proof = proof });
            }
        }

        private static string Digest(HashAlgorithm hash, string text)
        {
            return Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(text)));
        }

        private static string[] Keys(HashAlgorithm hash, string role, bool whole, string text, bool allowLinks)
        {
            var prefix = role + (whole ? "/message/" : "/block/");
            var exact = prefix + "exact/" + Digest(hash, text);
            // Newlines can differ between JSONL and UIA. Other text and code whitespace
            // survives, including bare CR, tabs, indentation, case and punctuation.
            var canonical = text.Replace("\r\n", "\n");
            var keys = new List<string> { exact, prefix + "lf/" + Digest(hash, canonical) };
            if (allowLinks && WholeCanProject(canonical))
                keys.Add(prefix + "labels/" + Digest(hash, Link.Replace(canonical, "$1")));
            return keys.ToArray();
        }

        private static bool WholeCanProject(string text)
        {
            return text.IndexOf('`') < 0 && text.IndexOf('\n') < 0 && !StructuredLine.IsMatch(text);
        }

        private static bool Substantive(string text, bool single)
        {
            var characters = text.Where(Char.IsLetterOrDigit).ToArray();
            return characters.Length >= (single ? 32 : 14) && characters.Distinct().Count() >= (single ? 12 : 7) &&
                (!single || Blocks(text).Any(block => !CodeLine.IsMatch(block) && !StructuredLine.IsMatch(block) && block.Count(Char.IsLetterOrDigit) >= 32));
        }

        // Prefer independently complete Markdown blocks. Exact matching preserves the
        // formatting of code, tables, lists and quotes; no substring test acts as a block.
        internal static List<string> Blocks(string text)
        {
            var items = new List<string>();
            var lines = text.Replace("\r\n", "\n").Split('\n');
            var block = new List<string>();
            string fence = null;
            foreach (var line in lines)
            {
                var marker = line.TrimStart();
                if (fence == null && (marker.StartsWith("```", StringComparison.Ordinal) || marker.StartsWith("~~~", StringComparison.Ordinal)))
                {
                    PushBlock(items, block);
                    fence = marker.Substring(0, 3);
                    block.Add(line);
                }
                else if (fence != null)
                {
                    block.Add(line);
                    if (marker.TrimEnd() == fence)
                    {
                        PushBlock(items, block);
                        fence = null;
                    }
                }
                else if (String.IsNullOrWhiteSpace(line)) PushBlock(items, block);
                else block.Add(line);
            }
            if (fence == null) PushBlock(items, block);
            return items;
        }

        private static void PushBlock(List<string> items, List<string> block)
        {
            if (block.Count == 0) return;
            items.Add(String.Join("\n", block));
            block.Clear();
        }

        internal MatchResult Pin(string link)
        {
            var id = ThreadLink.Parse(link);
            if (id == null) return MatchResult.Unknown("pin-invalid-link");
            return threads.ContainsKey(id) ? MatchResult.Bound(id, "fixed") : MatchResult.Unknown("pin-not-indexed");
        }

        private IEnumerable<Anchor> Locate(Observation observation, bool verifiedOnly = false)
        {
            // Search exact and every admitted projection together. An exact hit must
            // not hide a second thread whose renderer legitimately shows equal text.
            var seen = new HashSet<Anchor>();
            var keys = verifiedOnly && !observation.Part.AllowLinkLabels ? observation.Keys.Take(2) : observation.Keys;
            foreach (var key in keys)
            {
                List<Anchor> list;
                if (!postings.TryGetValue(key, out list)) continue;
                foreach (var anchor in list)
                    if (seen.Add(anchor)) yield return anchor;
            }
        }

        internal static bool Stable(VisibleFrame first, VisibleFrame second)
        {
            if (first == null || second == null || String.IsNullOrEmpty(first.ScopeToken) || first.ScopeToken != second.ScopeToken ||
                first.Parts == null || second.Parts == null || first.Parts.Length != second.Parts.Length ||
                first.ViewportFragments != second.ViewportFragments || first.RelativeOrderProven != second.RelativeOrderProven) return false;
            for (int i = 0; i < first.Parts.Length; i++)
            {
                var a = first.Parts[i];
                var b = second.Parts[i];
                if (a == null || b == null || a.Role != b.Role || a.Turn != b.Turn || a.Message != b.Message || a.Block != b.Block ||
                    a.WholeMessage != b.WholeMessage || a.WholeBlock != b.WholeBlock || a.AllowLinkLabels != b.AllowLinkLabels ||
                    a.ViewportLine != b.ViewportLine || a.Text != b.Text)
                    return false;
            }
            return true;
        }

        internal MatchResult Match(VisibleFrame frame)
        {
            if (!CoverageComplete) return MatchResult.Unknown("index-coverage-incomplete");
            if (frame == null || frame.Parts == null || frame.Parts.Length == 0) return MatchResult.Unknown("no-confirmed-body");
            if (frame.ViewportFragments) return MatchViewport(frame);
            if (frame.Parts.Length > 48 || frame.Parts.Any(part => part == null || !ValidRole(part.Role) || part.Turn < 0 || part.Message < 0 ||
                part.Block < 0 || String.IsNullOrEmpty(part.Text) || part.Text.Length > MaxMessageChars || (!part.WholeMessage && !part.WholeBlock)))
                return MatchResult.Unknown("visible-boundary-not-proven");
            var parts = frame.Parts.Where(part => Substantive(part.Text, false)).ToArray();
            if (parts.Length == 0) return MatchResult.Unknown("insufficient-evidence");

            using (var hash = SHA256.Create())
            {
                var observed = parts.Select(part => new Observation {
                    Part = part, Keys = Keys(hash, part.Role, part.WholeMessage, part.Text, true)
                }).ToArray();
                if (observed.Length == 1)
                {
                    if (!parts[0].WholeMessage || !Substantive(parts[0].Text, true)) return MatchResult.Unknown("insufficient-evidence");
                    var candidates = Locate(observed[0]).Select(anchor => anchor.Id).Distinct().ToArray();
                    if (candidates.Length == 1 && !Locate(observed[0], true).Any(anchor => anchor.Id == candidates[0]))
                        return MatchResult.Unknown("rendering-projection-unverified", 1);
                    return Result(candidates, "exact");
                }
                if (!frame.RelativeOrderProven || !OrderedAndDisjoint(parts) || parts.Select(item => item.Text.Replace("\r\n", "\n")).Distinct().Count() < 2)
                    return MatchResult.Unknown("relative-order-not-proven");
                // One alignment must satisfy all visible blocks, including role, turn
                // gaps, message order and intra-message block offsets.
                var candidatesByPosition = observed.Select(item => Locate(item).ToLookup(anchor => Tuple.Create(anchor.Id, anchor.Turn, anchor.Message))).ToArray();
                var matches = new HashSet<string>(StringComparer.Ordinal);
                foreach (var first in candidatesByPosition[0].SelectMany(group => group))
                {
                    if (!matches.Contains(first.Id) && Aligned(parts, candidatesByPosition, first)) matches.Add(first.Id);
                }
                if (matches.Count == 1 && observed.Any(item => !item.Part.AllowLinkLabels && item.Keys.Length > 2))
                {
                    var verified = observed.Select(item => Locate(item, true).ToLookup(anchor => Tuple.Create(anchor.Id, anchor.Turn, anchor.Message))).ToArray();
                    var id = matches.Single();
                    if (!verified[0].SelectMany(group => group).Any(first => first.Id == id && Aligned(parts, verified, first)))
                        return MatchResult.Unknown("rendering-projection-unverified", 1);
                }
                return Result(matches.ToArray(), "segments");
            }
        }

        internal MatchResult MatchCandidate(VisibleFrame frame, string expectedId, SourceMessage[] messages)
        {
            FingerprintIndex used;
            return MatchCandidate(frame, expectedId, messages, null, out used);
        }

        internal MatchResult MatchCandidate(VisibleFrame frame, string expectedId, SourceMessage[] messages,
            FingerprintIndex cached, out FingerprintIndex used)
        {
            used = null;
            string id = ThreadLink.CanonicalId(expectedId);
            if (id == null) return MatchResult.Unknown("candidate-invalid");
            var ordinary = Match(frame);
            if (ordinary.threadId != null)
                return ordinary.threadId == id ? ordinary : MatchResult.Unknown("candidate-body-mismatch");
            if (ordinary.reason != "no-match" || frame == null || !frame.ViewportFragments) return ordinary;
            if (cached == null && (messages == null || messages.Length == 0)) return ordinary;
            var candidate = cached ?? PrepareCandidate(id, messages);
            if (candidate == null || candidate.ThreadCount != 1 || !candidate.threads.ContainsKey(id))
                return MatchResult.Unknown("candidate-source-invalid");
            var result = MatchViewport(frame, id, candidate);
            if (result.threadId == null) return result;
            if (result.threadId != id) return MatchResult.Unknown("candidate-body-mismatch");
            used = candidate;
            return result;
        }

        private static FingerprintIndex PrepareCandidate(string id, SourceMessage[] messages)
        {
            if (messages.Length > 128) return null;
            int remainingBytes = 48 * 1024;
            foreach (var message in messages)
            {
                if (message == null || message.text == null || message.text.Length > remainingBytes)
                    return null;
                remainingBytes -= Encoding.UTF8.GetByteCount(message.text);
                if (remainingBytes < 0) return null;
            }
            try
            {
                return new FingerprintIndex(1, true, new[] { new SourceThread { id = id, messages = messages } });
            }
            catch (ArgumentException) { return null; }
        }

        private MatchResult MatchViewport(VisibleFrame frame, string replacedId = null, FingerprintIndex candidate = null)
        {
            if (!frame.RelativeOrderProven || String.IsNullOrEmpty(frame.ScopeToken) || frame.Parts.Length > 48)
                return MatchResult.Unknown("viewport-order-not-proven");
            var observations = new List<ViewportObservation>();
            int previous = -1;
            foreach (var part in frame.Parts)
            {
                if (part == null || part.Block <= previous || part.Text == null || part.Text.Length > ViewportText.MaxFragmentLength)
                    return MatchResult.Unknown("viewport-boundary-not-proven");
                previous = part.Block;
                string value = ViewportText.Project(part.Text);
                if (ViewportText.IsEvidence(value)) observations.Add(new ViewportObservation { Text = value, Line = part.ViewportLine });
            }
            if (observations.Select(item => item.Text).Distinct(StringComparer.Ordinal).Count() < 2)
                return MatchResult.Unknown("insufficient-evidence");

            // For each possible thread retain only the earliest reachable end. A
            // later end cannot make any further ordered, disjoint match possible.
            Dictionary<string, Anchor> eligible = null;
            Dictionary<string, Anchor> verified = null;
            // A short clip can reject a contradiction, but cannot resolve a collision
            // between chats that contain the same independently proven fragments.
            Dictionary<string, Anchor> strongCandidates = null;
            var strongTexts = new HashSet<string>(StringComparer.Ordinal);
            var work = new MatchBudget();
            using (var hash = SHA256.Create())
            {
                foreach (var observation in observations)
                {
                    var next = new Dictionary<string, Anchor>(StringComparer.Ordinal);
                    var nextVerified = new Dictionary<string, Anchor>(StringComparer.Ordinal);
                    var strong = observation.Line || observation.Text.Length >= ViewportText.MinimumUnmarkedSliceLength;
                    var nextStrong = strong ? new Dictionary<string, Anchor>(StringComparer.Ordinal) : null;
                    var anchors = LocateViewport(hash, observation, work);
                    // Only this proof sees the candidate's longer ordered source. Peers
                    // keep their original postings and share the same positional budget.
                    if (candidate != null)
                        anchors = anchors.Where(anchor => anchor.Id != replacedId).Concat(candidate.LocateViewport(hash, observation, work));
                    foreach (var anchor in anchors)
                    {
                        AdvanceViewportCandidate(eligible, next, anchor);
                        if (strong) AdvanceViewportCandidate(strongCandidates, nextStrong, anchor);
                        if (anchor.ExactViewportSpan || strong)
                            AdvanceViewportCandidate(verified, nextVerified, anchor);
                    }
                    if (work.Exhausted) return MatchResult.Unknown("viewport-match-budget-exceeded");
                    if (next.Count == 0) return MatchResult.Unknown("no-match");
                    eligible = next;
                    verified = nextVerified;
                    if (strong)
                    {
                        strongTexts.Add(observation.Text);
                        strongCandidates = nextStrong;
                    }
                }
            }
            if (eligible.Count == 1)
            {
                var id = eligible.Keys.Single();
                if (!verified.ContainsKey(id) &&
                    !(strongTexts.Count >= 2 && strongCandidates.Count == 1 && strongCandidates.ContainsKey(id)))
                    return MatchResult.Unknown("viewport-slice-unproven", 1);
            }
            return Result(eligible.Keys.ToArray(), "segments");
        }

        private static void AdvanceViewportCandidate(Dictionary<string, Anchor> previous, Dictionary<string, Anchor> next, Anchor anchor)
        {
            Anchor prior;
            if (previous != null && (!previous.TryGetValue(anchor.Id, out prior) || prior.Message > anchor.Message ||
                (prior.Message == anchor.Message && prior.End > anchor.Start))) return;
            Anchor current;
            if (!next.TryGetValue(anchor.Id, out current) || anchor.Message < current.Message ||
                (anchor.Message == current.Message && anchor.End < current.End)) next[anchor.Id] = anchor;
        }

        private IEnumerable<Anchor> LocateViewport(HashAlgorithm hash, ViewportObservation observation, MatchBudget work)
        {
            var text = observation.Text;
            List<Anchor> exact;
            if (postings.TryGetValue(ViewportText.ExactPrefix + Digest(hash, text), out exact))
            {
                work.Remaining -= exact.Count;
                if (work.Exhausted) yield break;
                foreach (var item in exact) yield return item;
            }

            var checks = ViewportTextProof.BuildChecks(hash, text);
            var tried = new HashSet<Tuple<string, int, int>>();
            for (int offset = 0; offset + ViewportText.AnchorLength <= text.Length; offset++)
            {
                var digest = Digest(hash, text.Substring(offset, ViewportText.AnchorLength));
                List<Anchor> anchors;
                if (!postings.TryGetValue(ViewportText.WindowPrefix + digest, out anchors)) continue;
                work.Remaining -= anchors.Count;
                if (work.Exhausted) yield break;
                foreach (var anchor in anchors)
                {
                    int start = anchor.Start - offset;
                    if (!tried.Add(Tuple.Create(anchor.Id, anchor.Message, start)) || !anchor.Proof.Matches(start, text.Length, checks)) continue;
                    yield return new Anchor { Id = anchor.Id, Message = anchor.Message, Start = start, End = start + text.Length,
                            ExactViewportSpan = anchor.Proof.IsInlineSpan(start, text.Length) };
                }
            }
        }

        private static bool OrderedAndDisjoint(VisiblePart[] parts)
        {
            for (int i = 1; i < parts.Length; i++)
            {
                var previous = parts[i - 1];
                var current = parts[i];
                if (current.Turn < previous.Turn || current.Message < previous.Message) return false;
                if (current.Message == previous.Message && (current.Role != previous.Role || current.Turn != previous.Turn ||
                    previous.WholeMessage || current.WholeMessage || current.Block <= previous.Block)) return false;
            }
            return true;
        }

        private static bool Aligned(VisiblePart[] parts, ILookup<Tuple<string, long, int>, Anchor>[] candidates, Anchor first)
        {
            int message = parts[0].Message;
            HashSet<int> blockOrigins = first.Block >= 0 ? new HashSet<int> { first.Block - parts[0].Block } : null;
            for (int i = 1; i < parts.Length; i++)
            {
                var part = parts[i];
                long turnDelta = part.Turn - parts[0].Turn;
                int messageDelta = part.Message - parts[0].Message;
                if (first.Turn > Int64.MaxValue - turnDelta || first.Message > Int32.MaxValue - messageDelta) return false;
                var key = Tuple.Create(first.Id, first.Turn + turnDelta, first.Message + messageDelta);
                if (part.Message != message) blockOrigins = null;
                message = part.Message;
                var positions = candidates[i][key];
                if (part.WholeMessage)
                {
                    if (!positions.Any()) return false;
                }
                else
                {
                    var offsets = positions.Select(anchor => anchor.Block - part.Block);
                    if (blockOrigins == null) blockOrigins = new HashSet<int>(offsets);
                    else blockOrigins.IntersectWith(offsets);
                    if (blockOrigins.Count == 0) return false;
                }
            }
            return true;
        }

        private static MatchResult Result(string[] candidates, string kind)
        {
            if (candidates.Length == 0) return MatchResult.Unknown("no-match");
            return candidates.Length == 1 ? MatchResult.Bound(candidates[0], kind) : MatchResult.Unknown("ambiguous", candidates.Length);
        }
    }
}
