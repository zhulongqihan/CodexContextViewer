using System;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;

namespace ContextViewer.Identity
{
    internal static class UiaTranscript
    {
        private const int PartCount = 7;
        private const int PartCapacity = 4097;
        private const string NativeLibrary = "ContextViewer.Identity.Native.dll";

        [DllImport(NativeLibrary, CallingConvention = CallingConvention.Cdecl,
            CharSet = CharSet.Unicode, ExactSpelling = true)]
        [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32)]
        private static extern int ccv_read_visible_v2(IntPtr window, uint pid, int budgetMs,
            [Out] char[] output, [Out] int[] lengths, out int count, out ulong token, out uint lineMask, [In, Out] int[] stats);

        [DllImport(NativeLibrary, CallingConvention = CallingConvention.Cdecl,
            CharSet = CharSet.Unicode, ExactSpelling = true)]
        [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32)]
        private static extern int ccv_read_chat_title_v1(IntPtr window, uint pid, int budgetMs,
            [Out] char[] output, int capacity);

        [DllImport(NativeLibrary, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
        [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32)]
        private static extern void ccv_close_uia();

        private static bool nativeUsed;

        internal static bool ValidTitle(string value)
        {
            return !String.IsNullOrWhiteSpace(value) && value.Length <= 512 && !value.Any(Char.IsControl);
        }

        internal static string ReadTitle(HostWindow host, Stopwatch elapsed, int budgetMs)
        {
            var remaining = budgetMs - elapsed.ElapsedMilliseconds;
            if (remaining <= 0) return null;
            var text = new char[513];
            try
            {
                int status = ccv_read_chat_title_v1(host.Handle, host.ProcessId, (int)remaining, text, text.Length);
                nativeUsed = true;
                if (status != 1 || elapsed.ElapsedMilliseconds > budgetMs) return null;
                int length = Array.IndexOf(text, '\0');
                if (length <= 0) return null;
                var title = new string(text, 0, length);
                return ValidTitle(title) ? title : null;
            }
            catch (DllNotFoundException) { return null; }
            catch (EntryPointNotFoundException) { return null; }
            finally { Array.Clear(text, 0, text.Length); }
        }

        internal static VisibleFrame Read(HostWindow host, Stopwatch elapsed, int budgetMs, out string reason, int[] stats = null)
        {
            var remaining = budgetMs - elapsed.ElapsedMilliseconds;
            if (remaining <= 0) throw new TimeoutException();
            var text = new char[PartCount * PartCapacity];
            var lengths = new int[PartCount];
            try
            {
                int parts;
                ulong token;
                uint lineMask;
                int code = ccv_read_visible_v2(host.Handle, host.ProcessId, (int)remaining, text, lengths, out parts, out token, out lineMask, stats ?? new int[7]);
                nativeUsed = true;
                if (code == 8 || elapsed.ElapsedMilliseconds > budgetMs) throw new TimeoutException();
                reason = Reason(code);
                if (code != 0 || parts < 2 || parts > PartCount) return null;
                var fragments = new VisiblePart[parts];
                for (int i = 0; i < parts; i++)
                {
                    if (lengths[i] < 20 || lengths[i] >= PartCapacity)
                    {
                        reason = "uia-native-invalid-fragment";
                        return null;
                    }
                    fragments[i] = new VisiblePart {
                        Text = new string(text, i * PartCapacity, lengths[i]),
                        Block = i,
                        ViewportLine = (lineMask & (1U << i)) != 0
                    };
                }
                return new VisibleFrame {
                    ScopeToken = host.Handle.ToInt64().ToString("X", CultureInfo.InvariantCulture) + ":" + token.ToString("X", CultureInfo.InvariantCulture),
                    RelativeOrderProven = true,
                    ViewportFragments = true,
                    Parts = fragments
                };
            }
            catch (DllNotFoundException)
            {
                reason = "uia-native-client-unavailable";
                return null;
            }
            catch (EntryPointNotFoundException)
            {
                reason = "uia-native-client-unavailable";
                return null;
            }
            finally { Array.Clear(text, 0, text.Length); }
        }

        private static string Reason(int code)
        {
            switch (code)
            {
                case 0: return null;
                case 1: return "uia-native-client-unavailable";
                case 2: return "host-not-confirmed";
                case 3: return "uia-chat-viewport-unproven";
                case 4: return "uia-insufficient-visible-fragments";
                case 5: return "uia-text-provider-unavailable";
                case 6: return "uia-chat-viewport-changed";
                case 7: return "uia-visible-range-order-unproven";
                default: return "uia-native-invalid-result";
            }
        }

        internal static object DescribeSynthetic(IntPtr handle, string marker)
        {
            return SampleSynthetic(handle, marker);
        }

        internal static object SampleSynthetic(IntPtr handle, string marker)
        {
            var host = HostWindow.Inspect(handle);
            if (host == null) return new { stable = false, reason = "host-not-confirmed", count = 0 };
            var elapsed = Stopwatch.StartNew();
            double firstMs = 0, secondMs = 0;
            var steps = new int[7];
            try
            {
                string reason;
                var first = Read(host, elapsed, 400, out reason, steps);
                firstMs = elapsed.Elapsed.TotalMilliseconds;
                if (first == null) return new { stable = false, reason, count = 0, firstMs, secondMs, steps };
                var second = Read(host, elapsed, 400, out reason);
                secondMs = elapsed.Elapsed.TotalMilliseconds - firstMs;
                if (second == null || !FingerprintIndex.Stable(first, second) || !host.IsCurrent())
                    return new { stable = false, reason = reason ?? "unstable-snapshot", count = 0, firstMs, secondMs };
                return new { stable = true, reason = "native-visible-ranges", count = second.Parts.Length,
                    markerParts = second.Parts.Count(part => part.Text.IndexOf(marker, StringComparison.Ordinal) >= 0),
                    charCounts = second.Parts.Select(part => part.Text.Length).ToArray(),
                    lineParts = second.Parts.Count(part => part.ViewportLine), firstMs, secondMs, steps };
            }
            catch (TimeoutException)
            {
                return new { stable = false, reason = "uia-budget-exceeded", count = 0, firstMs, secondMs,
                    elapsedMs = elapsed.Elapsed.TotalMilliseconds };
            }
        }

        internal static void Close()
        {
            if (nativeUsed) ccv_close_uia();
        }
    }
}
