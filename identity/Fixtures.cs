using System;
using System.Collections.Generic;
using System.Linq;

namespace ContextViewer.Identity
{
    internal static class Fixtures
    {
        private const string A = "11111111-1111-4111-8111-111111111111";
        private const string B = "22222222-2222-4222-8222-222222222222";
        private const string P = "Each different source on the alpine plateau keeps a separate ledger and a dated observation of the eastern crossing.";
        private const string Q = "The river checkpoint preserves a second verifiable reference so an ambiguous first estimate cannot replace the original entry.";
        private const string R = "The archival marker in a western orchard is examined independently before the field register attributes a revision to its recorder.";
        private const string S = "Several inspectors return by the separate platform and verify that a new binding has preserved the correct session boundary.";

        private static SourceMessage Msg(string text, long turn = 0, string role = "assistant", bool completed = true)
        {
            return new SourceMessage { turn = turn, role = role, text = text, completed = completed };
        }

        private static SourceThread Thread(string id, params SourceMessage[] messages)
        {
            return new SourceThread { id = id, messages = messages };
        }

        private static VisiblePart Part(string text, bool whole = true, int block = 0, int message = 0, int turn = 0,
            string role = "assistant", bool linkLabels = false)
        {
            return new VisiblePart { Text = text, Role = role, Block = block, Message = message, Turn = turn,
                WholeMessage = whole, WholeBlock = true, AllowLinkLabels = linkLabels };
        }

        private static VisibleFrame Frame(params VisiblePart[] parts)
        {
            return new VisibleFrame { ScopeToken = "stable-fixture-window", RelativeOrderProven = true, Parts = parts };
        }

        private static VisibleFrame Viewport(params string[] parts)
        {
            return new VisibleFrame { ScopeToken = "stable-confirmed-viewport", ViewportFragments = true,
                RelativeOrderProven = true, Parts = parts.Select((text, index) => new VisiblePart { Block = index, Text = text }).ToArray() };
        }

        private static VisibleFrame ViewportLines(params string[] parts)
        {
            var frame = Viewport(parts);
            foreach (var part in frame.Parts) part.ViewportLine = true;
            return frame;
        }

        private static bool Bound(FingerprintIndex index, string id, string kind, params VisiblePart[] parts)
        {
            var found = index.Match(Frame(parts));
            return found.threadId == id && found.matchKind == kind;
        }

        internal static object Run(out bool passed)
        {
            var cases = new SortedDictionary<string, bool>();
            var unopened = new Request {
                op = "navHint", hwnd = "0x0", pid = 7, processStartFileTime = "1",
                windowGeneration = 2, bindingGeneration = 3
            };
            var serializer = new System.Web.Script.Serialization.JavaScriptSerializer();
            var navReply = serializer.Deserialize<Dictionary<string, object>>(serializer.Serialize(new IdentityService().Process(unopened)));
            cases["navigation-hint-without-index-echoes-request-and-never-binds"] =
                navReply.ContainsKey("op") && (string)navReply["op"] == "navHint" &&
                (string)navReply["hwnd"] == unopened.hwnd && (int)navReply["pid"] == unopened.pid &&
                (string)navReply["processStartFileTime"] == "1" && (int)navReply["windowGeneration"] == 2 &&
                (int)navReply["bindingGeneration"] == 3 && navReply["title"] == null && !navReply.ContainsKey("threadId");
            var selected = new Request {
                op = "probe", hwnd = "0xA", pid = 7, processStartFileTime = "1",
                windowGeneration = 2, bindingGeneration = 3, candidateThreadId = A, candidateTitle = "Archive search"
            };
            var navigation = new NavigationHint(selected, selected.candidateTitle);
            cases["candidate-full-title-is-required-before-and-after-body"] =
                navigation.AppliesTo(selected) && navigation.SameTitle("Archive search") &&
                !navigation.SameTitle("Archive") && !navigation.SameTitle("archive search") &&
                !navigation.SameTitle("") && !navigation.SameTitle(null) && !navigation.SameTitle("Archive search\n");
            selected.bindingGeneration--;
            cases["candidate-hint-cannot-cross-old-binding-generation"] = !navigation.AppliesTo(selected);
            selected.bindingGeneration++;
            selected.processStartFileTime = "2";
            cases["candidate-hint-cannot-cross-host-lifetimes"] = !navigation.AppliesTo(selected);
            var fake = serializer.Deserialize<Dictionary<string, object>>(serializer.Serialize(new IdentityService().Process(selected)));
            cases["candidate-request-with-a-made-up-hint-cannot-bind"] = (string)fake["reason"] == "navigation-unproven" && fake["threadId"] == null;
            var plain = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P)), Thread(B, Msg(Q)) });
            var candidate = new FingerprintIndex(7, true, new[] {
                Thread(A, Msg(P), Msg(Q, 1)), Thread(B, Msg(S), Msg(R, 1))
            });
            var expanded = new[] { Msg(R), Msg(S, 1) };
            FingerprintIndex firstProof;
            var expandedFrame = Viewport(R, S);
            var firstResult = candidate.MatchCandidate(expandedFrame, A, expanded, null, out firstProof);
            var continuing = new Request {
                op = "probe", hwnd = "0xA", pid = 7, processStartFileTime = "1",
                windowGeneration = 2, bindingGeneration = 3, candidateThreadId = A,
                candidateTitle = "Archive search", continueCandidate = true
            };
            var validatedNav = new NavigationHint(continuing, continuing.candidateTitle);
            using (var cache = new CandidateCache())
            {
                bool reused = firstResult.threadId == A && firstProof != null;
                for (int i = 0; i < 100 && reused; i++) {
                    cache.Save(validatedNav, A, firstProof);
                    var current = cache.Take(continuing);
                    FingerprintIndex used;
                    reused = current != null && Object.ReferenceEquals(current.Fingerprints, firstProof) &&
                        candidate.MatchCandidate(expandedFrame, A, null, current.Fingerprints, out used).threadId == A &&
                        Object.ReferenceEquals(used, firstProof) && cache.Take(continuing) == null;
                }
                cases["candidate-100-consecutive-confirmations-reuse-one-fingerprint-index"] = reused;
                cache.Save(validatedNav, A, firstProof);
                continuing.candidateTitle = "Another archive";
                cases["candidate-changed-title-consumes-and-rejects-continuation"] = cache.Take(continuing) == null;
                continuing.candidateTitle = "Archive search";
                cases["candidate-rejected-continuation-cannot-be-replayed"] = cache.Take(continuing) == null;
                cache.Save(validatedNav, A, firstProof);
                cache.Clear();
                cases["candidate-clearing-navigation-releases-extension"] = cache.Take(continuing) == null;
                cache.Save(validatedNav, A, firstProof);
                cache.InvalidateChangedSource(new[] { Thread(B, Msg(Q)) }, null);
                cases["candidate-updating-peer-preserves-extension-for-revalidation"] = cache.Take(continuing) != null;
                cache.Save(validatedNav, A, firstProof);
                cache.InvalidateChangedSource(new[] { Thread(A, Msg(Q)) }, null);
                cases["candidate-replacing-target-releases-extension"] = cache.Take(continuing) == null;
                cache.Save(validatedNav, A, firstProof);
                cache.InvalidateChangedSource(null, new[] { A });
                cases["candidate-removing-target-releases-extension"] = cache.Take(continuing) == null;
                cache.Save(validatedNav, A, firstProof);
                continuing.bindingGeneration++;
                cases["candidate-continuation-cannot-cross-new-generation"] = cache.Take(continuing) == null;
                continuing.bindingGeneration--;
            }
            using (var idle = new CandidateCache(10))
            {
                idle.Save(validatedNav, A, firstProof);
                System.Threading.Thread.Sleep(25);
                cases["candidate-idle-expiry-requires-fresh-navigation"] = idle.Take(continuing) == null;
            }
            using (var fresh = new IdentityService())
            {
                var expired = serializer.Deserialize<Dictionary<string, object>>(serializer.Serialize(fresh.Process(continuing)));
                cases["candidate-expired-protocol-refuses-to-display"] = (string)expired["reason"] == "navigation-unproven" &&
                    expired["threadId"] == null && (bool)expired["extended"] == false;
            }
            FingerprintIndex ordinaryProof;
            cases["candidate-releases-extension-on-ordinary-match"] =
                candidate.MatchCandidate(Viewport(P, Q), A, null, firstProof, out ordinaryProof).threadId == A && ordinaryProof == null;
            var changedPeers = new FingerprintIndex(8, true, new[] {
                Thread(A, Msg(R), Msg(S, 1)), Thread(B, Msg(R), Msg(S, 1))
            });
            cases["candidate-continuation-rechecks-all-current-peers"] =
                changedPeers.MatchCandidate(expandedFrame, A, null, firstProof, out ordinaryProof).candidateCount == 2 && ordinaryProof == null;
            cases["candidate-old-viewport-not-in-active-tail"] = candidate.Match(Viewport(R, S)).reason == "no-match" &&
                candidate.MatchCandidate(Viewport(R, S), A, expanded).threadId == A;
            var peerOnly = new FingerprintIndex(4, true, new[] { Thread(B, Msg(S), Msg(R, 1)) });
            cases["candidate-absent-from-tail-index-joins-only-for-current-match"] =
                peerOnly.MatchCandidate(Viewport(R, S), A, expanded).threadId == A && peerOnly.ThreadCount == 1 &&
                peerOnly.Pin("codex://threads/" + A).threadId == null;
            cases["candidate-incomplete-peer-coverage-cannot-bind"] =
                new FingerprintIndex(1, false, new SourceThread[0]).MatchCandidate(Viewport(R, S), A, expanded).reason == "index-coverage-incomplete";
            cases["candidate-ordinary-proof-needs-no-extra-source"] =
                candidate.MatchCandidate(Viewport(P, Q), A, null).threadId == A;
            cases["candidate-conflicting-body-cannot-be-overruled"] =
                candidate.MatchCandidate(Viewport(S, R), A, new[] { Msg(S), Msg(R, 1) }).reason == "candidate-body-mismatch" &&
                candidate.MatchCandidate(Viewport(S, R), A, null).threadId == null;
            var duplicate = new FingerprintIndex(3, true, new[] {
                Thread(A, Msg(P), Msg(Q, 1)), Thread(B, Msg(P), Msg(Q, 1))
            });
            cases["candidate-peer-collision-remains-ambiguous"] =
                duplicate.MatchCandidate(Viewport(P, Q), A, expanded).candidateCount == 2;
            cases["candidate-overlay-is-scoped-to-one-proof"] =
                candidate.Match(Viewport(R, S)).reason == "no-match" && candidate.Match(Viewport(P, Q)).threadId == A &&
                candidate.Match(Viewport(S, R)).threadId == B && candidate.Generation == 7 && candidate.CoverageComplete && candidate.ThreadCount == 2;
            cases["candidate-no-visible-body-or-repeats-cannot-bind"] =
                candidate.MatchCandidate(null, A, expanded).threadId == null &&
                candidate.MatchCandidate(Viewport(R, R), A, expanded).threadId == null;
            cases["candidate-exact-nonviewport-cannot-use-extended-messages"] =
                candidate.MatchCandidate(Frame(Part(R + S)), A, new[] { Msg(R + S) }).threadId == null;
            cases["candidate-out-of-order-or-oversized-extension-rejected"] =
                candidate.MatchCandidate(Viewport(R, S), A, new[] { Msg(R, 2), Msg(S, 1) }).threadId == null &&
                peerOnly.MatchCandidate(Viewport(P, Q), A, new[] { Msg(Q), Msg(P, 1) }).threadId == null &&
                candidate.MatchCandidate(Viewport(R, S), A, new[] { Msg(new string('测', 16385)), Msg(R), Msg(S) }).threadId == null &&
                candidate.MatchCandidate(Viewport(R, S), A, Enumerable.Repeat(Msg(R + S), 129).ToArray()).threadId == null;
            cases["complete-exact"] = Bound(plain, A, "exact", Part(P));
            cases["role-mismatch"] = plain.Match(Frame(Part(P, role: "user"))).status == "unknown";
            cases["fixture-2-window-provenance"] = Bound(plain, A, "exact", Part(P)) && Bound(plain, B, "exact", Part(Q));
            cases["incomplete-index-fails-closed"] = new FingerprintIndex(1, false, new[] { Thread(A, Msg(P)) })
                .Match(Frame(Part(P))).reason == "index-coverage-incomplete";
            cases["incomplete-output-never-admitted"] = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P, completed: false)) })
                .Match(Frame(Part(P))).status == "unknown";
            cases["short-marker-is-insufficient"] = new FingerprintIndex(1, true, new[] { Thread(A, Msg("SHORT-TEST-MARKER")) })
                .Match(Frame(Part("SHORT-TEST-MARKER"))).status == "unknown";

            var markdown = P + "\n\n- one item\n- two item\n\n| A | B |\n|---|---|\n| x | y |\n\n" + Q +
                "\n\n```text\n    indented recording stays unchanged\n```\n\n> " + R + "\n\n" + S;
            var longIndex = new FingerprintIndex(1, true, new[] { Thread(A, Msg(markdown)), Thread(B, Msg(P + "\n\n" + R)) });
            cases["long-markdown-exact"] = Bound(longIndex, A, "exact", Part(markdown));
            cases["markdown-blocks-retain-mixed-structure"] = FingerprintIndex.Blocks(markdown).Count == 7;
            cases["newline-rendering-retains-order"] = Bound(longIndex, A, "exact", Part(markdown.Replace("\n", "\r\n")));
            cases["partially-rendered-ordered-segments"] = Bound(longIndex, A, "segments", Part(P, false, 0), Part(Q, false, 3));
            cases["partial-prefix-not-admitted"] = longIndex.Match(Frame(Part(P.Substring(0, 55), false, 0), Part(Q, false, 3))).status == "unknown";
            cases["one-block-alone-is-insufficient"] = longIndex.Match(Frame(Part(Q, false, 3))).status == "unknown";
            cases["wrong-block-offset"] = longIndex.Match(Frame(Part(P, false, 0), Part(Q, false, 2))).status == "unknown";
            cases["out-of-order-blocks"] = longIndex.Match(Frame(Part(Q, false, 3), Part(P, false, 0))).status == "unknown";
            cases["code-indent-preserved"] = longIndex.Match(Frame(Part(markdown.Replace("    indented", " indented")))).status == "unknown";
            var collided = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P)), Thread(B, Msg(P)) });
            cases["exact-collision"] = collided.Match(Frame(Part(P))).candidateCount == 2;
            var labels = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P + " [map](https://example.test/a)")), Thread(B, Msg(P + " map")) });
            cases["rendered-label-collision-overrides-exact"] = labels.Match(Frame(Part(P + " map", linkLabels: true))).candidateCount == 2;
            cases["unverified-rendering-cannot-hide-collision"] = labels.Match(Frame(Part(P + " map"))).candidateCount == 2;
            var linkOnly = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P + " [map](https://example.test/a)")) });
            cases["unverified-projection-cannot-bind-alone"] = linkOnly.Match(Frame(Part(P + " map"))).reason == "rendering-projection-unverified";

            var rounds = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P, 100, "user"), Msg(Q, 100), Msg(R, 102)),
                Thread(B, Msg(P, 15, "user"), Msg(Q, 15), Msg(R, 16)) });
            cases["relative-turn-and-message-order"] = Bound(rounds, A, "segments", Part(P, role: "user"), Part(R, message: 2, turn: 2));
            var now = Frame(Part(P));
            cases["two-stable-samples"] = FingerprintIndex.Stable(now, Frame(Part(P))) && !FingerprintIndex.Stable(now, Frame(Part(Q)));
            var later = Frame(Part(P));
            later.ScopeToken = "new-window-lifetime";
            cases["view-generation-changed"] = !FingerprintIndex.Stable(now, later);
            var gate = new GenerationGate();
            cases["late-binding-generation-and-other-window"] = gate.Accept(new IntPtr(1), 1, 4) &&
                gate.Accept(new IntPtr(2), 1, 1) && !gate.Accept(new IntPtr(1), 1, 3) && gate.Accept(new IntPtr(2), 1, 1) &&
                gate.Accept(new IntPtr(1), 2, 1) && !gate.Accept(new IntPtr(1), 1, 5);

            cases["official-pin"] = plain.Pin("codex://threads/" + A).status == "fixed";
            cases["reject-pin-suffix-or-bare-id"] = plain.Pin("codex://threads/" + A + "?x=1").status == "unknown" && plain.Pin(A).status == "unknown";
            var append = Thread(A, Msg(Q, 1));
            append.replace = false;
            var delta = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P)), Thread(B, Msg(R)) });
            delta.Apply(2, true, new[] { append }, new[] { B });
            cases["delta-append-with-old-body-and-removal"] = Bound(delta, A, "segments", Part(P), Part(Q, message: 1, turn: 1)) &&
                delta.Pin("codex://threads/" + B).status == "unknown";
            delta.Apply(3, true, new[] { Thread(A, Msg(S, 0)) }, null);
            cases["delta-replacement-resets-message-generation"] = delta.Match(Frame(Part(P))).status == "unknown" && Bound(delta, A, "exact", Part(S));
            try { delta.Apply(3, false, new SourceThread[0], new[] { A }); }
            catch (ArgumentException) { }
            cases["stale-delta-is-atomic"] = delta.Generation == 3 && delta.CoverageComplete && Bound(delta, A, "exact", Part(S));

            var viewport = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg("## " + P + "\n\n> **" + Q + "**", 1, "user"), Msg(R + "\n\n" + S, 2)),
                Thread(B, Msg(Q + "\n\n" + P, 1), Msg(S + "\n\n" + R, 2, "user"))
            });
            cases["viewport-role-free-markdown-in-source-order"] = viewport.Match(Viewport(P, Q, R)).threadId == A &&
                viewport.Match(Viewport(Q, P, R)).threadId == B;
            cases["viewport-clipped-with-aligned-interior"] = viewport.Match(Viewport(P.Substring(9, 53), Q.Substring(19, 56))).threadId == A;
            cases["viewport-all-substantive-parts-must-agree"] = viewport.Match(Viewport(P, Q, R, "This substantive third observation belongs to neither chat and breaks the evidence.")).reason == "no-match";
            cases["viewport-two-non-overlapping-portions-from-one-source-line"] = viewport.Match(Viewport(P.Substring(1, 48), P.Substring(58, 50), Q)).threadId == A;
            cases["viewport-overlapping-source-spans-cannot-be-reused"] = viewport.Match(Viewport(P.Substring(5, 64), P.Substring(33, 53))).reason == "no-match";
            cases["viewport-one-fragment-or-repeat-cannot-bind"] = viewport.Match(Viewport(P)).reason == "insufficient-evidence" &&
                viewport.Match(Viewport(Q, Q)).reason == "insufficient-evidence";
            cases["viewport-common-labels-and-short-text-filtered"] = viewport.Match(Viewport(P, "Copy", "Show previous messages", "和 Codex 一起工作", Q)).threadId == A;
            cases["viewport-filtered-labels-do-not-count-as-a-second-fragment"] = viewport.Match(Viewport(P, "Show previous messages")).reason == "insufficient-evidence";
            cases["viewport-link-and-inline-markup-are-projected"] = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(P + " [reference map](https://example.test/a)\n\n- `" + Q + "`")) })
                .Match(Viewport(P + " reference map", Q)).threadId == A;
            const string linkSentence = "资料更新后可以查看交接记录中的归档说明，再根据下一班次安排复查。";
            const string linkLabel = "交接记录中的归档说明";
            string fileSource = linkSentence.Replace(linkLabel, "[" + linkLabel + "](<docs/shift notes/guide.md>)");
            string threadSource = linkSentence.Replace(linkLabel, "[" + linkLabel + "](codex://review?item=sample)");
            var fileLinks = new FingerprintIndex(1, true, new[] { Thread(A, Msg(fileSource + "\n" + Q)) });
            cases["viewport-file-link-label-in-rendered-chinese-sentence"] = fileLinks.Match(Viewport(linkSentence, Q)).threadId == A;
            cases["viewport-file-link-still-requires-visible-order"] = fileLinks.Match(Viewport(Q, linkSentence)).status == "unknown";
            var sharedLinkLabels = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(fileSource + "\n" + Q)), Thread(B, Msg(threadSource + "\n" + Q))
            });
            cases["viewport-link-destination-cannot-disambiguate-identical-body"] =
                sharedLinkLabels.Match(Viewport(linkSentence, Q)).candidateCount == 2;
            cases["viewport-normalized-role-free-collision-closes-binding"] = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(P + "\n\n" + Q)), Thread(B, Msg("**" + P + "**\n\n> " + Q, 0, "user")) })
                .Match(Viewport(P, Q)).candidateCount == 2;
            const string shortLine = "Distinct harbour & customs map";
            cases["viewport-escaped-markup-cannot-hide-short-visual-collision"] = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg("\\*\\*Distinct harbour &amp; customs map\\*\\*\n\n" + Q)), Thread(B, Msg(shortLine + "\n\n" + Q)) })
                .Match(Viewport("**" + shortLine + "**", Q)).candidateCount == 2;
            cases["viewport-unverified-raw-order-cannot-bind"] = viewport.Match(new VisibleFrame {
                ScopeToken = "fixture", ViewportFragments = true, Parts = Viewport(P, Q).Parts }).reason == "viewport-order-not-proven";
            var reordered = Viewport(P, Q);
            reordered.Parts[1].Block = 0;
            cases["viewport-repeated-range-order-cannot-bind"] = viewport.Match(reordered).reason == "viewport-boundary-not-proven";
            cases["viewport-mode-and-snapshot-stability"] = FingerprintIndex.Stable(Viewport(P, Q), Viewport(P, Q)) &&
                !FingerprintIndex.Stable(Viewport(P, Q), Viewport(P, R)) && !FingerprintIndex.Stable(Viewport(P, Q), Frame(Viewport(P, Q).Parts));
            var incomplete = new FingerprintIndex(1, false, new[] { Thread(A, Msg(P + "\n\n" + Q)), Thread(B, Msg(R, completed: false)) });
            cases["viewport-incomplete-catalog-cannot-bind"] = incomplete.Match(Viewport(P, Q)).reason == "index-coverage-incomplete";
            var appendViewport = Thread(A, Msg(Q, 1));
            appendViewport.replace = false;
            var viewportDelta = new FingerprintIndex(1, true, new[] { Thread(A, Msg(P)), Thread(B, Msg(R)) });
            viewportDelta.Apply(2, true, new[] { appendViewport }, new [] { B });
            cases["viewport-ordered-incremental-postings"] = viewportDelta.Match(Viewport(P, Q)).threadId == A;
            viewportDelta.Apply(3, true, new[] { Thread(A, Msg(R + "\n\n" + S)) }, null);
            cases["viewport-replacement-removes-old-postings"] = viewportDelta.Match(Viewport(P, Q)).reason == "no-match" &&
                viewportDelta.Match(Viewport(R, S)).threadId == A;
            var active = new FingerprintIndex(1, false, new[] { Thread(A, Msg(P), Msg(Q, 1)) }, true);
            cases["live-active-before-ready-fails-closed"] = active.Match(Viewport(P, Q)).reason == "index-coverage-incomplete";
            active.Apply(2, true, new SourceThread[0], null);
            cases["live-unique-before-history-finished"] = active.Match(Viewport(P, Q)).threadId == A;
            active.Apply(3, true, new[] { Thread(B, Msg(P), Msg(Q, 1)) }, null);
            var historyCollision = active.Match(Viewport(P, Q));
            cases["live-history-collision-immediately-withdraws"] = historyCollision.status == "unknown" && historyCollision.candidateCount == 2;

            string shortFirst = P.Substring(11, 27).Trim();
            string shortSecond = Q.Substring(9, 29).Trim();
            cases["viewport-proven-physical-lines-under-35-bind"] = viewport.Match(ViewportLines(shortFirst, shortSecond)).threadId == A;
            const string runOne = "Arrival notice for north pier";
            const string runTwo = "航班已到达，请带上证件前往候车区等候接驳班车";
            var formattedRun = "**" + runOne + "** " + runTwo + " `port-east`";
            var inlineIndex = new FingerprintIndex(1, true, new[] { Thread(A, Msg(formattedRun)) });
            cases["viewport-complete-rendered-markdown-runs"] = inlineIndex.Match(Viewport(runOne, runTwo)).threadId == A;
            cases["viewport-partial-markdown-run-stays-unproven"] =
                inlineIndex.Match(Viewport(runOne.Substring(4), runTwo)).reason == "viewport-slice-unproven";
            cases["viewport-plain-long-source-can-collide-with-markdown-runs"] = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(formattedRun)), Thread(B, Msg("Earlier note: " + runOne + " / " + runTwo + " remains valid."))
            }).Match(Viewport(runOne, runTwo)).candidateCount == 2;
            cases["viewport-literal-fenced-markdown-cannot-prove-a-short-run"] =
                new FingerprintIndex(1, true, new[] { Thread(A, Msg("```txt\n" + formattedRun + "\n```")) })
                .Match(Viewport(runOne, runTwo)).reason == "viewport-slice-unproven";
            cases["viewport-long-fence-does-not-close-on-inner-short-fence"] =
                new FingerprintIndex(1, true, new[] { Thread(A, Msg("````md\n```\n" + formattedRun + "\n````")) })
                .Match(Viewport(runOne, runTwo)).reason == "viewport-slice-unproven";
            cases["viewport-indented-code-does-not-prove-rendered-runs"] =
                new FingerprintIndex(1, true, new[] { Thread(A, Msg("    " + formattedRun)) })
                .Match(Viewport(runOne, runTwo)).reason == "viewport-slice-unproven";
            cases["viewport-escaped-markup-does-not-prove-rendered-runs"] =
                new FingerprintIndex(1, true, new[] { Thread(A, Msg(formattedRun.Replace("*", "\\*"))) })
                .Match(Viewport(runOne, runTwo)).reason == "viewport-slice-unproven";
            var mixedViewport = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(P), Msg(Q), Msg(R)), Thread(B, Msg(P), Msg(Q), Msg(S))
            });
            var mixed = Viewport(P, shortSecond, R);
            cases["viewport-independent-strong-lines-with-compatible-short-slice"] = mixedViewport.Match(mixed).threadId == A;
            cases["viewport-contradictory-short-slice-still-rejects"] =
                mixedViewport.Match(Viewport(P, S.Substring(9, 28), R)).reason == "no-match";
            var weakDiscriminator = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(P), Msg(Q), Msg(R)), Thread(B, Msg(P), Msg(S), Msg(R))
            });
            cases["viewport-unproven-slice-cannot-break-a-strong-collision"] =
                weakDiscriminator.Match(mixed).reason == "viewport-slice-unproven";
            cases["viewport-one-repeated-strong-reading-is-not-two-proofs"] = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(P), Msg(Q), Msg(P))
            }).Match(Viewport(P, shortSecond, P)).reason == "viewport-slice-unproven";
            cases["viewport-unproven-short-slices-cannot-bind"] = viewport.Match(Viewport(shortFirst, shortSecond)).reason == "viewport-slice-unproven";
            cases["viewport-physical-lines-with-source-overlap-cannot-bind"] = viewport.Match(ViewportLines(P.Substring(6, 28), P.Substring(20, 29))).reason == "no-match";
            cases["viewport-short-line-must-verify-both-clipped-edges"] = viewport.Match(ViewportLines("Z" + shortFirst.Substring(1), shortSecond)).reason == "no-match" &&
                viewport.Match(ViewportLines(shortFirst, shortSecond.Substring(0, shortSecond.Length - 1) + "Z")).reason == "no-match";
            cases["viewport-checks-complete-character-interval"] = viewport.Match(Viewport("Z" + P.Substring(9, 53), Q.Substring(19, 56))).reason == "no-match";
            cases["viewport-short-unverified-slice-cannot-hide-collision"] = new FingerprintIndex(1, true, new[] {
                Thread(A, Msg(P + "\n\n" + Q)), Thread(B, Msg(shortFirst + "\n\n" + Q)) })
                .Match(Viewport(shortFirst, Q)).candidateCount == 2;
            cases["viewport-physical-line-proof-must-be-stable"] = !FingerprintIndex.Stable(Viewport(shortFirst, shortSecond), ViewportLines(shortFirst, shortSecond));
            passed = cases.Values.All(value => value);
            return new { scope = "deterministic-fixture", count = cases.Count, passed, cases };
        }
    }
}
