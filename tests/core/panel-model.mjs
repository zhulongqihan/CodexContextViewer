import assert from 'node:assert/strict';
import { ledgerSummary, panelRoute, referencePrice, requestSelection, usageSummary } from '../../m1-view/panel.mjs';
import { quotaWindows } from '../../m1-view/quotas.mjs';

assert.deepEqual(panelRoute('quota'), { route: 'quota', tab: 'quota' });
assert.deepEqual(panelRoute('requests'), { route: 'requests', tab: 'tokens' });
assert.deepEqual(panelRoute('speed'), { route: 'speed', tab: 'speed' });
assert.deepEqual(panelRoute('cache'), { route: 'tokens', tab: 'tokens' });
assert.deepEqual(panelRoute('unknown'), { route: 'context', tab: 'context' });

const now = Date.parse('2026-12-01T04:00:00Z');
const short = { cycle: 'short', windowMinutes: 300, usedPercent: 0, resetsAt: now / 1000 + 3600 };
const week = { cycle: 'week', windowMinutes: 10080, usedPercent: 81, resetsAt: now / 1000 + 86400 };
const quota = (windows, period) => quotaWindows({ windows, sampledAt: new Date(now - 1000).toISOString() }, period, now);
assert.deepEqual(quota([short, week], 'auto').map(row => [row.cycle,row.state,row.remaining]), [['week','current',19]]);
assert.deepEqual(quota([short], 'both').map(row => [row.cycle,row.state]), [['short','current'],['week','missing']]);
assert.deepEqual(quota([week], 'short').map(row => [row.cycle,row.state]), [['short','missing']]);
assert.equal(quota([{ ...week, usedPercent: null }, short], 'auto')[0].cycle, 'short');
assert.equal(quota([{ ...week, usedPercent: 0 }, short], 'auto')[0].cycle, 'short');
const expired = { ...short, usedPercent: 98, resetsAt: now / 1000 - 1 };
assert.equal(quota([expired, week], 'auto')[0].cycle, 'week');
assert.deepEqual(quota([expired, week], 'short').map(row=>[row.state,row.sampledAt]),[['stale',now - 1000]]);

const rows = [
  { at: '2026-12-01T02:00:00Z', source: 'desktop', account: null, status: 'succeeded', totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, estimatedUsd: 0 },
  { at: '2026-12-01T03:00:00Z', source: 'cli', account: 'local', status: 'failed', totalTokens: 50, inputTokens: 40, cachedInputTokens: 8, outputTokens: 10, estimatedUsd: null },
  { at: '2026-12-01T04:00:00Z', source: 'desktop', account: null, status: 'observed', totalTokens: 10, inputTokens: 8, cachedInputTokens: 1, outputTokens: 2, estimatedUsd: 0.003 }
];
assert.deepEqual(requestSelection(rows, { source: 'desktop', account: 'unassigned', status: 'success' }), [rows[0]]);
assert.deepEqual(requestSelection(rows, { status: 'errors' }), [rows[1]]);
assert.deepEqual(requestSelection(rows, { sort: 'tokens' }), [rows[1], rows[2], rows[0]]);
assert.deepEqual(requestSelection(rows, { sort: 'cost' }), [rows[2], rows[0], rows[1]]);
assert.deepEqual(requestSelection(rows, { priceRange: 'current', since: now - 1 }), [rows[2]]);
assert.equal(usageSummary(rows).totalTokens, 60);
assert.equal(usageSummary(rows).estimatedUsd, 0.003);
assert.equal(usageSummary(rows).pricedRequests, 2);
assert.equal(usageSummary(rows).unpricedRequests, 1);
assert.equal(usageSummary([{estimatedUsd:null,unpricedReason:"model-price-unknown"},{estimatedUsd:null,unpricedReason:"usage-incomplete"},{estimatedUsd:0}]).missingRateRequests,1);
assert.equal(usageSummary([]).estimatedUsd, null);
const fullLedger = {
  requests: [rows[0]],
  totals: { ...usageSummary(rows), requests: 222, totalTokens: 99_000 },
  scopes: [
    { accountId: null, source: 'desktop', totals: { ...usageSummary([rows[0], rows[2]]), requests: 221, totalTokens: 98_950 } },
    { accountId: 'opaque-local', source: 'cli', totals: usageSummary([rows[1]]) }
  ]
};
assert.equal(ledgerSummary(fullLedger).totalTokens, 99_000);
assert.equal(ledgerSummary(fullLedger, { source: 'desktop', account: 'unassigned' }).requests, 221);
assert.equal(ledgerSummary(fullLedger, { source: 'cli' }).totalTokens, 50);
assert.equal(ledgerSummary(fullLedger, { source: 'cli', account: 'unassigned' }).estimatedUsd, null);
assert.equal(ledgerSummary({ requests: [rows[0]] }), null);
const rates = { inputUsdPerMillion:2, cachedInputUsdPerMillion:0.1, outputUsdPerMillion:10, longContextThreshold:272_000, longInputMultiplier:2, longCachedInputMultiplier:2, longOutputMultiplier:1.5 };
const longRequest = { inputTokens:300_000, cachedInputTokens:20_000, outputTokens:1_000 };
assert.equal(referencePrice(longRequest, rates).estimatedUsd, 1.139);
assert.equal(referencePrice({ ...longRequest, cacheWriteInputTokens:2 }, rates).unpricedReason, 'cache-write-price-unknown');
assert.equal(referencePrice(longRequest, {}).estimatedUsd, null);
assert.equal(referencePrice({ ...longRequest, inputTokens:10 }, rates).unpricedReason, 'usage-inconsistent');
console.log('Panel model verified: four-tab routes, quota absence/zero, request views and complete ledger totals.');
