const STALE_AFTER_MS = 15 * 60_000;

function milliseconds(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function quotaCycle(window) {
  if (['week', 'weekly'].includes(window?.cycle) || window?.windowMinutes === 10080) return 'week';
  if (window?.cycle === 'short' || (window?.windowMinutes > 0 && window.windowMinutes < 10080)) return 'short';
  return 'period';
}

export function quotaWindow(window, sourceSample, now = Date.now()) {
  const used = window?.usedPercent;
  const remaining = typeof used === 'number' && used >= 0 && used <= 100 ? 100 - used : null;
  const sampledAt = milliseconds(window?.sampledAt === undefined ? sourceSample : window.sampledAt);
  const resetsAt = milliseconds(window?.resetsAt);
  const samePeriod = sampledAt !== null && sampledAt <= now && resetsAt !== null && resetsAt > now;
  const current = samePeriod && now - sampledAt <= STALE_AFTER_MS;
  const state = remaining === null ? 'missing' : current ? 'current' : 'stale';
  return {
    ...window, cycle: quotaCycle(window), state, sampledAt, resetsAt, remaining, samePeriod,
    paceDeltaPercent: state === 'current' && remaining > 0 ? window.paceDeltaPercent : null,
    estimatedExhaustionAt: state === 'current' && remaining > 0 ? milliseconds(window.estimatedExhaustionAt) : null,
    projectedRemainingTokens: state === 'current' && remaining > 0 ? window.projectedRemainingTokens : null,
  };
}

const historyWords = {
  'zh-CN': ['上次剩余', '上次采样', '时间未记录'],
  'zh-TW': ['上次剩餘', '上次取樣', '時間未記錄'],
  en: ['Last remaining', 'Last sampled', 'Time unavailable'],
};

export function quotaHistory(window, locale) {
  const [remaining, sampled, missing] = historyWords[locale] ?? historyWords['zh-CN'];
  const validTime = window.sampledAt !== null && Math.abs(window.sampledAt) <= 8.64e15;
  const at = validTime ? new Intl.DateTimeFormat(locale, {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'}).format(window.sampledAt) : missing;
  const stamp = `${sampled} ${at}`;
  return window.samePeriod ? `${remaining} ${new Intl.NumberFormat(locale, {maximumFractionDigits:1}).format(window.remaining)}% · ${stamp}` : stamp;
}

export function quotaWindows(quota, period, now = Date.now()) {
  const windows = (Array.isArray(quota?.windows) ? quota.windows : [])
    .filter(row => row && typeof row === 'object')
    .map(row => quotaWindow(row, quota.sampledAt, now));

  function pick(cycle) {
    const candidates = windows.filter(row => !cycle || row.cycle === cycle);
    const current = candidates.filter(row => row.state === 'current')
      .sort((a, b) => a.remaining - b.remaining || a.resetsAt - b.resetsAt);
    const history = candidates.filter(row => row.state === 'stale')
      .sort((a, b) => (b.sampledAt ?? 0) - (a.sampledAt ?? 0) || a.remaining - b.remaining);
    return current[0] ?? history[0] ?? candidates[0] ?? quotaWindow({ cycle }, null, now);
  }
  if (period === 'both') return [pick('short'), pick('week')];
  return [pick(period === 'short' || period === 'week' ? period : null)];
}
