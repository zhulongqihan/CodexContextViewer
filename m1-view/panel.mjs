import { createReleaseSettings } from './m4-settings.mjs';
import { releaseLabel } from './m4-labels.mjs';

const TAB_ROUTES = ['context', 'speed', 'models', 'quota'];
const DETAIL_ROUTES = new Set(['tokens', 'requests', 'history', 'cli', 'settings']);
const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TABLE_PAGE = 8;

const copy = {
  context: ['当前会话', '目前對話', 'Current chat'], speed: ['速度对比', '速度比較', 'Speed'],
  models: ['模型设置', '模型設定', 'Models'], quota: ['账号与共享池', '帳號與共用池', 'Accounts'],
  quotaTitle: ['模型额度', '模型額度', 'Model quota'], tokens: ['Token 用量', 'Token 用量', 'Token usage'],
  requests: ['实时请求', '即時請求', 'Live requests'], history: ['上下文异动', '上下文異動', 'Context changes'],
  cli: ['命令行', '命令列', 'Command line'], settings: ['设置', '設定', 'Settings'], close: ['关闭浮层', '關閉浮層', 'Close panel'],
  theme: ['主题', '佈景主題', 'Theme'], language: ['语言', '語言', 'Language'], back: ['返回当前会话', '返回目前對話', 'Back to chat'],
  live: ['自动跟随中', '自動跟隨中', 'Following automatically'], pinned: ['已人工固定', '已手動固定', 'Pinned manually'],
  unknown: ['未知', '未知', 'Unknown'], loading: ['正在读取本地记录', '正在讀取本機記錄', 'Reading local records'],
  unknownContext: ['未识别当前会话。可以选择最近会话，或用官方深链固定。', '無法辨識目前對話。可選擇最近對話，或用官方深層連結固定。', 'Chat not identified. Choose a recent chat or pin it using its official link.'],
  source: ['数据来源', '資料來源', 'Source'], rollout: ['本机 Codex 记录', '本機 Codex 記錄', 'Local Codex rollout'],
  sampled: ['采样', '取樣', 'Sampled'], refreshing: ['正在刷新…', '正在重新整理…', 'Refreshing…'],
  refresh: ['刷新', '重新整理', 'Refresh'], updated: ['已请求重读本地记录', '已要求重讀本機記錄', 'Local refresh requested'],
  failed: ['读取失败，稍后重试。', '讀取失敗，請稍後重試。', 'Read failed. Try again.'],
  used: ['已占用', '已佔用', 'Used'], left: ['剩余', '剩餘', 'Remaining'], limit: ['上下文上限', '上下文上限', 'Context limit'],
  contextUse: ['上下文占用', '上下文佔用', 'Context used'], threadTotal: ['会话累计', '對話累計', 'Chat total'],
  input: ['输入', '輸入', 'Input'], cache: ['缓存', '快取', 'Cached'], output: ['输出', '輸出', 'Output'],
  pinLink: ['官方会话深链', '官方對話深層連結', 'Official chat link'], pin: ['固定会话', '固定對話', 'Pin chat'],
  pastePin: ['粘贴并固定', '貼上並固定', 'Paste and pin'], unpin: ['恢复自动', '恢復自動', 'Resume following'],
  recent: ['最近活跃会话', '最近活躍對話', 'Recent active chats'], choose: ['选择会话', '選擇對話', 'Choose a chat'],
  recentEmpty: ['暂未读到本机会话', '尚未讀到本機對話', 'No local chats found yet'],
  pinning: ['正在核对会话…', '正在核對對話…', 'Verifying chat…'], pinAck: ['已提交固定请求', '已提交固定要求', 'Pin requested'],
  unpinAck: ['已恢复自动跟随', '已恢復自動跟隨', 'Automatic following restored'],
  badLink: ['未能固定。请使用已落盘会话的官方 codex://threads/ 深链。', '無法固定。請使用已有本機記錄的官方 codex://threads/ 深層連結。', 'Could not pin. Use the official codex://threads/ link for a recorded chat.'],
  clipboardFailed: ['无法读取剪贴板。请在官方深链输入框粘贴。', '無法讀取剪貼簿。請在官方深層連結欄位貼上。', 'Clipboard unavailable. Paste into the official link field.'],
  activeModel: ['当前模型', '目前模型', 'Current model'], account: ['账号范围', '帳號範圍', 'Account scope'],
  accountAll: ['全部账号', '全部帳號', 'All accounts'], unassigned: ['未归属', '未歸屬', 'Unassigned'],
  sharedPools: ['共享池', '共用池', 'Shared pools'], plan: ['方案', '方案', 'Plan'],
  all: ['全部', '全部', 'All'], short: ['短周期', '短週期', 'Short window'], week: ['周周期', '週週期', 'Weekly'],
  both: ['双显', '雙顯', 'Both'], auto: ['自动', '自動', 'Auto'], period: ['额度周期', '額度週期', 'Quota window'],
  autoHelp: ['自动显示余量最少的已知窗口。同余量时优先选择较早重置的窗口。', '自動顯示餘量最少的已知窗口。餘量相同時優先選較早重設者。', 'Auto shows the known window with the least remaining quota. Earlier reset breaks ties.'],
  quotaHelp: ['额度是带时间戳的本地快照。刷新仅重读本地记录。', '額度是帶時間戳記的本機快照。重新整理只重讀本機記錄。', 'Quota is a timestamped local snapshot. Refresh reads local records.'],
  quotaMissing: ['这档周期暂无可核对的快照。', '此週期尚無可核對的快照。', 'No verified snapshot for this window.'],
  exhausted: ['已耗尽', '已用盡', 'Exhausted'], stale: ['已过期', '已過期', 'Expired'],
  quotaDenied: ['当前账号无权限', '目前帳號無權限', 'Account access unavailable'],
  quotaRestart: ['待重启', '待重新啟動', 'Restart pending'], quotaOk: ['有快照', '有快照', 'Snapshot'],
  reset: ['重置', '重設', 'Reset'],
  nextRefresh: ['自动读取本地变更', '自動讀取本機變更', 'Follows local updates'],
  ahead: ['消耗较快', '消耗較快', 'Ahead of pace'], behind: ['余量充足', '餘量充足', 'Below pace'],
  steady: ['接近预期', '接近預期', 'On pace'], pace: ['消耗节奏', '消耗節奏', 'Pace'],
  points: ['百分点', '百分點', 'pp'], exhaustion: ['预计用尽', '預計用盡', 'Estimated exhaustion'],
  tokenEstimate: ['预计剩余 Token', '預計剩餘 Token', 'Estimated tokens left'],
  noEstimate: ['样本不足，未提供用尽或剩余 Token 估算。', '樣本不足，未提供用盡或剩餘 Token 估算。', 'Not enough data for exhaustion or remaining-token estimates.'],
  count: ['请求数', '請求數', 'Requests'], statistics: ['统计', '統計', 'Summary'], byModel: ['按模型', '依模型', 'By model'],
  reference: ['API 参考金额', 'API 參考金額', 'API reference cost'], actual: ['订阅实付', '訂閱實付', 'Subscription paid'],
  savings: ['缓存节省估算', '快取節省估算', 'Estimated cache savings'], priced: ['已计价请求', '已計價請求', 'Priced requests'],
  unpriced: ['未计价请求', '未計價請求', 'Unpriced requests'], priceSource: ['参考价表', '參考價目表', 'Reference price table'],
  usageMissing: ['计量不全', '計量不全', 'Incomplete usage'], usageInvalid: ['计量不一致', '計量不一致', 'Inconsistent usage'],
  modelRateMissing: ['模型缺少参考价', '模型缺少參考價', 'No model rate'], cacheRateMissing: ['缓存写入费率未知', '快取寫入費率未知', 'Unknown cache-write rate'],
  priceScope: ['参考模型', '參考模型', 'Reference model'], priceMissing: ['近期未计价原因', '近期未計價原因', 'Recent reasons for unpriced requests'],
  usageCoverage: ['计量完整请求', '計量完整請求', 'Requests with full usage'],
  ledger: ['请求账本', '請求帳本', 'Request ledger'], desktop: ['桌面端', '桌面版', 'Desktop'], cliShort: ['CLI', 'CLI', 'CLI'],
  ledgerScope: ['本机账本', '本機帳本', 'Local ledger'], truncated: ['列表显示最近的已记录请求。', '清單顯示最近的已記錄請求。', 'Showing the most recent recorded requests.'],
  partialLedger: ['部分会话尚未纳入账本。', '部分對話尚未納入帳本。', 'Some chats are not yet included in the ledger.'],
  costMode: ['估值方式', '估值方式', 'Estimate method'], matchedMode: ['仅按已识别模型', '僅依已辨識模型', 'Matched models only'],
  mixedMode: ['混合', '混合', 'Mixed'], referenceMode: ['按当前参考模型', '依目前參考模型', 'Current reference model'],
  costHelp: ['API 参考金额与订阅实付分别计算。缺少计量或价表的请求不计价。', 'API 參考金額與訂閱實付分開計算。缺少計量或價目表的請求不計價。', 'API estimates are separate from subscription payments. Requests missing usage or rates remain unpriced.'],
  defaultView: ['设为默认视图', '設為預設檢視', 'Set as default view'], defaultSaved: ['默认视图已保存', '預設檢視已儲存', 'Default view saved'],
  fullRange: ['全部记录', '全部記錄', 'All records'], currentRange: ['本月', '本月', 'This month'],
  cacheRate: ['缓存命中占比', '快取命中佔比', 'Cached share of input'], noRows: ['当前筛选没有请求记录。', '目前篩選沒有請求記錄。', 'No requests match these filters.'],
  noRecorded: ['当前会话尚无已记录请求。', '目前對話尚無已記錄請求。', 'No requests recorded for this chat.'],
  model: ['模型', '模型', 'Model'], cost: ['费用', '費用', 'Cost'], recorded: ['已记录', '已記錄', 'Recorded'],
  success: ['成功', '成功', 'Succeeded'], errors: ['异常', '異常', 'Errors'], unsuccessful: ['失败', '失敗', 'Failed'], aborted: ['已中止', '已中止', 'Aborted'],
  running: ['进行中', '進行中', 'Running'], time: ['时间', '時間', 'Time'], duration: ['耗时', '耗時', 'Latency'],
  tps: ['生成速度', '生成速度', 'Generation rate'], ttft: ['首 Token', '首 Token', 'First token'],
  sort: ['排序', '排序', 'Sort'], status: ['状态', '狀態', 'Status'], moreRows: ['加载更多', '載入更多', 'Show more'],
  recentRecords: ['最近请求', '最近請求', 'Recent requests'], noSpeed: ['当前会话没有可核验的速度样本。', '目前對話沒有可核對的速度樣本。', 'No verified timing samples for this chat.'],
  latestSpeed: ['最近有测速记录的轮次', '最近有測速記錄的輪次', 'Latest turn with timing data'], noChanges: ['当前会话尚无已记录的上下文异动。', '目前對話尚無已記錄的上下文異動。', 'No context changes recorded for this chat.'],
  measuredTurn: ['客户端可观测轮次均速，按本轮输出 Token 除以日志开始和完成的时间差。', '用戶端可觀測輪次均速，按此輪輸出 Token 除以日誌開始和完成的時間差。', 'Client-observed turn average: output tokens divided by the elapsed time between the logged turn start and completion.'],
  durationTurn: ['轮次均速，按本轮输出 Token 除以日志上报的轮次耗时。', '輪次均速，按此輪輸出 Token 除以日誌回報的輪次耗時。', 'Turn average: output tokens divided by the reported turn duration.'],
  reportedTurn: ['该速度由本地日志直接上报。', '此速度由本機日誌直接回報。', 'This rate is reported directly in the local log.'],
  recentTurns: ['最近完成轮次', '最近完成輪次', 'Recent completed turns'], turnRate: ['轮次平均速度', '輪次平均速度', 'Turn-average rate'],
  compaction: ['上下文压缩', '上下文壓縮', 'Context compacted'], context_trim: ['上下文裁剪', '上下文裁剪', 'Context trimmed'],
  injection: ['上下文注入', '上下文注入', 'Context injected'], model_change: ['模型切换', '模型切換', 'Model changed'],
  context_drop: ['占用下降，原因未知', '佔用下降，原因未知', 'Usage dropped, cause unknown'],
  hostModel: ['宿主上报模型', '宿主回報模型', 'Model reported by Codex'],
  hostModelHelp: ['此处显示本地记录中的模型。需要修改宿主模型时，请在 Codex 内选择。', '此處顯示本機記錄中的模型。需要修改宿主模型時，請在 Codex 內選擇。', 'Shows the model in local records. Choose a different host model in Codex.'],
  cliModel: ['CLI 模型', 'CLI 模型', 'CLI model'], defaultModel: ['CLI 默认模型', 'CLI 預設模型', 'CLI default model'],
  cliMissing: ['未检测到可启动的 Codex CLI。', '未偵測到可啟動的 Codex CLI。', 'No launchable Codex CLI was found.'],
  cliDescription: ['按下启动后打开独立的 Codex CLI。', '按下啟動後開啟獨立的 Codex CLI。', 'Launch opens a separate Codex CLI.'],
  cliLogin: ['沿用本机 CLI 登录态，以只读工作区模式启动。', '沿用本機 CLI 登入狀態，以唯讀工作區模式啟動。', 'Uses your local CLI sign-in and starts with read-only workspace access.'],
  cwd: ['工作目录', '工作目錄', 'Working directory'], version: ['CLI 版本', 'CLI 版本', 'CLI version'],
  launch: ['启动 CLI', '啟動 CLI', 'Launch CLI'], confirm: ['确认启动', '確認啟動', 'Confirm launch'], cancel: ['取消', '取消', 'Cancel'],
  launched: ['已启动 Codex CLI', '已啟動 Codex CLI', 'Codex CLI launched'], cliFailed: ['启动失败。请检查 CLI 与工作目录。', '啟動失敗。請檢查 CLI 與工作目錄。', 'Launch failed. Check the CLI and working directory.'],
  appearance: ['外观与停靠', '外觀與停駐', 'Appearance and placement'], system: ['跟随系统', '跟隨系統', 'System'],
  light: ['浅色', '淺色', 'Light'], dark: ['深色', '深色', 'Dark'], barMode: ['控制条', '控制列', 'Control bar'],
  complete: ['完整', '完整', 'Full'], compact: ['精简', '精簡', 'Compact'], hidden: ['隐藏', '隱藏', 'Hidden'],
  orb: ['悬浮圆球', '懸浮圓球', 'Floating orb'], show: ['显示', '顯示', 'Show'], hide: ['隐藏', '隱藏', 'Hide'],
  resetOrb: ['重置圆球位置', '重設圓球位置', 'Reset orb position'], resetOrbDone: ['圆球位置已重置', '圓球位置已重設', 'Orb position reset'],
  railPosition: ['控制条位置', '控制條位置', 'Control bar position'],
  railX: ['水平偏移（DIP）', '水平偏移（DIP）', 'Horizontal offset (DIP)'],
  railY: ['垂直偏移（DIP）', '垂直偏移（DIP）', 'Vertical offset (DIP)'],
  railSave: ['保存位置', '儲存位置', 'Save position'], railReset: ['重置默认位置', '重設預設位置', 'Reset default position'],
  railSaved: ['控制条位置已保存', '控制條位置已儲存', 'Control bar position saved'],
  readOnly: ['仅从本机 rollout 读取用量、额度快照和请求。', '只從本機 rollout 讀取用量、額度快照與請求。', 'Reads usage, quota snapshots, and requests from local rollouts.'],
  workspace: ['打开独立全页', '開啟獨立全頁', 'Open standalone workspace'],
  workspaceQuick: ['独立全页快捷入口', '獨立全頁快速入口', 'Standalone workspace shortcut'],
  companion: ['打开右侧伴生视图', '開啟右側伴生檢視', 'Open companion'],
  copyThread: ['复制会话链接', '複製對話連結', 'Copy chat link'],
  linkCopied: ['会话链接已复制', '對話連結已複製', 'Chat link copied'],
  pinSummary: ['固定摘要', '固定摘要', 'Pin summary'],
  unpinSummary: ['取消固定摘要', '取消固定摘要', 'Unpin summary'],
  returnHost: ['返回宿主', '返回宿主', 'Return to Codex'],
  loopback: ['在浏览器打开看板', '在瀏覽器開啟看板', 'Open dashboard in browser'],
  routeBoundary: ['路线 B 使用 Viewer 自有视图。宿主内置浏览器标签不适用。', '路線 B 使用 Viewer 自有檢視。宿主內建瀏覽器分頁不適用。', 'Route B uses Viewer windows. Host browser tabs are unavailable.'],
  scopeWindow: ['宿主窗口', '宿主視窗', 'Codex window'],
  scopeUnknown: ['窗格范围未知', '窗格範圍未知', 'Pane scope unknown'],
  turnOverview: ['回合详情', '回合詳情', 'Turn details'],
  turnCount: ['回合', '回合', 'Turns'],
  hour: ['小时', '小時', 'h'], minute: ['分钟', '分鐘', 'min'], days: ['天', '天', 'd'],
  perMillion: ['每百万 Token', '每百萬 Token', 'per million tokens'], unknownTime: ['时间未知', '時間未知', 'Time unknown']
};

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const percent = value => finite(value) && value >= 0 && value <= 100;

function timeValue(value) {
  if (finite(value)) return value < 100_000_000_000 ? value * 1000 : value;
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

export function panelRoute(value) {
  const route = value === 'cache' ? 'tokens' : value === 'account' ? 'quota' : value;
  if (TAB_ROUTES.includes(route)) return { route, tab: route };
  return { route: DETAIL_ROUTES.has(route) ? route : 'context', tab: 'context' };
}

function resetSort(window) {
  const reset = timeValue(window?.resetsAt);
  return finite(reset) ? reset : Infinity;
}

const accountKey = row => row.accountId ?? (row.account && !['unknown', 'unassigned'].includes(row.account) ? row.account : null);
const matchesScope = (row, source, account) => (source === 'all' || row.source === source) &&
  (account === 'all' || (account === 'unassigned' ? !accountKey(row) : accountKey(row) === account));

export function quotaProjection(quota, period) {
  const windows = Array.isArray(quota?.windows) ? quota.windows.filter(window => window && typeof window === 'object') : [];
  const week = window => window.cycle === 'week' || window.cycle === 'weekly' || window.windowMinutes === 10080;
  const short = window => window.cycle === 'short' || finite(window.windowMinutes) && window.windowMinutes > 0 && window.windowMinutes <= 1440;
  const order = (a, b) => (percent(b.usedPercent) ? b.usedPercent : -1) - (percent(a.usedPercent) ? a.usedPercent : -1) || resetSort(a) - resetSort(b);
  const shortWindow = windows.filter(short).sort(order)[0] ?? null;
  const weekWindow = windows.filter(week).sort(order)[0] ?? null;
  if (period === 'both') return [shortWindow, weekWindow];
  if (period === 'short') return [shortWindow];
  if (period === 'week') return [weekWindow];
  return [windows.filter(window => percent(window.usedPercent)).sort(order)[0] ?? windows.sort(order)[0] ?? null];
}

export function requestSelection(rows, options = {}) {
  const { source = 'all', account = 'all', status = 'all', sort = 'time', priceRange = 'all', since } = options;
  const sortField = { tokens: 'totalTokens', cost: 'estimatedUsd', duration: 'latencyMs', speed: 'tokensPerSecond' }[sort];
  const rank = value => finite(value) ? value : -Infinity;
  const rowTime = row => rank(timeValue(row.at ?? row.startedAt));
  return rows.filter(row => matchesScope(row, source, account) &&
    (status === 'all' || (status === 'success' ? row.status === 'succeeded' : ['failed', 'aborted'].includes(row.status))) &&
    (priceRange !== 'current' || !finite(since) || rowTime(row) >= since))
    .sort((a, b) => (sortField ? rank(b[sortField]) - rank(a[sortField]) : 0) || rowTime(b) - rowTime(a));
}

export function usageSummary(rows) {
  const sum = field => {
    const values = rows.map(row => row[field]).filter(finite);
    return values.length ? values.reduce((total, value) => total + value, 0) : null;
  };
  const pricedRequests = rows.filter(row => finite(row.estimatedUsd)).length;
  return {
    requests: rows.length, totalTokens: sum('totalTokens'), inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'), cachedInputTokens: sum('cachedInputTokens'), estimatedUsd: sum('estimatedUsd'),
    cacheSavingsUsd: sum('cacheSavingsUsd'), pricedRequests, unpricedRequests: rows.length - pricedRequests,
    requestsMissingUsage: rows.filter(row => ![row.inputTokens, row.cachedInputTokens, row.outputTokens, row.totalTokens].every(finite)).length
  };
}

const reasonLabel = reason => ({ 'model-price-unknown':'modelRateMissing', 'usage-incomplete':'usageMissing', 'usage-inconsistent':'usageInvalid', 'cache-write-price-unknown':'cacheRateMissing' }[reason]);

export function referencePrice(row, pricing) {
  const { inputTokens, cachedInputTokens, outputTokens } = row;
  const { longContextThreshold, longInputMultiplier, longCachedInputMultiplier, longOutputMultiplier } = pricing;
  const unavailable = unpricedReason => ({ ...row, estimatedUsd:null, cacheSavingsUsd:null, unpricedReason });
  if (![inputTokens, cachedInputTokens, outputTokens].every(value => finite(value) && value >= 0)) return unavailable('usage-incomplete');
  if (cachedInputTokens > inputTokens) return unavailable('usage-inconsistent');
  if (row.cacheWriteInputTokens > 0) return unavailable('cache-write-price-unknown');
  const isLong = finite(longContextThreshold) && inputTokens > longContextThreshold;
  const multipliers = isLong ? [longInputMultiplier, longCachedInputMultiplier, longOutputMultiplier] : [1, 1, 1];
  const rates = [pricing.inputUsdPerMillion, pricing.cachedInputUsdPerMillion, pricing.outputUsdPerMillion];
  if (![...rates, ...multipliers].every(value => finite(value) && value >= 0)) return unavailable('model-price-unknown');
  const [inputRate, cacheRate, outputRate] = rates.map((rate, index) => rate * multipliers[index]);
  return { ...row, estimatedUsd: ((inputTokens - cachedInputTokens) * inputRate + cachedInputTokens * cacheRate + outputTokens * outputRate) / 1_000_000,
    cacheSavingsUsd: cachedInputTokens * Math.max(0, inputRate - cacheRate) / 1_000_000, unpricedReason:null };
}

export function ledgerSummary(report, { source = 'all', account = 'all' } = {}) {
  if (report?.totals && source === 'all' && account === 'all') return report.totals;
  if (!Array.isArray(report?.scopes)) return null;
  const scopes = report.scopes.filter(scope => scope?.totals && matchesScope(scope, source, account));
  return Object.fromEntries(Object.entries(usageSummary([])).map(([field, emptyValue]) => {
    const values = scopes.map(scope => scope.totals[field]).filter(finite);
    return [field, values.length ? values.reduce((total, value) => total + value, 0) : emptyValue];
  }));
}

export function createPanel(root, api) {
  let snapshot = {};
  let route = 'context';
  let lastSignature = '';
  let link = null;
  let cliModel = '';
  let cliInfo;
  let cliIdentity;
  let cliRequest = 0;
  let cliConfirm = false;
  let pending = '';
  let feedback = '';
  let error = false;
  let page = TABLE_PAGE;
  const filters = { source: 'all', account: 'all', status: 'all', sort: 'time', priceRange: 'all' };
  let usageView;
  let costMode = 'matchedMode';
  let receivedHandoff = '';
  const scroll = new Map();
  const pref = () => api.prefs?.() ?? {};
  const locale = () => api.locale?.() ?? pref().locale ?? 'zh-CN';
  const t = key => copy[key]?.[locale() === 'en' ? 2 : locale() === 'zh-TW' ? 1 : 0] ?? key;
  const r = key => escape(releaseLabel(locale(),key));
  const icon = key => api.icon?.(key) ?? '';
  const number = (value, decimals = 0) => finite(value) ? new Intl.NumberFormat(locale(), { maximumFractionDigits: decimals }).format(value) : '—';
  const cost = value => finite(value) ? new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(value) : '—';
  const date = (value, terse = false) => {
    const when = timeValue(value);
    if (!finite(when)) return '—';
    const options = terse ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    return new Intl.DateTimeFormat(locale(), options).format(when);
  };
  const pct = value => percent(value) ? `${number(value, 1)}%` : '—';
  const host = () => snapshot.identity ?? {};
  const ready = () => ['bound', 'pinned'].includes(host().status);
  const usage = () => ready() ? host().usage ?? {} : {};
  const activity = () => ready() ? host().activity ?? {} : {};
  const ledger = () => snapshot.ledger ?? activity();
  const ledgerReady = () => ready() || Array.isArray(snapshot.ledger?.requests);
  const realQuota = () => ready() ? host().quota ?? {} : {};
  const title = name => escape(t(name));
  const selectOptions = (choices, selected) => choices.map(([value, label]) => `<option value="${escape(value)}"${selected === value ? ' selected' : ''}>${escape(label)}</option>`).join('');
  const choiceKeys = choices => choices.map(key => [key, t(key)]);
  const action = (key, name, extra = '', visual = key) => `<button type="button" class="m2-icon-button" data-action="${name}" data-focus="${name}" aria-label="${title(key)}" title="${title(key)}" ${extra}>${icon(visual)}</button>`;
  const nav = (key, name = key) => `<button type="button" class="m2-secondary" data-route="${name}" data-focus="route-${name}">${icon(key)}<span>${title(key)}</span></button>`;
  const metric = (name, value, details = '', emphasis = false) => `<div class="m2-metric${emphasis ? ' is-primary' : ''}"><dt>${title(name)}</dt><dd>${escape(value)}</dd>${details ? `<small>${escape(details)}</small>` : ''}</div>`;
  const detail = (name, value) => `<div class="m2-detail"><dt>${title(name)}</dt><dd>${escape(value ?? t('unknown'))}</dd></div>`;
  const unknown = () => {
    const status = host().status;
    const key = pending === 'pin' ? 'pinning' : status === 'loading' || status === 'indexing' ? 'loading' : status === 'error' || status === 'failed' ? 'failed' : 'unknown';
    return `<div class="m2-empty" role="status"><strong>${title(key)}</strong><p>${title('unknownContext')}</p></div>`;
  };
  const sourceNote = value => `<div class="m2-provenance"><span>${icon('history')}${title('rollout')}</span><span>${title('sampled')} ${escape(date(value))}</span></div>`;

  function captureViewState() {
    const node = root.querySelector('.m2-panel-scroll');
    if (node) scroll.set(route, node.scrollTop);
    const prior = snapshot.viewState && typeof snapshot.viewState === 'object' ? snapshot.viewState : {};
    return { ...prior, filters: {...prior.filters, ...filters}, usageView, costMode, page,
      scroll: {...(typeof prior.scroll === 'object' ? prior.scroll : {}), ...Object.fromEntries(scroll)}, clickSource: 'compact' };
  }

  function applyHandoff(state) {
    if (!state || typeof state !== 'object') return;
    const key = JSON.stringify(state);
    if (receivedHandoff === key) return;
    receivedHandoff = key;
    for (const name of Object.keys(filters)) {
      if (typeof state.filters?.[name] === 'string') filters[name] = state.filters[name];
    }
    if (state.scroll && typeof state.scroll === 'object') {
      for (const [name, position] of Object.entries(state.scroll)) if (finite(position) && position >= 0) scroll.set(name, position);
    }
    if (typeof state.usageView === 'string') usageView = state.usageView;
    if (typeof state.costMode === 'string') costMode = state.costMode;
    if (Number.isSafeInteger(state.page) && state.page >= TABLE_PAGE) page = state.page;
  }

  const dockButton = (key, action, disabled = false) => `<button type="button" class="m2-secondary" data-dock="${action}" data-focus="dock-${action}"${disabled ? ' disabled' : ''}>${title(key)}</button>`;

  function scopeText() {
    const alias = ['A','B'].includes(snapshot.scope?.alias) ? snapshot.scope.alias : null;
    return `${alias ? `${t('scopeWindow')} ${alias}` : t('unknown')} · ${t('scopeUnknown')}`;
  }

  function summaryStrip() {
    if (!snapshot.workbenchEnabled || !snapshot.summaryPinned) return '';
    const current = usage();
    const run = activity();
    const quota = realQuota();
    const currentQuota = quotaProjection(quota, 'auto')[0];
    const counts = [
      run.inflight?.length ? t('running') : t(host().status === 'pinned' ? 'pinned' : ready() ? 'live' : 'unknown'),
      `${t('turnCount')} ${number(run.turnCount ?? run.requestCount)}`,
      `${number(run.speed?.tokensPerSecond,1)} tok/s`,
      `Token ${number(current.totalTokens)}`,
      `${t('cache')} ${number(current.cachedInputTokens)}`,
      pct(finite(current.contextTokens) && current.contextWindow > 0 ? current.contextTokens * 100 / current.contextWindow : null),
      `${t('quota')} ${pct(finite(currentQuota?.usedPercent) ? 100-currentQuota.usedPercent : null)}`,
    ];
    return `<div class="m2-pinned-summary" aria-label="${title('pinSummary')}"><div>${counts.map(value => `<span>${escape(value)}</span>`).join('')}</div>${action('unpinSummary', 'summary-off')}</div>`;
  }

  function header() {
    const active = panelRoute(route).tab;
    const tabs = TAB_ROUTES.map(key => `<button id="m2-tab-${key}" type="button" role="tab" aria-controls="m2-pane" aria-selected="${active === key}" tabindex="${active === key ? '0' : '-1'}" data-route="${key}" data-focus="tab-${key}">${icon(key === 'models' ? 'settings' : key)}<span>${title(key)}</span></button>`).join('');
    const version = snapshot.viewerVersion;
    return `<header class="m2-panel-header"><div class="m2-panel-tools"><h1 id="panel-title" tabindex="-1">Context Viewer</h1>${version ? `<button type="button" class="m4-version" data-action="about" data-focus="about" aria-label="${r('version')} ${escape(version)}">${escape(version)}</button>` : ''}</div><div class="m2-panel-tools">
      <label class="m2-icon-button m2-language" title="${title('language')}"><span aria-hidden="true">${locale() === 'en' ? 'EN' : locale() === 'zh-TW' ? '繁' : '简'}</span><select data-pref="locale" data-focus="language" aria-label="${title('language')}">${selectOptions([['zh-CN','简体中文'],['zh-TW','繁體中文'],['en','English']], locale())}</select></label>
      ${snapshot.workbenchEnabled ? action('workspaceQuick', 'dock-workspace', '', 'workspace') : ''}${action('theme', 'cycle-theme', `data-theme-state="${escape(pref().theme ?? 'system')}"`)}${action('settings', 'settings')}${action('close', 'close-panel')}
      </div></header><div class="m2-tabs" role="tablist" aria-label="Context Viewer">${tabs}</div>`;
  }

  function pinBlock() {
    const current = Array.isArray(snapshot.recent) ? snapshot.recent.filter(item => typeof item?.id === 'string' && GUID.test(item.id)) : [];
    const recent = current.map(item => [item.id, [item.label || t('unknown'), item.preview, item.sampledAt && date(item.sampledAt)].filter(Boolean).join(' · ')]);
    return `<section class="m2-pin"><div class="m2-section-heading"><h3>${title('recent')}</h3>${host().status === 'pinned' ? `<button class="m2-link" type="button" data-action="unpin" data-focus="unpin">${title('unpin')}</button>` : ''}</div>
      <select data-control="recent" data-focus="recent" aria-label="${title('recent')}" ${current.length && !pending ? '' : 'disabled'}>${selectOptions([['', t(current.length ? 'choose' : 'recentEmpty')], ...recent], '')}</select>
      <div class="m2-pin-actions"><button class="m2-secondary" type="button" data-action="paste-pin" data-focus="paste-pin" ${pending ? 'disabled' : ''}>${icon('pin')}${title('pastePin')}</button><button class="m2-link" type="button" data-action="show-link" data-focus="show-link">${title('pinLink')}</button></div>
      ${link !== null ? `<form class="m2-deep-link" data-form="pin"><label class="m2-sr-only" for="m2-deep-link">${title('pinLink')}</label><input id="m2-deep-link" data-focus="link" type="text" spellcheck="false" autocomplete="off" placeholder="codex://threads/…" value="${escape(link)}"><button class="m2-secondary" type="submit" data-focus="pin-submit" ${pending ? 'disabled' : ''}>${title('pin')}</button></form>` : ''}
      </section>`;
  }

  function context() {
    const recent = usage();
    const used = recent.contextTokens;
    const limit = recent.contextWindow;
    const fraction = finite(used) && finite(limit) && limit > 0 ? Math.max(0, Math.min(100, used * 100 / limit)) : null;
    const remainder = finite(used) && finite(limit) && limit > 0 ? Math.max(0, limit - used) : null;
    const liveState = host().status === 'pinned' ? 'pinned' : ready() ? 'live' : 'unknown';
    return `<section class="m2-section m2-session"><div class="m2-section-heading"><h2>${title('context')}</h2><span class="m2-state ${liveState}">${title(liveState)}</span>${action('refresh', 'refresh')}</div>
      ${ready() ? `<div class="m2-context-meter"><div><span class="m2-caption">${title('contextUse')}</span><strong>${pct(fraction)}</strong><span class="m2-context-reading">${number(used)} / ${number(limit)} Token</span></div><svg class="m2-context-ring" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="25" fill="none" stroke="currentColor" stroke-width="4"/><circle class="m2-context-arc" cx="32" cy="32" r="25" pathLength="100" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-dasharray="${finite(fraction) ? fraction : 0} 100" transform="rotate(-90 32 32)"/>${finite(fraction) ? '' : '<path class="m2-context-question" d="M28 27a4 4 0 1 1 5 4c-1 .5-1 2-1 3m0 4h.01" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round"/>'}</svg></div>
      <dl class="m2-metric-row">${metric('left', number(remainder))}${metric('threadTotal', number(recent.totalTokens))}${metric('activeModel', activity().model || t('unknown'))}</dl>${sourceNote(recent.sampledAt)}` : unknown()}
      <div class="m2-actions">${nav('tokens')}${nav('requests')}${nav('history')}</div>${snapshot.workbenchEnabled ? `<p class="m2-caption">${escape(scopeText())}</p><div class="m2-actions">${dockButton('workspace','workspace')}${dockButton('companion','companion')}</div><div class="m2-actions">${dockButton('turnOverview','workspace-turns')}${dockButton(snapshot.summaryPinned ? 'unpinSummary' : 'pinSummary','toggle-summary')}</div><div class="m2-actions">${dockButton('copyThread','copy-link',!snapshot.scope?.bound)}${dockButton('returnHost','return-host')}<button type="button" class="m2-secondary" data-action="connection" data-focus="connection">${r('status')}</button></div>` : ''}</section>${pinBlock()}`;
  }

  function timeLeft(value) {
    const millis = timeValue(value) - Date.now();
    if (!finite(millis) || millis < 0) return '—';
    const mins = Math.floor(millis / 60_000);
    const days = Math.floor(mins / 1440);
    const hours = Math.floor((mins % 1440) / 60);
    return days > 0 ? `${days} ${t('days')} ${hours} ${t('hour')}` : hours > 0 ? `${hours} ${t('hour')} ${mins % 60} ${t('minute')}` : `${mins} ${t('minute')}`;
  }

  function quotaWindow(window, label, quota) {
    if (!window) return `<div class="m2-quota-window"><div class="m2-section-heading"><h3>${escape(label)}</h3><span class="m2-state unknown">${title('unknown')}</span></div><p class="m2-caption">${title('quotaMissing')}</p></div>`;
    const depleted = window.usedPercent === 100;
    const end = timeValue(window.resetsAt);
    const expired = finite(end) && end <= Date.now();
    const available = percent(window.usedPercent) ? 100 - window.usedPercent : null;
    const status = expired ? 'stale' : depleted ? 'exhausted' : available === null ? 'unknown' : 'quotaOk';
    const minutes = window.windowMinutes;
    const duration = finite(minutes) && minutes > 0 ? minutes % 1440 === 0 ? `${minutes / 1440} ${t('days')}` : minutes % 60 === 0 ? `${minutes / 60} ${t('hour')}` : `${minutes} ${t('minute')}` : null;
    const pace = finite(window.paceDeltaPercent) && !expired && !depleted ? window.paceDeltaPercent : null;
    const paceLabel = pace > 8 ? 'ahead' : pace < -8 ? 'behind' : 'steady';
    const estimate = !expired && !depleted && (finite(timeValue(window.estimatedExhaustionAt)) || finite(window.projectedRemainingTokens));
    const hoverText = [activity().model, window.pool, t('reset') + ' ' + date(window.resetsAt), t('sampled') + ' ' + date(window.sampledAt ?? quota.sampledAt)].filter(Boolean).join(' · ');
    const sampledAt = window.sampledAt ?? quota.sampledAt;
    return `<div class="m2-quota-window" title="${escape(hoverText)}"><div class="m2-section-heading"><h3>${escape(label)}${duration ? ` <span class="m2-duration">${escape(duration)}</span>` : ''}</h3><span class="m2-state ${status}">${title(status)}</span></div>
      <div class="m2-quota-reading"><strong>${pct(available)}</strong><span>${title('left')}</span></div>
      ${available === null ? '' : `<progress max="100" value="${available}" aria-label="${title('left')}"></progress>`}
      <dl class="m2-detail-list">${detail('reset', !expired && finite(end) ? `${date(window.resetsAt)} · ${timeLeft(end)}` : date(window.resetsAt))}${pace === null ? '' : detail('pace', `${t(paceLabel)} · ${number(pace, 1)} ${t('points')}`)}${estimate && finite(timeValue(window.estimatedExhaustionAt)) ? detail('exhaustion', `${date(window.estimatedExhaustionAt)} · ${timeLeft(window.estimatedExhaustionAt)}`) : ''}${estimate && finite(window.projectedRemainingTokens) ? detail('tokenEstimate', number(window.projectedRemainingTokens)) : ''}</dl>
      <div class="m2-provenance"><span>${escape(window.pool ?? t('unknown'))}</span>${sampledAt && sampledAt !== quota.sampledAt ? `<span>${title('sampled')} ${escape(date(sampledAt))}</span>` : ''}</div></div>`;
  }

  function quotaPage() {
    const quota = realQuota();
    const period = pref().quotaPeriod ?? 'auto';
    const windows = quotaProjection(quota, period);
    const status = { loading:'loading', indexing:'loading', unavailable:'unknown', error:'failed', failed:'failed', denied:'quotaDenied', forbidden:'quotaDenied', stale:'stale', pendingRestart:'quotaRestart', 'needs-restart':'quotaRestart' }[quota.sourceStatus];
    const values = windows.map((window, index) => quotaWindow(window, t(period === 'both' ? index === 0 ? 'short' : 'week' : period === 'auto' && window ? window.windowMinutes === 10080 || window.cycle === 'week' || window.cycle === 'weekly' ? 'week' : window.cycle === 'short' || finite(window.windowMinutes) && window.windowMinutes <= 1440 ? 'short' : 'period' : period), quota));
    const estimates = windows.some(window => window && timeValue(window.resetsAt) > Date.now() && window.usedPercent < 100 &&
      (finite(timeValue(window.estimatedExhaustionAt)) || finite(window.projectedRemainingTokens)));
    const scope = [activity().model, quota.accountScope, quota.planType].filter(value => typeof value === 'string' && value);
    const pools = [...new Set((Array.isArray(quota.windows) ? quota.windows : []).map(window => window?.pool).filter(pool => typeof pool === 'string' && pool))];
    return `<section class="m2-section"><div class="m2-section-heading"><h2>${title('quotaTitle')}</h2>${action('refresh', 'refresh')}</div>${sourceNote(quota.sampledAt)}
      <label class="m2-sr-only" for="m2-period">${title('period')}</label><select id="m2-period" data-pref="quotaPeriod" data-focus="period" class="m2-wide-control" title="${title('autoHelp')}">${selectOptions(choiceKeys(['auto','short','week','both']), period)}</select>
      ${status ? `<p class="m2-feedback" role="status">${title(status)}</p>` : ''}${snapshot.releaseReminder?.active ? `<p class="m2-caption m4-reminder" role="status">${r('reminderDue')} ${pct(snapshot.releaseReminder.remaining)}</p>` : ''}${!ready() ? unknown() : ''}${values.join('')}
      <p class="m2-caption">${title('account')} · ${escape(scope.length ? scope.join(' · ') : t('unknown'))}</p>
      ${pools.length ? `<details class="m2-caption" data-shared-pools><summary data-focus="shared-pools">${title('sharedPools')}</summary><ul>${pools.map(pool => `<li>${escape(pool)}</li>`).join('')}</ul></details>` : ''}
      ${estimates ? '' : `<p class="m2-caption">${title('noEstimate')}</p>`}<p class="m2-caption">${title('quotaHelp')} ${title('nextRefresh')}</p></section>`;
  }

  const requestRows = (report = ledger()) => Array.isArray(report.requests) ? report.requests.filter(row => row && typeof row === 'object') : [];
  const ledgerNote = (list = true) => snapshot.ledger ? `<p class="m2-caption">${title('ledgerScope')}${snapshot.ledger.coverage === 'partial' ? ` · ${title('partialLedger')}` : ''}${list && snapshot.ledger.requestsTruncated ? ` · ${title('truncated')}` : ''}</p>` : '';

  function filterControls(rows, requests) {
    const labels = new Map((Array.isArray(ledger().accounts) ? ledger().accounts : []).filter(entry => entry?.id && entry?.label).map(entry => [entry.id, entry.label]));
    const accounts = [...new Set([...labels.keys(), ...rows.map(accountKey)].filter(value => typeof value === 'string' && value.length > 0 && value !== 'all'))];
    const select = (label, key, opts) => `<label><span>${title(label)}</span><select data-filter="${key}" data-focus="filter-${key}">${selectOptions(opts, filters[key])}</select></label>`;
    return `<div class="m2-filters">${select('source','source',[['all',t('all')],['desktop',t('desktop')],['cli',t('cliShort')],['unknown',t('unknown')]])}${select('account','account',[['all',t('accountAll')],['unassigned',t('unassigned')], ...accounts.map(account => [account, labels.get(account) ?? account])])}${requests ? select('status','status',choiceKeys(['all','success','errors'])) + select('sort','sort',choiceKeys(['time','tokens','cost','duration','speed'])) : ''}</div>`;
  }

  const pricingForLedger = () => activity().pricing?.model ? activity().pricing : ledger().pricing ?? activity().pricing ?? {};

  function priceInfo(totals, rows = []) {
    const pricing = pricingForLedger();
    const coverage = finite(totals.requestsMissingUsage) && finite(totals.requests) ? `${number(totals.requests - totals.requestsMissingUsage)} / ${number(totals.requests)}` : '—';
    const reasons = [...new Set(rows.filter(row => !finite(row.estimatedUsd)).map(row => reasonLabel(row.unpricedReason)).filter(Boolean))];
    return `<dl class="m2-metric-row cost">${metric('reference', cost(totals.estimatedUsd), '', true)}${metric('savings', cost(totals.cacheSavingsUsd))}${metric('actual', cost(pricing.subscriptionPaidUsd))}</dl>
      <dl class="m2-detail-list">${detail('priced', number(totals.pricedRequests))}${detail('unpriced', number(totals.unpricedRequests))}${detail('usageCoverage', coverage)}${reasons.length ? detail('priceMissing', reasons.map(t).join(' · ')) : ''}${detail('priceSource', [pricing.version, pricing.currency].filter(Boolean).join(' · ') || t('unknown'))}${pricing.model ? detail('priceScope', pricing.model) : ''}${finite(pricing.inputUsdPerMillion) ? detail('input', `${cost(pricing.inputUsdPerMillion)} ${t('perMillion')}`) : ''}${finite(pricing.cachedInputUsdPerMillion) ? detail('cache', `${cost(pricing.cachedInputUsdPerMillion)} ${t('perMillion')}`) : ''}${finite(pricing.outputUsdPerMillion) ? detail('output', `${cost(pricing.outputUsdPerMillion)} ${t('perMillion')}`) : ''}</dl>`;
  }

  function listRows(rows, mode = 'requests') {
    if (!rows.length) return `<p class="m2-caption m2-empty-note">${title(requestRows().length ? 'noRows' : 'noRecorded')}</p>`;
    const accounts = new Map((Array.isArray(ledger().accounts) ? ledger().accounts : []).map(entry => [entry.id, entry.label]));
    return `<ul class="m2-records">${rows.slice(0, page).map(row => {
      const stateLabels = { observed:'recorded', succeeded:'success', failed:'unsuccessful', aborted:'aborted', running:'running' };
      const key = stateLabels[row.status] ?? 'unknown';
      const source = row.source === 'desktop' ? 'desktop' : row.source === 'cli' ? 'cliShort' : 'unknown';
      return `<li><div class="m2-record-title"><strong>${escape(row.model || t('unknown'))}</strong><span>${escape(date(row.at ?? row.startedAt))}</span></div>
        <div class="m2-record-summary"><span class="m2-state ${key}">${title(key)}</span><span>${title(source)}</span><span>${escape(accounts.get(accountKey(row)) ?? (accountKey(row) ? t('account') : t('unassigned')))}</span>${finite(row.totalTokens) ? `<strong>${number(row.totalTokens)} Token</strong>` : ''}</div>
        ${mode === 'speed' ? `<span class="m2-record-values">${finite(row.tokensPerSecond) ? `${number(row.tokensPerSecond, 1)} Token/s` : '—'}</span>` : `<span class="m2-record-values">${title('input')} ${number(row.inputTokens)} · ${title('cache')} ${number(row.cachedInputTokens)} · ${title('output')} ${number(row.outputTokens)}</span>`}
        <span class="m2-record-values">${title('cost')} ${cost(row.estimatedUsd)}${reasonLabel(row.unpricedReason) ? ` (${title(reasonLabel(row.unpricedReason))})` : ''}${finite(row.latencyMs) ? ` · ${title('duration')} ${number(row.latencyMs / 1000, 2)} s` : ''}${mode !== 'speed' && finite(row.tokensPerSecond) ? ` · ${number(row.tokensPerSecond, 1)} Token/s` : ''}</span></li>`;
    }).join('')}</ul>${rows.length > page ? `<button type="button" class="m2-secondary" data-action="next-page" data-focus="next-page">${title('moreRows')}</button>` : ''}`;
  }

  function usagePage() {
    const rows = requestRows();
    const selected = usageView ?? ({ tokens:'statistics', models:'byModel', cost:'reference', requests:'requests' }[pref().usageView]) ?? 'statistics';
    const date = new Date();
    const since = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
    const filtered = requestSelection(rows, {
      ...filters, status: selected === 'requests' ? filters.status : 'all',
      priceRange: selected === 'reference' ? filters.priceRange : 'all', since
    });
    const pricing = pricingForLedger();
    const estimatedRows = selected === 'reference' && costMode !== 'matchedMode' ? filtered.map(row => {
      if (costMode === 'mixedMode' && finite(row.estimatedUsd)) return row;
      return referencePrice(row, pricing);
    }) : filtered;
    const fullTotals = (selected === 'statistics' || selected === 'reference' && costMode === 'matchedMode' && filters.priceRange === 'all') ? ledgerSummary(ledger(), filters) : null;
    const totals = fullTotals ?? usageSummary(estimatedRows);
    const recorded = usage();
    const defaultButton = `<button type="button" class="m2-link" data-action="save-usage" data-focus="save-usage">${title('defaultView')}</button>`;
    let body;
    if (selected === 'byModel') {
      const grouped = new Map();
      const modelScopes = ledger().models;
      const modelRows = Array.isArray(modelScopes) ? modelScopes.filter(row => row?.totals && matchesScope(row, filters.source, filters.account)) : filtered;
      for (const row of modelRows) {
        const group = row.model || t('unknown');
        if (!grouped.has(group)) grouped.set(group, []);
        grouped.get(group).push(row);
      }
      const groups = [...grouped].map(([model, records]) => [model, Array.isArray(modelScopes) ? ledgerSummary({ scopes:records }) : usageSummary(records)]);
      groups.sort(([,a], [,b]) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0));
      body = groups.length ? `<ul class="m2-records">${groups.map(([model, report]) => `<li><div class="m2-record-title"><strong>${escape(model)}</strong><span>${number(report.totalTokens)} Token</span></div><span class="m2-caption">${title('count')} ${number(report.requests)}</span></li>`).join('')}</ul>` : `<p class="m2-caption">${title('noRows')}</p>`;
    } else if (selected === 'reference') {
      body = `<label class="m2-row-field"><span>${title('time')}</span><select data-filter="priceRange" data-focus="price-range">${selectOptions([['all',t('fullRange')],['current',t('currentRange')]], filters.priceRange)}</select></label><label class="m2-row-field"><span>${title('costMode')}</span><select data-control="cost-mode" data-focus="cost-mode">${selectOptions(choiceKeys(['matchedMode','mixedMode','referenceMode']), costMode)}</select></label>${priceInfo(totals, estimatedRows)}<p class="m2-caption">${title('costHelp')}</p>`;
    } else if (selected === 'requests') {
      body = listRows(filtered);
    } else {
      const ratio = finite(totals.cachedInputTokens) && finite(totals.inputTokens) && totals.inputTokens > 0 ? 100 * totals.cachedInputTokens / totals.inputTokens : null;
      body = `<dl class="m2-metric-row">${metric('input', number(totals.inputTokens))}${metric('cache', number(totals.cachedInputTokens))}${metric('output', number(totals.outputTokens))}</dl><dl class="m2-detail-list">${detail('cacheRate', pct(ratio))}${detail('threadTotal', number(recorded.totalTokens))}${detail('count', number(totals.requests))}</dl>${totals.requests ? '' : `<p class="m2-caption">${title(rows.length ? 'noRows' : 'noRecorded')}</p>`}${priceInfo(totals)}`;
    }
    return `<section class="m2-section"><div class="m2-section-heading"><h2>${title('tokens')}</h2>${action('refresh','refresh')}</div>
      <div class="m2-usage-nav"><label><span>${title('ledger')}</span><select data-control="usage-view" data-focus="usage-view">${selectOptions(choiceKeys(['statistics','byModel','reference','requests']), selected)}</select></label>${defaultButton}</div>
      ${ledgerReady() ? ledgerNote(!fullTotals && !(selected === 'byModel' && Array.isArray(ledger().models))) + filterControls(rows, selected === 'requests') + body + sourceNote(ledger().sampledAt ?? recorded.sampledAt) : unknown()}</section>`;
  }

  function requestPage() {
    const report = Array.isArray(ledger().inflight) ? ledger() : activity();
    const all = requestRows();
    const inflight = Array.isArray(report.inflight) ? report.inflight.filter(row => row && typeof row === 'object').map(row => ({ ...row, status:'running', at:row.startedAt ?? row.at })) : [];
    const rows = [...inflight, ...all];
    const filtered = requestSelection(rows, { ...filters, priceRange: 'all' });
    return `<section class="m2-section"><div class="m2-section-heading"><h2>${title('requests')}</h2>${action('refresh','refresh')}</div>${ledgerReady() ? ledgerNote() + filterControls(rows, true) + listRows(filtered) + sourceNote(ledger().sampledAt ?? usage().sampledAt) : unknown()}</section>`;
  }

  function speedPage() {
    const value = activity().speed ?? {};
    const rows = requestRows(activity()).filter(row => finite(row.tokensPerSecond) || finite(row.latencyMs));
    const turns = Array.isArray(activity().speedSamples) ? activity().speedSamples.filter(row => row?.scope === 'turn' &&
      [row.tokensPerSecond, row.latencyMs, row.timeToFirstTokenMs].some(finite)) : [];
    const basis = { 'client-observed-turn':'measuredTurn', 'logged-turn-duration':'durationTurn', 'reported-rate':'reportedTurn' }[value.basis];
    const millis = value => finite(value) ? `${number(value / 1000, 2)} s` : '—';
    const rate = sample => finite(sample.tokensPerSecond) ? `${number(sample.tokensPerSecond, 1)} Token/s` : '—';
    const turnRows = turns.length ? `<h3>${title('recentTurns')}</h3><ul class="m2-records">${turns.slice(0,page).map(turn => `<li><div class="m2-record-title"><strong>${escape(turn.model ?? t('unknown'))}</strong><span>${escape(date(turn.sampledAt))}</span></div><span class="m2-record-values">${title('turnRate')} ${rate(turn)} · ${title('ttft')} ${millis(turn.timeToFirstTokenMs)} · ${title('duration')} ${millis(turn.latencyMs)}</span></li>`).join('')}</ul>${turns.length > page ? `<button type="button" class="m2-secondary" data-action="next-page" data-focus="next-page">${title('moreRows')}</button>` : ''}` : '';
    const known = [value.tokensPerSecond, value.timeToFirstTokenMs, value.latencyMs].some(finite);
    return `<section class="m2-section"><div class="m2-section-heading"><h2>${title('speed')}</h2>${action('refresh','refresh')}</div>${!ready() ? unknown() : `<p class="m2-caption">${title('latestSpeed')}</p><dl class="m2-metric-row">${metric(value.scope === 'turn' ? 'turnRate' : 'tps', rate(value), '', true)}${metric('ttft', millis(value.timeToFirstTokenMs))}${metric('duration', millis(value.latencyMs))}</dl>
      ${basis ? `<p class="m2-caption" data-speed-basis="${escape(value.basis)}">${title(basis)}</p>` : ''}<dl class="m2-detail-list">${detail('activeModel', value.model ?? activity().model)}</dl>${turnRows}${rows.length ? `<h3>${title('recentRecords')}</h3>${listRows(rows,'speed')}` : ''}${known || turns.length || rows.length ? '' : `<p class="m2-caption">${title('noSpeed')}</p>`}${sourceNote(value.sampledAt ?? usage().sampledAt)}`}</section>`;
  }

  function historyPage() {
    const changes = Array.isArray(activity().changes) ? activity().changes.filter(change => change && typeof change === 'object') : [];
    const kindLabel = kind => ({ compaction:'compaction', compacted:'compaction', trim:'context_trim', context_trim:'context_trim', injection:'injection', model_change:'model_change', model:'model_change', context_drop:'context_drop' }[kind] ?? 'unknown');
    return `<section class="m2-section"><div class="m2-section-heading"><h2>${title('history')}</h2>${action('refresh','refresh')}</div>${!ready() ? unknown() : changes.length ? `<ul class="m2-records">${changes.slice(0,page).map(change => `<li><div class="m2-record-title"><strong>${title(kindLabel(change.kind))}</strong><span>${escape(date(change.at))}</span></div></li>`).join('')}</ul>${changes.length > page ? `<button type="button" class="m2-secondary" data-action="next-page" data-focus="next-page">${title('moreRows')}</button>` : ''}` : `<p class="m2-caption">${title('noChanges')}</p>`}${ready() ? sourceNote(usage().sampledAt) : ''}</section>`;
  }

  function modelsPage() {
    const data = activity();
    return `<section class="m2-section"><h2>${title('models')}</h2><p class="m2-caption">${title('hostModelHelp')}</p><dl class="m2-detail-list">${detail('hostModel', data.model)}${detail('cwd', data.cwd)}</dl><div class="m2-actions"><button type="button" class="m2-secondary" data-action="model-budget" data-focus="model-budget">${r('modelWindow')}</button>${nav('cli')}${nav('quota')}</div></section>`;
  }

  const releaseSettings = createReleaseSettings({
    invoke:api.invoke,
    setPrefs:api.setPrefs,
    onNavigate: destination => {
      navigate(destination === 'accounts' ? 'quota' : destination);
      const pools = root.querySelector('[data-shared-pools]');
      if (destination === 'accounts' && pools) {pools.open = true;pools.querySelector('summary')?.focus();}
    },
  });
  const settingsPage = () => '<div data-release-settings></div>';

  function cliPage() {
    const cwd = cliInfo?.directory ?? activity().cwd;
    const models = [...new Set([cliInfo?.model, activity().model].filter(value => typeof value === 'string' && value.length > 0))];
    return `<section class="m2-section"><h2>${title('cli')}</h2><p class="m2-caption">${title(!cliInfo ? 'loading' : cliInfo.available ? 'cliDescription' : 'cliMissing')}</p>${cliInfo?.available ? `<p class="m2-caption">${title('cliLogin')}</p>` : ''}
      <dl class="m2-detail-list">${detail('cwd', cwd)}${detail('version', cliInfo?.version)}</dl>
      <label class="m2-row-field"><span>${title('cliModel')}</span><select data-control="cli-model" data-focus="cli-model">${selectOptions([['',t('defaultModel')], ...models.map(value => [value,value])],cliModel)}</select></label>
      ${cliConfirm ? `<div class="m2-cli-confirm"><code>${escape(`codex${cliModel ? ` --model ${cliModel}` : ''}`)}</code><div class="m2-actions"><button type="button" class="m2-primary" data-action="launch-cli" data-focus="launch-cli" ${pending ? 'disabled' : ''}>${title('confirm')}</button><button type="button" class="m2-secondary" data-action="cancel-cli" data-focus="cancel-cli">${title('cancel')}</button></div></div>` : `<div class="m2-actions"><button type="button" class="m2-primary" data-action="confirm-cli" data-focus="confirm-cli" ${cliInfo?.available && cwd && !pending ? '' : 'disabled'}>${icon('cli')}${title('launch')}</button><button type="button" class="m2-secondary" data-action="model-budget" data-focus="model-budget">${r('modelWindow')}</button></div>`}</section>`;
  }

  const screens = { context, quota: quotaPage, tokens: usagePage, requests: requestPage, speed: speedPage, history: historyPage, models: modelsPage, settings: settingsPage, cli: cliPage };
  root.classList.add('m2-panel');
  root.setAttribute('aria-label', 'Codex Context Viewer');

  function paint(force = false) {
    const settingsOptions = {locale:locale(),preferences:pref(),snapshot,
      onDock:snapshot.workbenchEnabled ? dockPanel : null,
      docks:[['workspace','workspace'],['companion','companion'],['browser','open-browser']]};
    const state = [route, locale(), pref(), snapshot.identity, snapshot.recent, snapshot.workbenchEnabled, snapshot.summaryPinned, snapshot.scope, snapshot.viewerVersion, snapshot.releaseReminder, route === 'tokens' || route === 'requests' ? snapshot.ledger : null, page, filters, usageView, costMode, cliInfo, cliConfirm, pending, feedback, error, route === 'quota' ? Math.floor(Date.now() / 60000) : null];
    const signature = JSON.stringify(state);
    if (!force && lastSignature === signature) { if(route==='settings') releaseSettings.update(settingsOptions); return; }
    lastSignature = signature;
    const previous = root.querySelector('.m2-panel-scroll');
    if (previous) scroll.set(previous.dataset.route, previous.scrollTop);
    const poolsOpen = root.querySelector('[data-shared-pools]')?.open;
    const activeElement = root.contains(document.activeElement) ? document.activeElement : null;
    const activeFocus = activeElement?.dataset.focus;
    const selection = activeElement?.matches('input, textarea') ? [activeElement.selectionStart, activeElement.selectionEnd] : null;
    const detail = DETAIL_ROUTES.has(route) && route !== 'settings';
    root.innerHTML = `${header()}${summaryStrip()}<div class="m2-panel-scroll" data-route="${route}"><div id="m2-pane" role="tabpanel" aria-labelledby="m2-tab-${panelRoute(route).tab}">${detail ? `<button class="m2-back" data-route="context" data-focus="back" type="button"><span aria-hidden="true">${icon('chevron')}</span>${title('back')}</button>` : ''}${screens[route]()}</div></div>
      ${feedback || pending ? `<div class="m2-feedback ${error ? 'is-error' : ''}" role="status">${title(feedback || (pending === 'pin' ? 'pinning' : 'refreshing'))}<button type="button" data-action="dismiss-feedback" aria-label="${title('close')}">${icon('close')}</button></div>` : ''}`;
    const body = root.querySelector('.m2-panel-scroll');
    if (route === 'settings') {
      root.querySelector('[data-release-settings]').append(releaseSettings.node);
      releaseSettings.update(settingsOptions);
    }
    if (body) body.scrollTop = scroll.get(route) ?? 0;
    const pools = root.querySelector('[data-shared-pools]');
    if (pools && poolsOpen) pools.open = true;
    if (activeFocus) {
      const next = [...root.querySelectorAll('[data-focus]')].find(item => item.dataset.focus === activeFocus);
      next?.focus({ preventScroll: true });
      if (selection && selection[0] !== null && next?.setSelectionRange) next.setSelectionRange(...selection);
    }
  }

  function speak(key, problem = false) {
    feedback = key;
    error = problem;
    paint(true);
  }

  async function perform(kind, command, args, success, failure, onSuccess) {
    if (pending) return;
    pending = kind;
    feedback = '';
    error = false;
    paint(true);
    try {
      const result = await api.invoke(command, args);
      if (result === false || result?.launched === false) throw new Error(failure);
      onSuccess?.(result);
      feedback = success;
    } catch {
      feedback = failure;
      error = true;
    } finally {
      pending = '';
      paint(true);
    }
  }

  async function fetchCli() {
    cliIdentity = host().bindingGeneration;
    const request = ++cliRequest;
    let value;
    try { value = await api.invoke('gate_cli_info', {}); }
    catch { value = { available: false }; }
    if (request !== cliRequest) return;
    cliInfo = value ?? { available: false };
    if (route === 'cli') paint(true);
  }

  function navigate(destination) {
    const next = panelRoute(destination).route;
    if (next !== route) {
      feedback = '';
      page = TABLE_PAGE;
      cliConfirm = false;
    }
    route = next;
    if (destination === 'cache') usageView = 'statistics';
    if (route === 'cli') void fetchCli();
    paint(true);
  }

  function validLink(value) {
    const prefix = 'codex://threads/';
    return typeof value === 'string' && value.startsWith(prefix) && GUID.test(value.slice(prefix.length));
  }

  function pinInput(value) {
    const code = typeof value === 'string' ? value.trim() : '';
    if (!validLink(code)) {
      speak('badLink', true);
      return;
    }
    return perform('pin','gate_pin',{ link: code },'pinAck','badLink',() => { link = null; });
  }

  async function changePrefs(patch, success) {
    try { await api.setPrefs(patch); }
    catch { speak('failed', true); return; }
    if (success) speak(success);
    else paint(true);
  }

  root.addEventListener('input', event => {
    if (event.target.id === 'm2-deep-link') link = event.target.value;
  });
  root.addEventListener('submit', event => {
    if (event.target.dataset.form === 'pin') {
      event.preventDefault();
      void pinInput(link);
    }
  });
  root.addEventListener('change', event => {
    const { pref, filter, control } = event.target.dataset;
    const value = event.target.value;
    if (pref) {
      void changePrefs({ [pref]: pref === 'orbVisible' ? value === 'true' : value });
    } else if (filter) {
      filters[filter] = value;
      page = TABLE_PAGE;
      paint(true);
    } else if (control === 'recent' && GUID.test(value)) {
      void perform('pin','gate_pin_recent',{ id: value },'pinAck','badLink');
    } else if (control === 'usage-view') {
      usageView = value;
      page = TABLE_PAGE;
      paint(true);
    } else if (control === 'cost-mode') {
      costMode = value;
      paint(true);
    } else if (control === 'cli-model') cliModel = value;
  });
  async function dockPanel(dock) {
    const target = dock === 'workspace-turns' ? 'workspace' : dock;
    const destination = dock === 'workspace-turns' ? 'turns' : route;
    try {
      await api.invoke('gate_m3_action',{action: target, route: destination, state: captureViewState()});
      if (dock === 'copy-link') speak('linkCopied');
    } catch { speak('failed', true); }
  }
  root.addEventListener('click', async event => {
    const button = event.target.closest?.('button');
    if (!button || !root.contains(button)) return;
    if (button.dataset.route) { navigate(button.dataset.route); return; }
    const command = button.dataset.action;
    const dock = button.dataset.dock ?? (command === 'dock-workspace' ? 'workspace' : command === 'summary-off' ? 'toggle-summary' : null);
    if (dock) { await dockPanel(dock); return; }
    if (command === 'close-panel') { try { await api.action('close-panel'); } catch { speak('failed', true); } return; }
    if (command === 'settings') { navigate('settings'); return; }
    if (['about','connection','model-budget'].includes(command)) {
      navigate('settings');
      releaseSettings.pick({about:'updates',connection:'local','model-budget':'context'}[command]);
      return;
    }
    if (command === 'cycle-theme') {
      const themes = ['system','light','dark'];
      await changePrefs({ theme: themes[(themes.indexOf(pref().theme ?? 'system') + 1) % themes.length] });
    }
    if (command === 'refresh') await perform('refresh','gate_refresh',{},'updated','failed');
    if (command === 'unpin') await perform('pin','gate_unpin',{},'unpinAck','failed');
    if (command === 'paste-pin') {
      try { await pinInput(await api.invoke('gate_paste_link', {})); }
      catch { link ??= ''; speak('clipboardFailed', true); root.querySelector('#m2-deep-link')?.focus(); }
    }
    if (command === 'show-link') { link ??= ''; paint(true); root.querySelector('#m2-deep-link')?.focus(); }
    if (command === 'next-page') { page += TABLE_PAGE; paint(true); }
    if (command === 'save-usage') await changePrefs({ usageView: { statistics:'tokens', byModel:'models', reference:'cost', requests:'requests' }[usageView] ?? pref().usageView ?? 'tokens' }, 'defaultSaved');
    if (command === 'dismiss-feedback') { feedback = ''; paint(true); }
    if (command === 'confirm-cli' || command === 'cancel-cli') { cliConfirm = command === 'confirm-cli'; paint(true); }
    if (command === 'launch-cli') await perform('cli','gate_cli_launch',{ directory: cliInfo?.directory ?? activity().cwd, model: cliModel || null },'launched','cliFailed',() => { cliConfirm = false; });
  });
  root.addEventListener('keydown', event => {
    const tab = event.target.closest?.('[role="tab"]');
    if (tab && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {
      event.preventDefault();
      const from = TAB_ROUTES.indexOf(tab.dataset.route);
      const idx = event.key === 'Home' ? 0 : event.key === 'End' ? 3 : (from + (event.key === 'ArrowLeft' ? 3 : 1)) % 4;
      navigate(TAB_ROUTES[idx]);
      root.querySelector(`#m2-tab-${TAB_ROUTES[idx]}`)?.focus();
    }
  });

  paint();
  return {
    navigate,
    update(value) {
      snapshot = value ?? {};
      applyHandoff(snapshot.viewState);
      if (route === 'cli' && cliIdentity !== host().bindingGeneration) {
        cliInfo = undefined;
        cliConfirm = false;
        void fetchCli();
      }
      paint();
    },
    focus() {
      root.querySelector('#panel-title')?.focus({ preventScroll: true });
      Promise.resolve(api.action('panel-focused')).catch(() => {});
    },
    closeTransient() {
      if (!cliConfirm && !feedback && !(route === 'context' && link !== null)) return false;
      if (!cliConfirm && !feedback && route === 'context') link = null;
      cliConfirm = false;
      feedback = '';
      paint(true);
      return true;
    }
  };
}
