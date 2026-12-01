using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

internal static class Spike2Switch
{
    private sealed class WindowBinding
    {
        private string threadId;
        public int Generation { get; private set; }
        public bool IsUnknown { get { return threadId == null; } }

        public int Invalidate()
        {
            threadId = null;
            return ++Generation;
        }

        public bool Accept(int generation, string actual, string expected)
        {
            if (generation != Generation || String.IsNullOrEmpty(expected) || actual != expected) return false;
            threadId = actual;
            return true;
        }
    }

    private static Spike2Identity.Snapshot Match(IntPtr window, Spike2Identity index, string expected)
    {
        var elapsed = Stopwatch.StartNew();
        do
        {
            try
            {
                var snapshot = Spike2Identity.Inspect(window, index);
                if (index.Matches(expected, snapshot)) return snapshot;
            }
            catch (ElementNotAvailableException) { }
            catch (COMException) { }
            Thread.Sleep(100);
        } while (elapsed.ElapsedMilliseconds < 3000);
        return null;
    }

    private static bool Restore(IntPtr left, IntPtr right, Spike2Identity index)
    {
        if (!ProbeTwentySwitches.AreSeparateWindows(left, right) || Match(right, index, "B") == null) return false;
        if (Match(left, index, "A") != null) return true;
        if (Match(left, index, "B") == null) return false;
        ProbeTwentySwitches.OpenSyntheticRow(left, "A");
        return Match(left, index, "A") != null && Match(right, index, "B") != null;
    }

    private static void Stop(string reason)
    {
        Console.WriteLine("stop\t{0}", reason);
    }

    private static bool CheckNegative(IntPtr window, Spike2Identity index, string label, int expectedCount, string reason)
    {
        var snapshot = Spike2Identity.Inspect(window, index);
        bool unknown = snapshot.Alias == "unknown" && snapshot.ThreadId == null;
        Console.WriteLine("negative\t{0}\t{1}\t{2}\t{3}", label, snapshot.CandidateCount, unknown ? "unknown" : "assigned", snapshot.Reason);
        return unknown && snapshot.CandidateCount == expectedCount && snapshot.Reason == reason;
    }

    [MTAThread]
    private static int Main(string[] args)
    {
        long leftNumber, rightNumber;
        if (args.Length != 3 || (args[0] != "discover" && args[0] != "switch" && args[0] != "restore" && args[0] != "negativecontrols") ||
            !long.TryParse(args[1], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out leftNumber) ||
            !long.TryParse(args[2], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out rightNumber) ||
            leftNumber == rightNumber) return 2;
        var left = new IntPtr(leftNumber);
        var right = new IntPtr(rightNumber);
        Spike2Identity index = null;
        bool touched = false;

        try
        {
            index = Spike2Identity.ReadIndex(Console.In);
            if (args[0] == "restore")
            {
                if (!Restore(left, right, index)) { Stop("restore-not-confirmed"); return 1; }
                Console.WriteLine("restored\tA\tB");
                return 0;
            }
            if (!ProbeTwentySwitches.AreSeparateWindows(left, right)) { Stop("window-layout-not-confirmed"); return 1; }
            ProbeTwentySwitches.CheckSyntheticRows(left);
            if (args[0] == "discover")
            {
                Spike2Identity.Describe(left, index);
                Spike2Identity.Describe(right, index);
            }
            var leftSnapshot = Match(left, index, "A");
            var rightSnapshot = Match(right, index, "B");
            if (leftSnapshot == null || rightSnapshot == null) { Stop("initial-exact-identities-not-confirmed"); return 1; }
            Console.WriteLine("preflight\tA\tB");
            if (args[0] == "discover") return 0;

            var leftState = new WindowBinding();
            var rightState = new WindowBinding();
            if (!leftState.Accept(leftState.Invalidate(), leftSnapshot.ThreadId, index.ExpectedThreadId("A")) ||
                !rightState.Accept(rightState.Invalidate(), rightSnapshot.ThreadId, index.ExpectedThreadId("B")))
            {
                Stop("initial-exact-ids-mismatch");
                return 1;
            }
            if (args[0] == "negativecontrols")
            {
                var missing = Spike2Identity.ReadIndex(Console.In);
                var ambiguous = Spike2Identity.ReadIndex(Console.In);
                leftState.Invalidate();
                bool zero = CheckNegative(left, missing, "zero", 0, "no-exact-reply");
                bool multiple = CheckNegative(left, ambiguous, "multiple", 2, "ambiguous-exact-replies");
                if (!zero || !multiple || !leftState.IsUnknown || Match(left, index, "A") == null || Match(right, index, "B") == null)
                {
                    Stop("negative-control-failed");
                    return 1;
                }
                Console.WriteLine("negative-controls-complete");
                return 0;
            }

            for (int step = 1; step <= 20; step++)
            {
                var before = step % 2 == 1 ? "A" : "B";
                var target = before == "A" ? "B" : "A";
                if (Match(left, index, before) == null || Match(right, index, "B") == null)
                {
                    Stop("before-switch-id-mismatch");
                    break;
                }
                int pending = leftState.Invalidate();
                if (!leftState.IsUnknown)
                {
                    Stop("old-reading-not-cleared");
                    break;
                }
                touched = true;
                ProbeTwentySwitches.OpenSyntheticRow(left, target);
                leftSnapshot = Match(left, index, target);
                rightSnapshot = Match(right, index, "B");
                if (leftSnapshot == null || rightSnapshot == null ||
                    !leftState.Accept(pending, leftSnapshot.ThreadId, index.ExpectedThreadId(target)) ||
                    !rightState.Accept(rightState.Generation, rightSnapshot.ThreadId, index.ExpectedThreadId("B")) ||
                    (leftSnapshot.ThreadId == rightSnapshot.ThreadId) != (target == "B"))
                {
                    Stop("after-switch-id-mismatch");
                    break;
                }
                Console.WriteLine("step\t{0}\t{1}\tB\t{2}\t{3}",
                    step, target, leftState.Generation, rightState.Generation);
                if (step == 20)
                {
                    Console.WriteLine("restored\tA\tB");
                    return 0;
                }
                Thread.Sleep(125);
            }
        }
        catch (Exception failure)
        {
            Stop(failure.GetType().Name);
        }
        if (touched)
        {
            try
            {
                if (Restore(left, right, index)) Console.WriteLine("restored\tA\tB");
                else Stop("restore-not-confirmed");
            }
            catch (Exception failure) { Stop("restore-" + failure.GetType().Name); }
        }
        return 1;
    }
}
