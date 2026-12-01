using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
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

    internal sealed class IdentityService
    {
        private const int ProbeBudgetMs = 400;
        private readonly GenerationGate generations = new GenerationGate();
        private FingerprintIndex index;

        internal object Process(Request request)
        {
            if (request == null) return MatchResult.Unknown("invalid-request");
            switch (request.op)
            {
                case "index":
                    if (index != null && request.indexGeneration <= index.Generation) return MatchResult.Unknown("stale-index");
                    index = new FingerprintIndex(request.indexGeneration, request.coverageComplete, request.threads, request.activeScope);
                    return IndexResponse("index");
                case "delta":
                    if (index == null || request.indexGeneration <= index.Generation) return MatchResult.Unknown("stale-index");
                    index.Apply(request.indexGeneration, request.coverageComplete, request.threads, request.removedThreadIds);
                    return IndexResponse("delta");
                case "probe":
                    var elapsed = Stopwatch.StartNew();
                    double firstSampleMs, secondSampleMs;
                    var outcome = Probe(request, elapsed, out firstSampleMs, out secondSampleMs);
                    return new {
                        op = "probe", hwnd = request.hwnd, pid = request.pid, processStartFileTime = request.processStartFileTime,
                        windowGeneration = request.windowGeneration, bindingGeneration = request.bindingGeneration,
                        indexGeneration = request.indexGeneration, outcome.status, outcome.reason, outcome.candidateCount,
                        outcome.matchKind, outcome.threadId, elapsedMs = elapsed.ElapsedMilliseconds, firstSampleMs, secondSampleMs
                    };
                case "pin":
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

        private static VisibleFrame Sample(HostWindow host, Stopwatch elapsed, out string reason, out double milliseconds)
        {
            var start = elapsed.Elapsed.TotalMilliseconds;
            try { return UiaTranscript.Read(host, elapsed, ProbeBudgetMs, out reason); }
            finally { milliseconds = elapsed.Elapsed.TotalMilliseconds - start; }
        }

        private MatchResult Probe(Request request, Stopwatch elapsed, out double firstSampleMs, out double secondSampleMs)
        {
            firstSampleMs = secondSampleMs = 0;
            if (index == null || request.indexGeneration != index.Generation) return MatchResult.Unknown("stale-index");
            var handle = HostWindow.ParseHandle(request.hwnd);
            if (!generations.Accept(handle, request.windowGeneration, request.bindingGeneration)) return MatchResult.Unknown("stale-binding-generation");
            if (!index.CoverageComplete) return MatchResult.Unknown("index-coverage-incomplete");
            ulong started;
            if (!UInt64.TryParse(request.processStartFileTime, NumberStyles.None, CultureInfo.InvariantCulture, out started))
                return MatchResult.Unknown("host-identity-mismatch");
            var host = HostWindow.Inspect(handle);
            if (host == null || host.ProcessId != request.pid || host.Started != started) return MatchResult.Unknown("host-identity-mismatch");

            try
            {
                string reason;
                var first = Sample(host, elapsed, out reason, out firstSampleMs);
                if (first == null) return MatchResult.Unknown(reason);
                var second = Sample(host, elapsed, out reason, out secondSampleMs);
                if (second == null) return MatchResult.Unknown(reason);
                if (!host.IsCurrent() || !FingerprintIndex.Stable(first, second)) return MatchResult.Unknown("unstable-snapshot");
                if (elapsed.ElapsedMilliseconds > ProbeBudgetMs) return MatchResult.Unknown("uia-budget-exceeded");
                var result = index.Match(second);
                return elapsed.ElapsedMilliseconds <= ProbeBudgetMs ? result : MatchResult.Unknown("matching-budget-exceeded");
            }
            catch (TimeoutException) { return MatchResult.Unknown("uia-budget-exceeded"); }
            catch (COMException) { return MatchResult.Unknown("uia-provider-error"); }
            catch (InvalidOperationException) { return MatchResult.Unknown("uia-scope-invalid"); }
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
                var service = new IdentityService();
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
