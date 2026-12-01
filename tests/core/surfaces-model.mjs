import assert from "node:assert/strict";
import { barRoutes, orbitalRoutes, pickQuota, readingModel } from "../../m1-view/surfaces.mjs";

const now = Math.floor(Date.now() / 1000);
const open = { windowMinutes: 10080, usedPercent: 40, resetsAt: now + 250 };
const tight = { windowMinutes: 300, usedPercent: 80, resetsAt: now + 150 };
const unknown = { windowMinutes: 120, usedPercent: null, resetsAt: now + 100 };
const windows = [open, tight, unknown];

assert.equal(pickQuota(windows, "auto"), tight);
assert.equal(pickQuota(windows, "week"), open);
assert.equal(pickQuota([open, unknown], "short"), null);
assert.equal(pickQuota([{ ...open, usedPercent: 80 }, tight], "auto"), tight);
assert.equal(pickQuota([{ cycle: "week", usedPercent: 90 }], "week")?.cycle, "week");
assert.equal(pickQuota([{ windowMinutes: 300, usedPercent: 101 }], "auto"), null);

const identity = { status: "pinned", usage: { contextTokens: 95, contextWindow: 100, totalTokens: 8273 },
  activity: { speed: { tokensPerSecond: 38.6 }, requestCount: 4 }, quota: { windows } };
const translated = readingModel({ identity }, { quotaPeriod: "short", locale: "en" });
assert.equal(translated.context.value, "95%");
assert.equal(translated.context.level, "critical");
assert.equal(translated.quota.value, "20%");
assert.equal(translated.tokens.value, "8.27K");
assert.equal(translated.speed.value, "38.6");
assert.equal(translated.requests.value, "4");
assert.equal(readingModel({ identity: { ...identity, status: "unknown" } }, {}).context.value, "—");
assert.equal(readingModel({ identity: { ...identity, quota: { windows: [{ ...tight, resetsAt: now - 1 }] } } }, {}).quota.level, "historical");

assert.deepEqual(barRoutes("complete"), ["quota", "context", "speed", "tokens", "requests", "cli", "settings", "more"]);
assert.deepEqual(barRoutes("compact"), ["quota", "context", "speed", "tokens", "more"]);
assert.deepEqual(barRoutes("entry"), ["more"]);
assert.deepEqual(barRoutes("hidden"), []);
assert.deepEqual(orbitalRoutes, ["context", "quota", "tokens", "speed", "requests", "cli"]);

console.log(JSON.stringify({ M2SurfaceModel: true, quotaChoice: true, truthfulReadings: true, narrowEntry: true, sixRoutes: true }));
