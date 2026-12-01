import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const events = new Map();
const elements = new Map();
const pending = [];
const rendered = [];
let interval;

const document = {
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, { textContent: "", addEventListener() {} });
    return elements.get(id);
  },
  addEventListener() {}
};
const window = {
  CCV_GATE: { surface: "bar", windowAlias: "A" },
  __TAURI__: { core: {
    invoke(command, payload) {
      if (command === "gate_snapshot") return new Promise(resolve => pending.push(resolve));
      if (command === "gate_rendered") rendered.push(payload);
      return Promise.resolve(null);
    }
  } },
  addEventListener(name, callback) { events.set(name, callback); }
};
const context = {
  document, window, Intl, setTimeout, console,
  setInterval(callback) { interval = callback; },
  requestAnimationFrame(callback) { callback(); }
};
vm.runInNewContext(fs.readFileSync(new URL("../../m1-view/gate.js", import.meta.url), "utf8"), context);

const settle = () => new Promise(resolve => setImmediate(resolve));
const display = () => document.getElementById("short").textContent;
const snapshot = (generation, alias, tokens) => ({
  generation,
  identity: { status: "bound", bindingGeneration: generation, evidenceAlias: alias, usage: { contextTokens: tokens, contextWindow: 475000 } }
});
const invalidate = generation => events.get("ccv-binding-invalidated")({ detail: generation });

await settle();
assert.equal(pending.length, 1);
pending.shift()(snapshot(1, "A", 22851));
await settle();
assert.equal(display(), "22,851 / 475,000");

const prior = interval();
assert.equal(pending.length, 1);
invalidate(2);
assert.equal(display(), "会话未知");
assert.equal(rendered.at(-1).bindingGeneration, 2);
assert.equal(rendered.at(-1).hasUsage, false);
pending.shift()(snapshot(1, "A", 22851));
await prior;
assert.equal(display(), "会话未知");
assert.equal(rendered.at(-1).bindingGeneration, 2);

const fresh = interval();
pending.shift()(snapshot(2, "B", 23211));
await fresh;
assert.equal(display(), "23,211 / 475,000");
assert.equal(rendered.at(-1).evidenceAlias, "B");
invalidate(1);
assert.equal(display(), "23,211 / 475,000");

const repeat = interval();
pending.shift()(snapshot(2, "B", 23225));
await repeat;
assert.equal(display(), "23,225 / 475,000");
assert.equal(rendered.filter(frame => frame.evidenceAlias === "B").length, 2);
assert.equal(rendered.at(-1).usageSampledAt, null);
assert.equal(rendered.at(-1).visibleContextTokens, null);

const evidence = snapshot(2, "B", 23231);
evidence.evidenceMode = true;
evidence.surfaceVisible = true;
evidence.identity.usage.sampledAt = "2026-12-01T00:00:00.300Z";
evidence.identity.completionEvidence = {
  assistantCompletedAt: "2026-12-01T00:00:00.200Z",
  assistantLineObservedUnixMs: 1796083200250,
  assistantCompletionCount: 3,
  liveCheckReply: true
};
const update = interval();
pending.shift()(evidence);
await update;
assert.equal(display(), "23,231 / 475,000");
assert.equal(rendered.at(-1).usageSampledAt, evidence.identity.usage.sampledAt);
assert.equal(rendered.at(-1).visibleContextTokens, 23231);
assert.equal(rendered.at(-1).liveCheckReply, true);
console.log(JSON.stringify({
  scope: "owned-javascript-ipc-ordering-fixture",
  immediateInvalidation: true,
  lateFrameIgnored: true,
  validNewFrameCommitted: true,
  olderInvalidationIgnored: true,
  sameBindingDataChangeRecorded: true,
  visibleSyntheticUsageRecorded: true,
  provenanceRedactedOutsideEvidenceMode: true
}));
