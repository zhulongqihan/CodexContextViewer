using System;
using System.Collections.Generic;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace ContextViewer.Identity
{
    internal static class ViewportText
    {
        internal const int MinimumLength = 20;
        internal const int AnchorLength = 5;
        internal const int AnchorStride = 16;
        internal const int MinimumUnmarkedSliceLength = 35;
        internal const int MaxFragmentLength = 4096;
        internal const string ExactPrefix = "viewport/exact/";
        internal const string WindowPrefix = "viewport/anchor/";

        private static readonly Regex Prefix = new Regex(@"^(?:#{1,6}\s+|>\s*|[-+*•]\s+|\d+[.)]\s+)", RegexOptions.CultureInvariant);
        // The viewport exposes only the label, including for repository files and
        // Codex links. Neither a scheme nor its destination identifies the chat.
        private static readonly Regex Link = new Regex(@"!?\[([^\[\]\r\n]+)\]\((?:<[^<>\r\n]+>|(?:[^\s()<>]|\([^\s()<>]*\))+)\)", RegexOptions.CultureInvariant);
        private static readonly Regex Emphasis = new Regex(@"(\*{1,3}|_{1,3}|~{2})(?=\S)(.+?)(?<=\S)\1", RegexOptions.CultureInvariant);
        private static readonly Regex Escapes = new Regex(@"\\([\p{P}\p{S}])", RegexOptions.CultureInvariant);
        private static readonly Regex Rule = new Regex(@"^(?:[-:*_\s|])+$", RegexOptions.CultureInvariant);
        private static readonly HashSet<string> UiLabels = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "copy", "copy response", "copy reply", "copy code", "read aloud", "read response aloud", "thumbs up", "thumbs down",
            "show more", "show less", "view details", "worked for", "new thread", "open in editor", "scroll to bottom",
            "message codex", "send message", "stop generating", "chat with codex", "start a new thread", "show previous messages",
            "复制", "复制回复", "复制代码", "朗读", "朗读回复", "点赞", "点踩", "显示更多", "展开显示", "滚动到底部", "和 Codex 一起工作",
            "複製", "複製回覆", "複製程式碼", "朗讀", "顯示更多", "捲動到底部", "開始新對話"
        };

        // Only paired, unambiguous inline styles are admitted. Verify that all
        // resulting runs exactly reconstruct the ordinary projected source line.
        private static readonly Regex InlineStyle = new Regex(@"\*\*(?<body>[^*]+?)\*\*|`(?<body>[^`]+?)`", RegexOptions.CultureInvariant);
        private static readonly char[] OtherMarkup = { '*', '`', '_', '[', ']', '~', '<', '>' };

        private static void InlineSpans(string raw, string rendered, int start, Action<int, int> report)
        {
            if (raw.IndexOf('\\') >= 0 || (raw.IndexOf("**", StringComparison.Ordinal) < 0 && raw.IndexOf('`') < 0)) return;
            var runs = new List<string>();
            int previous = 0;
            foreach (Match mark in InlineStyle.Matches(raw))
            {
                runs.Add(raw.Substring(previous, mark.Index - previous));
                runs.Add(mark.Groups["body"].Value);
                previous = mark.Index + mark.Length;
            }
            if (runs.Count == 0) return;
            runs.Add(raw.Substring(previous));
            var spans = new List<Tuple<int, int>>();
            int position = 0;
            foreach (var run in runs)
            {
                if (run.IndexOfAny(OtherMarkup) >= 0) return;
                var value = Regex.Replace(run.Trim(), @"\s+", " ");
                if (value.Length == 0) continue;
                if (position < rendered.Length && rendered[position] == ' ') position++;
                if (position + value.Length > rendered.Length ||
                    String.CompareOrdinal(rendered, position, value, 0, value.Length) != 0) return;
                if (IsEvidence(value)) spans.Add(Tuple.Create(start + position, value.Length));
                position += value.Length;
            }
            if (position == rendered.Length)
                foreach (var span in spans) report(span.Item1, span.Item2);
        }

        internal static string Project(string text, Action<int, int> lineSpan = null, Action<int, int> inlineSpan = null)
        {
            var result = new StringBuilder();
            // A partial Markdown parser cannot prove block structure inside fenced
            // examples or HTML blocks. In those messages retain ordinary proofs.
            bool simpleBlock = inlineSpan != null && !text.Contains("```") && !text.Contains("~~~") && !text.Contains("<");
            foreach (var source in text.Split(new[] { '\r', '\n', '\u2028', '\u2029' }, StringSplitOptions.RemoveEmptyEntries))
            {
                // Treat a delimiter that's visibly literal as another rendering
                // collision with its styled form, even for a short exact line.
                var line = Escapes.Replace(WebUtility.HtmlDecode(source), "$1").Trim();
                if (line.Length == 0 || line.StartsWith("```", StringComparison.Ordinal) ||
                    line.StartsWith("~~~", StringComparison.Ordinal) || Rule.IsMatch(line)) continue;
                while (Prefix.IsMatch(line)) line = Prefix.Replace(line, "", 1).TrimStart();
                var raw = line;
                line = Link.Replace(line, "$1");
                line = Emphasis.Replace(line, "$2");
                line = line.Replace("`", "").Replace('|', ' ');
                var start = result.Length;
                if (start != 0) result.Append(' ');
                var body = result.Length;
                var pendingSpace = false;
                foreach (var character in line)
                {
                    if (Char.IsWhiteSpace(character) || character == '\ufffc')
                    {
                        pendingSpace = result.Length > body;
                        continue;
                    }
                    if (pendingSpace) result.Append(' ');
                    result.Append(character);
                    pendingSpace = false;
                }
                if (result.Length == body) result.Length = start;
                else
                {
                    if (lineSpan != null) lineSpan(body, result.Length - body);
                    if (simpleBlock && !Char.IsWhiteSpace(source[0]) && source[0] != '>' &&
                        source.IndexOf('\\') < 0 && source.IndexOf('&') < 0 && (raw.Contains("**") || raw.Contains("`")))
                        InlineSpans(raw, result.ToString(body, result.Length - body), body, inlineSpan);
                }
            }
            return result.ToString();
        }

        internal static bool IsEvidence(string text)
        {
            if (text.Length < MinimumLength || text.Length > MaxFragmentLength || UiLabels.Contains(text)) return false;
            int letters = 0;
            var distinct = new HashSet<char>();
            foreach (var character in text)
            {
                if (!Char.IsLetterOrDigit(character)) continue;
                letters++;
                distinct.Add(character);
            }
            return letters >= 14 && distinct.Count >= 7;
        }
    }

    // Position anchors only propose possible intervals. Each accepted interval is
    // checked over every UTF-16 code unit against private, positional fingerprints.
    internal sealed class ViewportTextProof
    {
        private const int Units = 8;
        private const int SaltBytes = 16;
        private static readonly byte[] Salt = NewSalt();

        internal struct Fingerprint
        {
            public ulong Low;
            public ulong High;
        }

        private readonly Fingerprint[] windows;
        private readonly HashSet<long> inlineSpans;
        internal int Length { get; private set; }

        internal ViewportTextProof(HashAlgorithm hash, string text, HashSet<long> inlineSpans)
        {
            Length = text.Length;
            this.inlineSpans = inlineSpans.Count == 0 ? null : inlineSpans;
            var buffer = NewBuffer();
            windows = new Fingerprint[Length - Units + 1];
            for (int offset = 0; offset < windows.Length; offset++)
                windows[offset] = Compute(hash, buffer, text, offset);
        }

        internal static Fingerprint[] BuildChecks(HashAlgorithm hash, string text)
        {
            var buffer = NewBuffer();
            var checks = new Fingerprint[(text.Length + Units - 1) / Units];
            for (int i = 0; i < checks.Length; i++)
                checks[i] = Compute(hash, buffer, text, CheckOffset(i, text.Length));
            return checks;
        }

        internal bool IsInlineSpan(int start, int length)
        {
            return inlineSpans != null && inlineSpans.Contains(((long)start << 32) | (uint)length);
        }

        internal bool Matches(int start, int length, Fingerprint[] checks)
        {
            if (start < 0 || start + length > Length) return false;
            for (int i = 0; i < checks.Length; i++)
            {
                var expected = windows[start + CheckOffset(i, length)];
                if (checks[i].Low != expected.Low || checks[i].High != expected.High) return false;
            }
            return true;
        }

        private static int CheckOffset(int index, int length)
        {
            // Overlap the last block as needed. Every character is tested.
            return Math.Min(index * Units, length - Units);
        }

        private static byte[] NewSalt()
        {
            var bytes = new byte[SaltBytes];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            return bytes;
        }

        private static byte[] NewBuffer()
        {
            var buffer = new byte[SaltBytes + Units * 2];
            Array.Copy(Salt, buffer, SaltBytes);
            return buffer;
        }

        private static Fingerprint Compute(HashAlgorithm hash, byte[] buffer, string text, int start)
        {
            for (int offset = 0; offset < Units; offset++)
            {
                char unit = text[start + offset];
                buffer[SaltBytes + offset * 2] = (byte)unit;
                buffer[SaltBytes + offset * 2 + 1] = (byte)(unit >> 8);
            }
            var digest = hash.ComputeHash(buffer);
            return new Fingerprint { Low = BitConverter.ToUInt64(digest, 0), High = BitConverter.ToUInt64(digest, 8) };
        }
    }
}
