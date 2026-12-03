import assert from "node:assert/strict";
import { barRoutes, orbitalRoutes, orbRunModel, readingModel } from "../../m1-view/surfaces.mjs";
import { connectionStatus } from "../../m1-view/connection.mjs";
import { quotaWindows } from "../../m1-view/quotas.mjs";

const now = Date.now();
const after = Math.floor(now / 1000) + 600;
const sampledAt = new Date(now - 1000).toISOString();
const week = { windowMinutes: 10080, usedPercent: 40, resetsAt: after };
const short = { windowMinutes: 300, usedPercent: 80, resetsAt: after - 200 };
const expired = { ...short, resetsAt: Math.floor(now / 1000) - 1 };
const quota = { windows: [week, short], sampledAt };

assert.equal(quotaWindows(quota, "auto", now)[0].remaining, 20);
assert.equal(quotaWindows(quota, "week", now)[0].remaining, 60);
assert.equal(quotaWindows({ ...quota, windows: [expired, week] }, "auto", now)[0].remaining, 60);
assert.equal(quotaWindows({ ...quota, windows: [expired, week] }, "short", now)[0].state, "stale");
assert.deepEqual(quotaWindows(quota, "both", now).map(window => window.cycle), ["short", "week"]);
assert.equal(quotaWindows({ ...quota, sampledAt: now - 16 * 60_000 }, "auto", now)[0].state, "stale");
assert.equal(quotaWindows({ windows: [short] }, "auto", now)[0].state, "stale");
assert.equal(quotaWindows({ windows: [{ ...short, usedPercent: 101 }] }, "auto", now)[0].state, "missing");

const identity = { status: "pinned", usage: { contextTokens: 95, contextWindow: 100, totalTokens: 8273 },
  activity: { speed: { tokensPerSecond: 38.6 }, requestCount: 4 }, quota };
const translated = readingModel({ identity }, { quotaPeriod: "short", locale: "en" });
assert.equal(translated.context.value, "95%");
assert.equal(translated.context.level, "critical");
assert.match(translated.context.label, /Ctx/);
assert.equal(translated.quota.value, "20%");
assert.equal(translated.tokens.value, "8.27K");
assert.equal(translated.speed.value, "38.6");
assert.equal(translated.requests.value, "4");
assert.equal(readingModel({ identity: { ...identity, status: "unknown" } }, {}).context.value, "—");
const stale = readingModel({ identity: { ...identity, quota: { ...quota, windows: [expired] } } }, {}).quota;
assert.equal(stale.level, "historical");
assert.equal(stale.value, "待更新");
assert.equal(stale.fraction, null);
assert.match(stale.detail, /采样/);
assert.doesNotMatch(stale.detail, /20%/);
const pastShort = {...short, sampledAt: now - 16 * 60_000};
assert.equal(readingModel({identity:{...identity, quota:{sampledAt:now, windows:[{...short, sampledAt:null}]}}},{}).quota.level, 'historical');
for (const [locale, status, previous] of [["zh-CN","待更新","上次剩余"],["zh-TW","待更新","上次剩餘"],["en","Pending","Last remaining"]]) {
  const reading = readingModel({identity:{...identity, quota:{windows:[pastShort]}}},{locale}).quota;
  assert.equal(reading.value, status);
  assert.equal(reading.fraction, null);
  assert.ok(reading.detail.includes(previous) && reading.detail.includes('20%'));
}

for (const [reason, key, action] of [
  ["no-confirmed-codex-window","waiting",null], ["rollout-source-unavailable","unavailable","retry"],
  ["read-only-source-disabled","paused","resume"], ["index-coverage-incomplete","indexing","choose"],
  ["identity-verification-pending","identifying","choose"], ["ambiguous","ambiguous","choose"],
  ["uia-budget-exceeded","timeout","retry"], ["pin-verification-pending","pinning",null],
  ["fixed-record-unavailable","pin-unavailable","choose"],
]) {
  const status = connectionStatus({ identity:{ status:"unknown", reason } });
  assert.equal(status.key, key);
  assert.equal(status.action, action);
  assert.notEqual(status.label, "未知");
}
assert.equal(connectionStatus({ status:"passive-visible",generation:1,identity:{reason:"no-confirmed-codex-window"} }).key,"background");
for (const [reason, expected, action] of [
  ["rollout-read-failed", "unavailable", "retry"],
  ["identity-verification-pending", "identifying", "choose"],
  ["no-local-session-records", "empty", "retry"],
  ["candidate-record-unavailable", "partial", "choose"],
  ["no-match", "unmatched", "choose"],
  ["candidate-record-pending", "reading", "choose"],
  ["candidate-body-mismatch", "mismatch", "choose"],
  ["candidate-body-pending", "mismatch", "choose"],
  ["uia-insufficient-visible-fragments", "insufficient", "choose"],
  ["viewport-slice-unproven", "insufficient", "choose"],
  ["uia-chat-viewport-unproven", "viewport", "choose"],
  ["candidate-coverage-incomplete", "indexing", "choose"],
]) {
  const state = { collectionStatus:"indexing", identity:{...identity,status:"unknown",reason} };
  for (const locale of ["zh-CN","zh-TW","en"]) {
    const result = connectionStatus(state, locale);
    assert.equal(result.key, expected, reason);
    assert.equal(result.action, action);
    assert.ok(result.label && result.short && result.actionLabel);
    assert.equal(readingModel(state, {locale}).tokens.value, "—");
  }
}
assert.equal(connectionStatus({collectionStatus:"indexing"}).key, "indexing");
assert.equal(readingModel({collectionStatus:"indexing",identity}).context.value, "95%");
const live = {...identity, activity:{inflight:[{phase:"streaming",startedAt:sampledAt,tokensPerSecond:20}]}};
assert.deepEqual(orbRunModel({identity:live},"en",now), {short:"Live",detail:"Streaming · 20 tok/s"});
assert.equal(readingModel({identity:live}).context.value, "95%");

assert.deepEqual(barRoutes("complete"), ["quota", "context", "speed", "tokens", "more"]);
assert.deepEqual(barRoutes("compact"), ["quota", "context", "more"]);
assert.deepEqual(barRoutes("entry"), ["more"]);
assert.deepEqual(barRoutes("hidden"), []);
assert.deepEqual(orbitalRoutes, ["context", "quota", "tokens", "speed", "requests", "cli"]);

console.log(JSON.stringify({ M2SurfaceModel:true, quotaChoice:true, truthfulReadings:true, connectionReasons:true, steadyOrb:true, narrowEntry:true, sixRoutes:true }));
