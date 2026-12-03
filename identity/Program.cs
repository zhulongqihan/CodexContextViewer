using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace ContextViewer.Identity
{
    internal sealed class Request
    {
        public string op { get; set; }
        public string hwnd { get; set; }
        public uint pid { get; set; }
        public string processStartFileTime { get; set; }
        public long windowGeneration { get; set; }
        public long bindingGeneration { get; set; }
        public long indexGeneration { get; set; }
        public bool coverageComplete { get; set; }
        public bool activeScope { get; set; }
        public SourceThread[] threads { get; set; }
        public string[] removedThreadIds { get; set; }
        public string link { get; set; }
        public string candidateThreadId { get; set; }
        public string candidateTitle { get; set; }
        public SourceMessage[] candidateMessages { get; set; }
        public bool continueCandidate { get; set; }
    }

    internal sealed class GenerationGate
    {
        private readonly Dictionary<IntPtr, Tuple<long, long>> latest = new Dictionary<IntPtr, Tuple<long, long>>();

        public bool Accept(IntPtr window, long windowGeneration, long bindingGeneration)
        {
            if (window == IntPtr.Zero || windowGeneration < 1 || bindingGeneration < 1) return false;
            Tuple<long, long> prior;
            if (latest.TryGetValue(window, out prior) && (windowGeneration < prior.Item1 ||
                (windowGeneration == prior.Item1 && bindingGeneration < prior.Item2))) return false;
            if (latest.Count >= 1024 && prior == null) return false;
            latest[window] = Tuple.Create(windowGeneration, bindingGeneration);
            return true;
        }
    }

    internal sealed class NavigationHint
    {
        private readonly IntPtr handle;
        private readonly uint pid;
        private readonly string started;
        private readonly long windowGeneration;
        private readonly long bindingGeneration;
        private readonly string titleDigest;

        internal NavigationHint(Request request, string value)
        {
            handle = HostWindow.ParseHandle(request.hwnd);
            pid = request.pid;
            started = request.processStartFileTime;
            windowGeneration = request.windowGeneration;
            bindingGeneration = request.bindingGeneration;
            titleDigest = Digest(value);
        }

        internal bool AppliesTo(Request request)
        {
            return handle != IntPtr.Zero && handle == HostWindow.ParseHandle(request.hwnd) && pid == request.pid &&
                started == request.processStartFileTime && windowGeneration == request.windowGeneration &&
                bindingGeneration == request.bindingGeneration && SameTitle(request.candidateTitle);
        }

        internal bool SameTitle(string current)
        {
            return UiaTranscript.ValidTitle(current) && titleDigest == Digest(current);
        }

        private static string Digest(string value)
        {
            // Preserve ordinal UTF-16 identity even for an unmatched surrogate.
            var bytes = new byte[value.Length * 2];
            for (int i = 0; i < value.Length; i++)
            {
                bytes[i * 2] = (byte)value[i];
                bytes[i * 2 + 1] = (byte)(value[i] >> 8);
            }
            try { using (var hash = SHA256.Create()) return Convert.ToBase64String(hash.ComputeHash(bytes)); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
    }

    internal sealed class CandidateCache : IDisposable
    {
        internal sealed class Entry
        {
            internal NavigationHint Navigation;
            internal string Id;
            internal FingerprintIndex Fingerprints;
        }

        private readonly object gate = new object();
        private readonly Stopwatch clock = Stopwatch.StartNew();
        private readonly int idleMs;
        private readonly Timer expiry;
        private long deadline;
        private Entry saved;

        internal CandidateCache(int idleMs = 3000)
        {
            this.idleMs = idleMs;
            expiry = new Timer(Expire, null, Timeout.Infinite, Timeout.Infinite);
        }

        internal void Save(NavigationHint navigation, string id, FingerprintIndex fingerprints)
        {
            lock (gate)
            {
                saved = new Entry { Navigation = navigation, Id = id, Fingerprints = fingerprints };
                deadline = clock.ElapsedMilliseconds + idleMs;
                expiry.Change(idleMs, Timeout.Infinite);
            }
        }

        internal Entry Take(Request request)
        {
            lock (gate)
            {
                var prior = saved;
                saved = null;
                return prior != null && clock.ElapsedMilliseconds < deadline && request.continueCandidate &&
                    request.candidateMessages == null && prior.Id == ThreadLink.CanonicalId(request.candidateThreadId) &&
                    prior.Navigation.AppliesTo(request) ? prior : null;
            }
        }

        internal void Clear() { lock (gate) saved = null; }

        internal void InvalidateChangedSource(SourceThread[] updates, string[] removals)
        {
            lock (gate)
            {
                if (saved == null) return;
                if ((removals != null && Array.Exists(removals, id => ThreadLink.CanonicalId(id) == saved.Id)) ||
                    (updates != null && Array.Exists(updates, thread => thread.replace != false && ThreadLink.CanonicalId(thread.id) == saved.Id)))
                    saved = null;
            }
        }

        private void Expire(object state)
        {
            lock (gate)
            {
                if (saved == null) return;
                var remaining = deadline - clock.ElapsedMilliseconds;
                if (remaining <= 0) saved = null;
                else expiry.Change((int)remaining, Timeout.Infinite);
            }
        }

        public void Dispose() { lock (gate) { saved = null; expiry.Dispose(); } }
    }

    internal sealed class IdentityService : IDisposable
    {
        private const int ProbeBudgetMs = 400;
        private const int CandidateBudgetMs = 1200;
        private readonly GenerationGate generations = new GenerationGate();
        private FingerprintIndex index;
        private NavigationHint lastNavigation;
        private readonly CandidateCache candidateCache = new CandidateCache();

        public void Dispose() { candidateCache.Dispose(); }

        internal object Process(Request request)
        {
            if (request == null) return MatchResult.Unknown("invalid-request");
            switch (request.op)
            {
                case "index":
                    if (index != null && request.indexGeneration <= index.Generation) return MatchResult.Unknown("stale-index");
                    index = new FingerprintIndex(request.indexGeneration, request.coverageComplete, request.threads, request.activeScope);
                    candidateCache.Clear();
                    return IndexResponse("index");
                case "delta":
                    if (index == null || request.indexGeneration <= index.Generation) return MatchResult.Unknown("stale-index");
                    index.Apply(request.indexGeneration, request.coverageComplete, request.threads, request.removedThreadIds);
                    candidateCache.InvalidateChangedSource(request.threads, request.removedThreadIds);
                    return IndexResponse("delta");
                case "navHint":
                    lastNavigation = null;
                    candidateCache.Clear();
                    var hintClock = Stopwatch.StartNew();
                    string hostError;
                    var hintHost = InspectHost(request, out hostError);
                    string title = hintHost == null ? null : UiaTranscript.ReadTitle(hintHost, hintClock, ProbeBudgetMs);
                    if (title != null && !hintHost.IsCurrent()) title = null;
                    if (title != null) lastNavigation = new NavigationHint(request, title);
                    return new {
                        op = "navHint", hwnd = request.hwnd, pid = request.pid, processStartFileTime = request.processStartFileTime,
                        windowGeneration = request.windowGeneration, bindingGeneration = request.bindingGeneration,
                        title, reason = title != null ? null : (hostError ?? "navigation-unproven")
                    };
                case "probe":
                    var elapsed = Stopwatch.StartNew();
                    double firstSampleMs, secondSampleMs;
                    var outcome = Probe(request, elapsed, out firstSampleMs, out secondSampleMs);
                    return new {
                        op = "probe", hwnd = request.hwnd, pid = request.pid, processStartFileTime = request.processStartFileTime,
                        windowGeneration = request.windowGeneration, bindingGeneration = request.bindingGeneration,
                        indexGeneration = request.indexGeneration, outcome.status, outcome.reason, outcome.candidateCount,
                        outcome.matchKind, outcome.threadId, extended = outcome.Extended,
                        elapsedMs = elapsed.ElapsedMilliseconds, firstSampleMs, secondSampleMs
                    };
                case "pin":
                    lastNavigation = null;
                    candidateCache.Clear();
                    if (index == null || (request.indexGeneration != 0 && request.indexGeneration != index.Generation))
                        return MatchResult.Unknown("pin-source-unavailable");
                    return index.Pin(request.link);
                default:
                    return MatchResult.Unknown("unsupported-operation");
            }
        }

        private object IndexResponse(string operation)
        {
            return new { op = operation, status = "indexed", indexGeneration = index.Generation, coverageComplete = index.CoverageComplete, threadCount = index.ThreadCount };
        }

        private static VisibleFrame Sample(HostWindow host, Stopwatch elapsed, int budgetMs, out string reason, out double milliseconds)
        {
            var start = elapsed.Elapsed.TotalMilliseconds;
            try { return UiaTranscript.Read(host, elapsed, budgetMs, out reason); }
            finally { milliseconds = elapsed.Elapsed.TotalMilliseconds - start; }
        }

        private MatchResult Probe(Request request, Stopwatch elapsed, out double firstSampleMs, out double secondSampleMs)
        {
            firstSampleMs = secondSampleMs = 0;
            var navigation = lastNavigation;
            lastNavigation = null;
            var prior = candidateCache.Take(request);
            if (request.continueCandidate)
            {
                if (prior == null) return MatchResult.Unknown("navigation-unproven");
                navigation = prior.Navigation;
            }
            bool targeted = request.continueCandidate || request.candidateThreadId != null || request.candidateTitle != null || request.candidateMessages != null;
            if (targeted && (ThreadLink.CanonicalId(request.candidateThreadId) == null || navigation == null || (prior == null && !navigation.AppliesTo(request))))
                return MatchResult.Unknown("navigation-unproven");
            if (index == null || request.indexGeneration != index.Generation) return MatchResult.Unknown("stale-index");
            if (!index.CoverageComplete) return MatchResult.Unknown("index-coverage-incomplete");
            string hostError;
            var host = InspectHost(request, out hostError);
            if (host == null) return MatchResult.Unknown(hostError);

            try
            {
                int budgetMs = targeted ? CandidateBudgetMs : ProbeBudgetMs;
                string reason;
                var first = Sample(host, elapsed, budgetMs, out reason, out firstSampleMs);
                if (first == null) return MatchResult.Unknown(reason);
                var second = Sample(host, elapsed, budgetMs, out reason, out secondSampleMs);
                if (second == null) return MatchResult.Unknown(reason);
                if (!host.IsCurrent() || !FingerprintIndex.Stable(first, second)) return MatchResult.Unknown("unstable-snapshot");
                if (elapsed.ElapsedMilliseconds > budgetMs) return MatchResult.Unknown("uia-budget-exceeded");
                FingerprintIndex used = null;
                var result = targeted ? index.MatchCandidate(second, request.candidateThreadId, request.candidateMessages,
                    prior == null ? null : prior.Fingerprints, out used) : index.Match(second);
                if (targeted && result.threadId != null && (!navigation.SameTitle(UiaTranscript.ReadTitle(host, elapsed, budgetMs)) || !host.IsCurrent()))
                    return MatchResult.Unknown("navigation-changed");
                if (elapsed.ElapsedMilliseconds > budgetMs) return MatchResult.Unknown("matching-budget-exceeded");
                if (used != null)
                {
                    candidateCache.Save(navigation, result.threadId, used);
                    result.Extended = true;
                }
                return result;
            }
            catch (TimeoutException) { return MatchResult.Unknown("uia-budget-exceeded"); }
            catch (COMException) { return MatchResult.Unknown("uia-provider-error"); }
            catch (InvalidOperationException) { return MatchResult.Unknown("uia-scope-invalid"); }
        }

        private HostWindow InspectHost(Request request, out string reason)
        {
            reason = "host-identity-mismatch";
            var handle = HostWindow.ParseHandle(request.hwnd);
            ulong started;
            if (handle == IntPtr.Zero || request.pid == 0 ||
                !UInt64.TryParse(request.processStartFileTime, NumberStyles.None, CultureInfo.InvariantCulture, out started)) return null;
            var host = HostWindow.Inspect(handle);
            if (host == null || host.ProcessId != request.pid || host.Started != started) return null;
            if (!generations.Accept(handle, request.windowGeneration, request.bindingGeneration)) {
                reason = "stale-binding-generation";
                return null;
            }
            reason = null;
            return host;
        }
    }

    internal static class Program
    {
        private const int MaxRequestChars = 16 * 1024 * 1024;

        [MTAThread]
        private static int Main(string[] args)
        {
            try { return Run(args); }
            finally { UiaTranscript.Close(); }
        }

        private static int Run(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false, true);
            Console.OutputEncoding = new UTF8Encoding(false, true);
            var serializer = new JavaScriptSerializer { MaxJsonLength = MaxRequestChars, RecursionLimit = 32 };
            if (args.Length == 1 && args[0] == "--serve")
            {
                using (var service = new IdentityService())
                {
                    string line;
                    while ((line = Console.ReadLine()) != null)
                    {
                        object response;
                        try { response = service.Process(serializer.Deserialize<Request>(line)); }
                        catch (ArgumentException) { response = MatchResult.Unknown("invalid-request"); }
                        catch (InvalidOperationException) { response = MatchResult.Unknown("invalid-request"); }
                        catch (FormatException) { response = MatchResult.Unknown("invalid-request"); }
                        catch (OverflowException) { response = MatchResult.Unknown("invalid-request"); }
                        Console.WriteLine(serializer.Serialize(response));
                        Console.Out.Flush();
                    }
                }
                return 0;
            }
            if (args.Length == 1 && args[0] == "--describe-synthetic")
            {
                // Fixed first-round windows only. No raw names, HWNDs or message bodies
                // are written to the diagnostic output.
                var result = new {
                    A = UiaTranscript.DescribeSynthetic(HostWindow.ParseHandle("0xF10E48"), "CCV-SPIKE-ALPHA"),
                    B = UiaTranscript.DescribeSynthetic(HostWindow.ParseHandle("0xCB0DA2"), "CCV-SPIKE-BETA")
                };
                Console.WriteLine(serializer.Serialize(result));
                return 0;
            }
            if (args.Length == 1 && args[0] == "--self-test")
            {
                bool passed;
                Console.WriteLine(serializer.Serialize(Fixtures.Run(out passed)));
                return passed ? 0 : 1;
            }
            if (args.Length == 1 && args[0] == "--sample-synthetic")
            {
                var sample = new {
                    A = UiaTranscript.SampleSynthetic(HostWindow.ParseHandle("0xF10E48"), "CCV-M1-ALPHA"),
                    B = UiaTranscript.SampleSynthetic(HostWindow.ParseHandle("0xCB0DA2"), "CCV-M1-BETA")
                };
                Console.WriteLine(serializer.Serialize(sample));
                return 0;
            }
            return 2;
        }
    }
}
