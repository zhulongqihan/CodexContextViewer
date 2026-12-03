import { createReleaseSettings } from './m4-settings.mjs';
import { releaseLabel } from './m4-labels.mjs';
import { connectionStatus, createQuickMatch, matchLabel } from './connection.mjs';
import { quotaHistory, quotaWindows } from './quotas.mjs';
import { patchChildren, rememberSurfaceView, surfaceVisible } from './live-dom.mjs';
import { compactTokens, precisionReading, usdReading } from './readings.mjs';

const TAB_ROUTES = ['context', 'quota', 'tokens', 'speed'];
const TAB_LABELS = { context:'chatTab', quota:'quotaTab', tokens:'usageTab', speed:'speedTab' };
const DETAIL_ROUTES = new Set(['requests', 'history', 'cli']);
const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TABLE_PAGE = 8;

const copy = {
  chatTab:['会话','對話','Chat'], quotaTab:['额度','額度','Quota'], usageTab:['用量','用量','Usage'], speedTab:['速度','速度','Speed'],
  moreActions:['更多','更多','More'], workspaceHome:['打开工作台','開啟工作台','Open workspace'],
  quotaRemaining:['剩余额度','剩餘額度','Quota left'], contextLeft:['还可用 {value} Token','還可用 {value} Token','{value} tokens left'],
  latestAverage:['上一轮平均速度','上一輪平均速度','Last turn average'], lastReported:['上一轮上报速度','上一輪回報速度','Last reported rate'],
  waitIncluded:['含等待','含等待','Includes waiting'], sessionEstimate:['本会话参考费用','本對話參考費用','Estimated chat cost'],
  localTotal:['本机累计','本機累計','Local total'], localSlice:['本机近期记录','本機近期記錄','Recent local records'],
  chatTotal:['本会话累计','本對話累計','Chat total'], chatSlice:['本会话近期记录','本對話近期記錄','Recent chat records'],
  realZero:['已记录为 0','已記錄為 0','Recorded zero'],
  unreported:['未上报','未回報','Not reported'], missingRate:['缺费率','缺費率','Missing rate'],
  notEntered:['未填写','未填寫','Not entered'],
  settingsBack:['返回','返回','Back'],
  sampledLast:['上次采样','上次取樣','Last sampled'], notReported:['暂无报告','暫無回報','Not reported yet'],
  quotaHistorical:['上次剩余','上次剩餘','Last available'], openFullFallback:['旁边放不下，可打开独立全页。','旁邊放不下，可開啟獨立全頁。','No space beside Codex. Open the workspace instead.'],
  findChat:['查找会话','尋找對話','Find a chat'], chatSearch:['搜索项目或会话摘要','搜尋專案或對話摘要','Search projects or chat previews'],
  searchOlder:['查找更早会话','尋找更早對話','Browse older chats'], searching:['正在查找…','正在尋找…','Looking for chats…'],
  noChats:['没有匹配的会话','沒有相符的對話','No matching chats'], searchFailed:['暂时找不到会话。请再试一次。','暫時找不到對話。請再試一次。','Chats could not be loaded. Try again.'],
  loadOlder:['加载更多会话','載入更多對話','Load more chats'], chooseThenPin:['选中后可固定到这个窗口。','選取後可固定至此視窗。','Select a chat, then pin it to this window.'],
  pinnedTo:['已固定到','已固定至','Pinned to'], pinFailed:['还没找到这条会话的记录，请重试或选择另一条。','還沒找到此對話的記錄，請重試或選擇另一條。','The record could not be confirmed yet. Retry or choose another chat.'],
  pickerBack:['返回会话','返回對話','Back to chat'], usageBack:['返回用量','返回用量','Back to usage'],
  historyIndexing:['历史会话仍在整理，可以稍后再查。','歷史對話仍在整理，可以稍後再查。','Older chats are still being indexed. Search again in a moment.'],
  accountHub:['打开账号与共享池','開啟帳號與共用池','Open accounts and pools'], modeChange:['会话模式切换','對話模式切換','Chat mode changed'],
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
  exhausted: ['已耗尽', '已用盡', 'Exhausted'], stale: ['待更新', '待更新', 'Awaiting update'],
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
  measuredTurn: ['按这轮开始到结束的时间计算，含等待。', '按這輪開始至結束的時間計算，含等待。', 'Measured across the whole turn, including waiting.'],
  durationTurn: ['按 Codex 记录的本轮耗时计算。', '按 Codex 記錄的本輪耗時計算。', 'Based on the turn duration recorded by Codex.'],
  reportedTurn: ['该速度由本地日志直接上报。', '此速度由本機日誌直接回報。', 'This rate is reported directly in the local log.'],
  recentTurns: ['最近完成轮次', '最近完成輪次', 'Recent completed turns'], turnRate: ['轮次平均速度', '輪次平均速度', 'Turn-average rate'],
  compaction: ['上下文压缩', '上下文壓縮', 'Context compacted'], context_trim: ['上下文裁剪', '上下文裁剪', 'Context trimmed'],
  injection: ['上下文注入', '上下文注入', 'Context injected'], model_change: ['模型切换', '模型切換', 'Model changed'],
  context_drop: ['占用下降，原因未知', '佔用下降，原因未知', 'Usage dropped, cause unknown'],
  hostModel: ['宿主上报模型', '宿主回報模型', 'Model reported by Codex'],
  hostModelHelp: ['此处显示本地记录中的模型。需要修改宿主模型时，请在 Codex 内选择。', '此處顯示本機記錄中的模型。需要修改宿主模型時，請在 Codex 內選擇。', 'Shows the model in local records. Choose a different host model in Codex.'],
  cliModel: ['CLI 模型', 'CLI 模型', 'CLI model'], defaultModel: ['CLI 默认模型', 'CLI 預設模型', 'CLI default model'],
  cliMissing: ['未检测到可启动的 Codex CLI。', '未偵測到可啟動的 Codex CLI。', 'No launchable Codex CLI was found.'],
  cliDescription: ['确认项目与模型后，在新终端打开 Codex。', '確認專案與模型後，在新終端開啟 Codex。', 'Review the project and model to open Codex in a new terminal.'],
  cliSandbox:['项目权限','專案權限','Project permissions'], cliReadOnly:['只读沙箱','唯讀沙箱','Read-only sandbox'],
  cliNeedsChat:['先识别或固定一条会话，再从该项目启动。','先辨識或固定對話，再從該專案啟動。','Identify or pin a chat to use its project.'],
  cliProjectGone:['找不到项目目录。请检查目录是否已移动或删除。','找不到專案資料夾。請檢查資料夾是否已移動或刪除。','The project folder is missing. Check whether it moved.'],
  cliModelInvalid:['模型名称不受支持。请改用 CLI 默认模型。','模型名稱不受支援。請改用 CLI 預設模型。','The model name is invalid. Try the CLI default.'],
  cliSwitched:['当前会话已切换。请回到此会话再试。','目前對話已切換。請返回此對話再試。','The active chat changed. Return to this chat and try again.'],
  cliPermission:['无法打开终端。请检查 Windows 权限后重试。','無法開啟終端。請檢查 Windows 權限後再試。','Could not open a terminal. Check Windows permissions and try again.'],
  cliLogin: ['沿用本机 CLI 登录态，以只读工作区模式启动。', '沿用本機 CLI 登入狀態，以唯讀工作區模式啟動。', 'Uses your local CLI sign-in and starts with read-only workspace access.'],
  cwd: ['工作目录', '工作目錄', 'Working directory'], version: ['CLI 版本', 'CLI 版本', 'CLI version'],
  launch: ['启动 CLI', '啟動 CLI', 'Launch CLI'], confirm: ['确认启动 CLI', '確認啟動 CLI', 'Launch Codex CLI'], cancel: ['取消', '取消', 'Cancel'],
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
  const route = value === 'cache' || value === 'usage' ? 'tokens' : value === 'account' ? 'quota' : value === 'models' ? 'settings' : value;
  if (TAB_ROUTES.includes(route)) return { route, tab: route };
  return { route: DETAIL_ROUTES.has(route) || route === 'settings' ? route : 'context', tab: route === 'requests' ? 'tokens' : 'context' };
}

const accountKey = row => row.accountId ?? (row.account && !['unknown', 'unassigned'].includes(row.account) ? row.account : null);
const matchesScope = (row, source, account) => (source === 'all' || row.source === source) &&
  (account === 'all' || (account === 'unassigned' ? !accountKey(row) : accountKey(row) === account));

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
    missingRateRequests: rows.filter(row => missingRate(row.unpricedReason)).length,
    requestsMissingUsage: rows.filter(row => row.unpricedReason === 'usage-incomplete').length,
    requestsMissingUsage: rows.filter(row => ![row.inputTokens, row.cachedInputTokens, row.outputTokens, row.totalTokens].every(finite)).length
  };
}

const missingRate = reason => ['model-price-unknown','cache-write-price-unknown'].includes(reason);
const totalRateReason = totals => totals?.missingRateRequests > 0 ? 'model-price-unknown' : null;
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
  let settingsReturn = 'context';
  let paidDraft;
  let pending = '';
  let feedback = '';
  let error = false;
  let page = TABLE_PAGE;
  const filters = { source: 'all', account: 'all', status: 'all', sort: 'time', priceRange: 'all' };
  let usageView;
  let costMode = 'matchedMode';
  let receivedHandoff = '';
  let moreOpen = false;
  let pickerOpen = false;
  let query = '';
  let results = null;
  let selectedChat = null;
  let queryTimer;
  let querySerial = 0;
  let searching = false;
  let searchError = false;
  let searchSuspended = false;
  let receivedRestore = false;
  let requestedPin = null;
  let confirmedPin = null;
  let pinFailureTimer;
  let pinMessage = '';
  let companionBlocked = false;
  const scroll = new Map();
  const pages = new Map();
  const template = root.ownerDocument.createElement('template');
  const pref = () => api.prefs?.() ?? {};
  const locale = () => api.locale?.() ?? pref().locale ?? 'zh-CN';
  const t = key => copy[key]?.[locale() === 'en' ? 2 : locale() === 'zh-TW' ? 1 : 0] ?? key;
  const r = key => escape(releaseLabel(locale(),key));
  const icon = key => api.icon?.(key) ?? '';
  const number = (value, decimals = 0) => finite(value) ? new Intl.NumberFormat(locale(), { maximumFractionDigits: decimals }).format(value) : '—';
  const recordedNumber = value => finite(value) ? number(value) : t('unreported');
  const cost = (value, currency = 'USD') => finite(value) ? new Intl.NumberFormat(locale(), { style: 'currency', currency, maximumFractionDigits: 6 }).format(value) : t('unreported');
  const estimatedCost = (value, reason) => {
    if (finite(value)) return cost(value);
    const key = reasonLabel(reason);
    return key === 'modelRateMissing' || key === 'cacheRateMissing' ? t('missingRate') : key ? t(key) : t('unreported');
  };
  const date = (value, terse = false) => {
    const when = timeValue(value);
    if (!finite(when)) return '—';
    const options = terse ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    return new Intl.DateTimeFormat(locale(), options).format(when);
  };
  const pct = value => percent(value) ? `${number(value, 1)}%` : '—';
  const host = () => snapshot.identity ?? {};
  const ready = () => !snapshot.rolloutsDisabled && ['bound', 'pinned'].includes(host().status);
  const usage = () => ready() ? host().usage ?? {} : {};
  const activity = () => ready() ? host().activity ?? {} : {};
  const ledger = () => snapshot.ledger ?? activity();
  const ledgerReady = () => ready() || Array.isArray(snapshot.ledger?.requests);
  const realQuota = () => ready() ? host().quota ?? {} : {};
  const matching = createQuickMatch(api.invoke, () => {
    if (surfaceVisible(root.ownerDocument)) paint();
  });
  const connection = () => {
    const state = connectionStatus(snapshot, locale());
    if (matching.phase(snapshot,state.key) === 'choose') {
      const result = matching.result(locale(),state.key === 'identifying');
      state.label = state.key === 'identifying' ? result : `${result} · ${state.label}`;
    }
    return state;
  };
  const title = name => escape(t(name));
  const selectOptions = (choices, selected) => choices.map(([value, label]) => `<option value="${escape(value)}"${selected === value ? ' selected' : ''}>${escape(label)}</option>`).join('');
  const choiceKeys = choices => choices.map(key => [key, t(key)]);
  const action = (key, name, extra = '', visual = key) => `<button type="button" class="m2-icon-button" data-action="${name}" data-focus="${name}" aria-label="${title(key)}" title="${title(key)}" ${extra}>${icon(visual)}</button>`;
  const nav = (key, name = key) => `<button type="button" class="m2-secondary" data-route="${name}" data-focus="route-${name}">${icon(key)}<span>${title(key)}</span></button>`;
  const metric = (name, value, details = '', emphasis = false) => `<div class="m2-metric${emphasis ? ' is-primary' : ''}"><dt>${title(name)}</dt><dd>${escape(value)}</dd>${details ? `<small>${escape(details)}</small>` : ''}</div>`;
  const detail = (name, value) => `<div class="m2-detail"><dt>${title(name)}</dt><dd>${escape(value ?? t('unknown'))}</dd></div>`;
  function recoveryButton(state, name) {
    const phase = matching.phase(snapshot,state.key);
    if (phase) {
      const probe = phase === 'choose' ? '' : `<button type="button" class="m2-link" data-action="quick-match" data-focus="quick-match" ${phase === 'busy' ? 'aria-busy="true" aria-disabled="true"' : ''}>${escape(matchLabel(phase,locale()))}</button>`;
      return `${probe} <button type="button" class="m2-link" data-action="recover-choose" data-focus="${name}">${escape(matchLabel('choose',locale()))}</button>`;
    }
    return state.action && state.actionLabel
      ? `<button type="button" class="m2-link" data-action="recover-${escape(state.action)}" data-focus="${name}">${escape(state.actionLabel)}</button>` : '';
  }
  const unknown = () => {
    const state = connection();
    return `<div class="m2-empty" data-key="connection-empty"><strong role="status">${pending === 'pin' ? title('pinning') : escape(state.label)}</strong>${recoveryButton(state, 'recovery')}</div>`;
  };
  const sourceNote = value => `<div class="m2-provenance"><span>${icon('history')}${title('rollout')}</span><span>${title('sampled')} ${escape(date(value))}</span></div>`;

  function captureViewState() {
    const node = root.querySelector('.m2-panel-scroll');
    if (node) scroll.set(route, node.scrollTop);
    const prior = snapshot.viewState && typeof snapshot.viewState === 'object' ? snapshot.viewState : {};
    return { ...prior, filters: {...prior.filters, ...filters}, usageView, costMode, page,
      scroll: {...(typeof prior.scroll === 'object' ? prior.scroll : {}), ...Object.fromEntries(scroll)}, clickSource: 'compact' };
  }

  const memory = api.rememberView ? rememberSurfaceView(api.invoke, () => {
    if (!receivedRestore || !Number.isInteger(snapshot.hostGeneration)) return null;
    const state = captureViewState();
    state.surface = { pages:Object.fromEntries(pages), settingsReturn, settingsSection:releaseSettings.section,
      moreOpen,pickerOpen,query:query.slice(0,120) };
    return {route,state,hostGeneration:snapshot.hostGeneration};
  }) : null;

  function applyHandoff(state) {
    if (!state || typeof state !== 'object') return;
    const key = JSON.stringify(state);
    if (receivedHandoff === key) return;
    receivedHandoff = key;
    if (state.clickSource === 'choose-chat' && route === 'context') {
      pickerOpen = true;
      moreOpen = false;
      queueMicrotask(() => root.querySelector('#m2-chat-search')?.focus());
    }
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

  function summaryStrip() {
    if (!snapshot.workbenchEnabled || !snapshot.summaryPinned) return '';
    const current = usage();
    const run = activity();
    const quota = realQuota();
    const currentQuota = quotaWindows(quota, pref().quotaPeriod ?? 'auto').find(item => item.state === 'current');
    const counts = [
      run.inflight?.length ? t('running') : t(host().status === 'pinned' ? 'pinned' : ready() ? 'live' : 'unknown'),
      `${t('turnCount')} ${number(run.turnCount ?? run.requestCount)}`,
      `${number(run.speed?.tokensPerSecond,1)} tok/s`,
      `Token ${number(current.totalTokens)}`,
      `${t('cache')} ${number(current.cachedInputTokens)}`,
      pct(finite(current.contextTokens) && current.contextWindow > 0 ? current.contextTokens * 100 / current.contextWindow : null),
      `${t('quotaTab')} ${pct(currentQuota?.remaining)}`,
    ];
    return `<div class="m2-pinned-summary" aria-label="${title('pinSummary')}"><div>${counts.map(value => `<span>${escape(value)}</span>`).join('')}</div>${action('unpinSummary', 'summary-off')}</div>`;
  }

  function header() {
    if (route === 'settings') return `<header class="m2-panel-header m2-settings-header">
      <button type="button" class="m2-back" data-action="settings-back" data-focus="settings-back">${icon('chevron')}${title('settingsBack')}</button>
      <h1 id="panel-title" tabindex="-1">${r('settings')}</h1>${action('close','close-panel')}</header>`;
    const active = panelRoute(route).tab;
    const tabs = TAB_ROUTES.map(key => `<button id="m2-tab-${key}" type="button" role="tab" aria-controls="m2-pane" aria-selected="${active === key}" tabindex="${active === key ? '0' : '-1'}" data-route="${key}" data-focus="tab-${key}">${icon(key)}<span>${title(TAB_LABELS[key])}</span></button>`).join('');
    const version = snapshot.viewerVersion;
    return `<header class="m2-panel-header"><div class="m2-panel-tools"><h1 id="panel-title" tabindex="-1">Context Viewer</h1>${version ? `<button type="button" class="m4-version" data-action="about" data-focus="about" aria-label="${r('version')} ${escape(version)}">${escape(version)}</button>` : ''}</div><div class="m2-panel-tools">
      <label class="m2-icon-button m2-language" title="${title('language')}"><span aria-hidden="true">${locale() === 'en' ? 'EN' : locale() === 'zh-TW' ? '繁' : '简'}</span><select data-pref="locale" data-focus="language" aria-label="${title('language')}">${selectOptions([['zh-CN','简体中文'],['zh-TW','繁體中文'],['en','English']], locale())}</select></label>
      ${action('theme', 'cycle-theme', `data-theme-state="${escape(pref().theme ?? 'system')}"`)}${action('settings', 'settings')}${action('close', 'close-panel')}
      </div></header><div class="m2-tabs" role="tablist" aria-label="Context Viewer">${tabs}</div>`;
  }

  const chatItems = items => Array.isArray(items) ? items.filter(item => typeof item?.id === 'string' && GUID.test(item.id)) : [];
  const chatLabel = (item, id) => item?.label || id?.slice(0,8) || t('notReported');
  function relative(value) {
    const when = timeValue(value);
    if (!finite(when)) return '';
    const minutes = Math.round((when - Date.now()) / 60_000);
    const formatter = new Intl.RelativeTimeFormat(locale(), { numeric:'auto' });
    if (Math.abs(minutes) < 60) return formatter.format(minutes,'minute');
    if (Math.abs(minutes) < 24 * 60) return formatter.format(Math.round(minutes / 60),'hour');
    return formatter.format(Math.round(minutes / (24 * 60)),'day');
  }

  function pinBlock() {
    if (!pickerOpen) return '';
    const term = query.trim().toLocaleLowerCase();
    const items = results?.items ?? chatItems(snapshot.recent).filter(item => !term || [item.label,item.preview].some(value => value?.toLocaleLowerCase().includes(term)));
    const rows = items.map(item => `<li data-key="chat-${escape(item.id)}"><button type="button" class="m2-chat-choice" data-chat="${escape(item.id)}" data-focus="chat-${escape(item.id)}" aria-pressed="${selectedChat?.id === item.id}">
      <span><strong>${escape(chatLabel(item,item.id))}</strong><time title="${escape(date(item.sampledAt))}">${escape(relative(item.sampledAt))}</time></span>${item.preview ? `<span class="m2-chat-preview">${escape(item.preview)}</span>` : ''}</button></li>`).join('');
    return `<section class="m2-pin" data-key="chat-picker"><div class="m2-section-heading"><h3>${title('findChat')}</h3><button class="m2-link" type="button" data-action="picker-close" data-focus="picker-close">${title('pickerBack')}</button></div>
      <label class="m2-sr-only" for="m2-chat-search">${title('chatSearch')}</label><input id="m2-chat-search" data-focus="history-search" type="search" maxlength="120" autocomplete="off" placeholder="${title('chatSearch')}" value="${escape(query)}">
      <p class="m2-caption" role="status">${title(searching ? 'searching' : searchError ? 'searchFailed' : !items.length && results?.indexing ? 'historyIndexing' : items.length ? 'chooseThenPin' : 'noChats')}</p>
      ${rows ? `<ul class="m2-chat-results" data-key="chat-results" aria-label="${title('recent')}">${rows}</ul>` : ''}
      <div class="m2-pin-actions"><button class="m2-primary" type="button" data-action="confirm-chat" data-focus="confirm-chat" ${selectedChat && !pending ? '' : 'disabled'}>${title('pin')}${selectedChat ? ` · ${escape(chatLabel(selectedChat,selectedChat.id))}` : ''}</button>
        ${!results || results.hasMore || results.indexing || searchError ? `<button class="m2-link" type="button" data-action="search-older" data-focus="search-older" ${searching ? 'disabled' : ''}>${title(results?.hasMore ? 'loadOlder' : 'searchOlder')}</button>` : ''}</div>
      <div class="m2-pin-actions"><button class="m2-link" type="button" data-action="paste-pin" data-focus="paste-pin" ${pending ? 'disabled' : ''}>${title('pastePin')}</button><button class="m2-link" type="button" data-action="show-link" data-focus="show-link">${title('pinLink')}</button></div>
      ${link !== null ? `<form class="m2-deep-link" data-form="pin"><label class="m2-sr-only" for="m2-deep-link">${title('pinLink')}</label><input id="m2-deep-link" data-focus="link" type="text" spellcheck="false" autocomplete="off" placeholder="codex://threads/…" value="${escape(link)}"><button class="m2-secondary" type="submit" data-focus="pin-submit" ${pending ? 'disabled' : ''}>${title('pin')}</button></form>` : ''}
      </section>`;
  }

  const selectedPeriod = () => pref().quotaPeriod ?? 'auto';
  function periodButtons(periods, position) {
    const pressed = selectedPeriod();
    return `<div class="m2-periods" data-key="period-${position}" role="group" aria-label="${title('period')}">${periods.map(period =>
      `<button type="button" data-period="${period}" data-focus="period-${position}-${period}" aria-pressed="${pressed === period}">${title(period)}</button>`).join('')}</div>`;
  }

  function more() {
    return `<div class="m2-more-wrap" data-key="chat-more"><button type="button" class="m2-secondary" data-action="toggle-more" data-focus="toggle-more" aria-expanded="${moreOpen}" aria-controls="m2-chat-more">${title('moreActions')}${icon('more')}</button>
      ${moreOpen ? `<div class="m2-more-list" id="m2-chat-more" role="group" aria-label="${title('moreActions')}">
        <button type="button" data-action="picker-open" data-focus="picker-open">${title('findChat')}</button>
        ${nav('requests')}${nav('history')}
        ${snapshot.workbenchEnabled ? `${dockButton('companion','companion')}${dockButton('turnOverview','workspace-turns')}${dockButton(snapshot.summaryPinned ? 'unpinSummary' : 'pinSummary','toggle-summary')}${dockButton('copyThread','copy-link',!snapshot.scope?.bound)}${dockButton('returnHost','return-host')}` : ''}
        <button type="button" data-action="connection" data-focus="connection">${r('status')}</button>
        <button type="button" data-action="refresh" data-focus="refresh">${title('refresh')}</button>
      </div>` : ''}</div>`;
  }

  function context() {
    const recent = usage();
    const used = recent.contextTokens;
    const limit = recent.contextWindow;
    const fraction = finite(used) && finite(limit) && limit > 0 ? Math.max(0, Math.min(100, used * 100 / limit)) : null;
    const remainder = finite(used) && finite(limit) && limit > 0 ? Math.max(0, limit - used) : null;
    const state = connection();
    const pinned = state.key === 'pinned';
    const pinTarget = host().pinTarget;
    const target = pinTarget?.label || pinTarget?.id !== confirmedPin?.id ? pinTarget : confirmedPin;
    const windows = quotaWindows(realQuota(), selectedPeriod() === 'both' ? 'auto' : selectedPeriod());
    const quota = windows.find(item => item.state === 'current') ?? windows.find(item => item.state === 'stale');
    const speed = activity().speed;
    const reported = speed?.basis === 'reported-rate';
    const quotaLine = quota?.state === 'stale' ? t('stale') : quota?.state === 'current' ? pct(quota.remaining) : '—';
    const quotaNote = quota?.state === 'stale' ? quotaHistory(quota, locale()) : quota ? t(quota.cycle) : t('notReported');
    const sessionCost = recent.estimatedUsd ?? activity().totals?.estimatedUsd;
    const remainderLabel = value => t('contextLeft').replace('{value}',value);
    return `<section class="m2-section m2-session" data-key="chat-session"><div class="m2-section-heading"><h2>${title('context')}</h2></div>
      <div class="m2-chat-state" data-key="chat-state"><span class="m2-state ${pinned ? 'pinned' : ready() ? 'live' : state.key}" role="status">${escape(pinned && target ? `${t('pinnedTo')} ${chatLabel(target,target.id)}` : ready() ? t('live') : pending === 'pin' ? t('pinning') : state.label)}</span>
      ${pinned ? `<button class="m2-link" type="button" data-action="unpin" data-focus="unpin">${title('unpin')}</button>` : recoveryButton(state, 'recovery')}</div>
      <dl class="m2-overview" data-key="chat-readings">
        <div><dt>${title('contextUse')}</dt><dd>${escape(pct(fraction))}</dd><div class="m2-context-remainder">${finite(remainder) ? precisionReading(remainderLabel(compactTokens(remainder)),remainderLabel(number(remainder))) : title('notReported')}</div>${ready() && finite(fraction) ? `<span class="m2-context-reading">${number(used)} / ${number(limit)} Token</span>` : ''}</div>
        <div><dt>${title('quotaRemaining')}</dt><dd class="${quota?.state === 'stale' ? 'is-stale' : ''}">${escape(quotaLine)}</dd><small>${escape(quotaNote)}</small>${periodButtons(['short','week'],'chat')}</div>
        <div><dt>${title(reported ? 'lastReported' : 'latestAverage')}</dt><dd class="ccv-value">${finite(speed?.tokensPerSecond) ? `${number(speed.tokensPerSecond,1)} <span class="m2-unit">tok/s</span>` : '—'}</dd><small>${finite(speed?.tokensPerSecond) && !reported ? title('waitIncluded') : ''}</small></div>
        <div><dt>${title('sessionEstimate')}</dt><dd>${finite(sessionCost) ? usdReading(sessionCost,locale()) : escape(estimatedCost(sessionCost,totalRateReason(activity().totals)))}</dd></div>
      </dl>
      <div class="m2-overview-actions" data-key="chat-actions">${snapshot.workbenchEnabled ? `<button class="m2-primary" type="button" data-dock="workspace" data-focus="workspace">${title('workspaceHome')}</button>` : ''}${more()}</div>
      </section>${pinBlock()}`;
  }

  function timeLeft(value) {
    const millis = timeValue(value) - Date.now();
    if (!finite(millis) || millis < 0) return '—';
    const mins = Math.floor(millis / 60_000);
    const days = Math.floor(mins / 1440);
    const hours = Math.floor((mins % 1440) / 60);
    return days > 0 ? `${days} ${t('days')} ${hours} ${t('hour')}` : hours > 0 ? `${hours} ${t('hour')} ${mins % 60} ${t('minute')}` : `${mins} ${t('minute')}`;
  }

  function quotaWindow(window) {
    const label = t(window.cycle);
    if (window.state === 'missing') return `<div class="m2-quota-window" data-key="quota-${window.cycle}"><div class="m2-section-heading"><h3>${escape(label)}</h3><span class="m2-state unknown">${title('notReported')}</span></div><p class="m2-caption">${title('quotaMissing')}</p></div>`;
    const current = window.state === 'current';
    const status = !current ? 'stale' : window.remaining === 0 ? 'exhausted' : 'quotaOk';
    const pace = current && finite(window.paceDeltaPercent) ? window.paceDeltaPercent : null;
    const paceLabel = pace > 8 ? 'ahead' : pace < -8 ? 'behind' : 'steady';
    return `<div class="m2-quota-window" data-key="quota-${window.cycle}"><div class="m2-section-heading"><h3>${escape(label)}</h3><span class="m2-state ${status}">${title(status)}</span></div>
      ${current ? `<div class="m2-quota-reading"><strong>${pct(window.remaining)}</strong><span>${title('left')}</span></div><progress max="100" value="${window.remaining}" aria-label="${title('left')}"></progress>` : `<p class="m2-caption">${title('quotaHistorical')} ${pct(window.remaining)}</p>`}
      <dl class="m2-detail-list">${finite(window.resetsAt) ? detail('reset', current ? `${date(window.resetsAt)} · ${timeLeft(window.resetsAt)}` : date(window.resetsAt)) : ''}
        ${pace === null ? '' : detail('pace', `${t(paceLabel)} · ${number(pace, 1)} ${t('points')}`)}
        ${current && finite(timeValue(window.estimatedExhaustionAt)) ? detail('exhaustion', date(window.estimatedExhaustionAt)) : ''}
        ${current && finite(window.projectedRemainingTokens) ? detail('tokenEstimate', number(window.projectedRemainingTokens)) : ''}</dl>
      <div class="m2-provenance"><span>${escape(window.pool ?? '')}</span><span>${title(current ? 'sampled' : 'sampledLast')} ${escape(date(window.sampledAt))}</span></div></div>`;
  }

  function quotaPage() {
    const quota = realQuota();
    const windows = quotaWindows(quota, selectedPeriod());
    const pools = [...new Set((Array.isArray(quota.windows) ? quota.windows : []).map(window => window?.pool).filter(Boolean))];
    return `<section class="m2-section" data-key="quota-page"><div class="m2-section-heading"><h2>${title('quotaTitle')}</h2>${action('refresh', 'refresh')}</div>
      ${periodButtons(['auto','short','week','both'],'quota')}
      ${snapshot.releaseReminder?.active ? `<p class="m2-caption m4-reminder" role="status">${r('reminderDue')} · ${pct(snapshot.releaseReminder.remaining)}${snapshot.releaseReminder.pool ? ` · ${escape(snapshot.releaseReminder.pool)}` : ''}</p>` : ''}
      ${ready() ? windows.map(quotaWindow).join('') : unknown()}
      ${snapshot.workbenchEnabled ? dockButton('accountHub','workspace-quota') : ''}
      ${pools.length ? `<details class="m2-caption" data-shared-pools><summary data-focus="shared-pools">${title('sharedPools')}</summary><ul>${pools.map(pool => `<li>${escape(pool)}</li>`).join('')}</ul></details>` : ''}
      <p class="m2-caption">${title('quotaHelp')}</p></section>`;
  }

  const requestRows = (report = ledger()) => Array.isArray(report.requests) ? report.requests.filter(row => row && typeof row === 'object') : [];
  const ledgerNote = (recent = true) => {
    const name = snapshot.ledger ? (recent ? 'localSlice' : 'localTotal') : (recent ? 'chatSlice' : 'chatTotal');
    return `<p class="m2-caption m2-scope-note"><strong>${title(name)}</strong>${snapshot.ledger?.coverage === 'partial' ? ` · ${title('partialLedger')}` : ''}${recent && snapshot.ledger?.requestsTruncated ? ` · ${title('truncated')}` : ''}</p>`;
  };

  function filterControls(rows, requests) {
    const labels = new Map((Array.isArray(ledger().accounts) ? ledger().accounts : []).filter(entry => entry?.id && entry?.label).map(entry => [entry.id, entry.label]));
    const accounts = [...new Set([...labels.keys(), ...rows.map(accountKey)].filter(value => typeof value === 'string' && value.length > 0 && value !== 'all'))];
    const select = (label, key, opts) => `<label><span>${title(label)}</span><select data-filter="${key}" data-focus="filter-${key}">${selectOptions(opts, filters[key])}</select></label>`;
    return `<div class="m2-filters">${select('source','source',[['all',t('all')],['desktop',t('desktop')],['cli',t('cliShort')],['unknown',t('unknown')]])}${select('account','account',[['all',t('accountAll')],['unassigned',t('unassigned')], ...accounts.map(account => [account, labels.get(account) ?? account])])}${requests ? select('status','status',choiceKeys(['all','success','errors'])) + select('sort','sort',choiceKeys(['time','tokens','cost','duration','speed'])) : ''}</div>`;
  }

  const pricingForLedger = () => activity().pricing?.model ? activity().pricing : ledger().pricing ?? activity().pricing ?? {};

  function paidEditor(paid) {
    if (!paidDraft) return `<button type="button" class="m2-secondary" data-action="edit-paid" data-focus="edit-paid">${r('editPaid')}</button>`;
    return `<form class="m2-paid-form" data-form="subscription" data-key="subscription-form">
      <label class="m2-row-field"><span>${r('subscriptionAmount')}</span><input type="number" name="amount" data-focus="paid-amount" required min="0" max="1000000" step="any" value="${escape(paidDraft.amount ?? '')}"></label>
      <label class="m2-row-field"><span>${r('subscriptionCurrency')}</span><input type="text" name="currency" data-focus="paid-currency" required maxlength="3" pattern="[A-Za-z]{3}" value="${escape(paidDraft.currency ?? paid?.currency ?? 'USD')}"></label>
      <div class="m2-actions"><button type="submit" class="m2-primary" data-focus="save-paid">${r('save')}</button><button type="button" class="m2-secondary" data-action="cancel-paid" data-focus="cancel-paid">${title('cancel')}</button></div>
    </form>`;
  }

  function priceInfo(totals, rows = [], editPayment = false) {
    const pricing = pricingForLedger();
    const coverage = finite(totals.requestsMissingUsage) && finite(totals.requests) ? `${number(totals.requests - totals.requestsMissingUsage)} / ${number(totals.requests)}` : '—';
    const reasons = [...new Set(rows.filter(row => !finite(row.estimatedUsd)).map(row => reasonLabel(row.unpricedReason)).filter(Boolean))];
    const paid = snapshot.subscription;
    const payment = finite(paid?.amount) && /^[A-Z]{3}$/.test(paid.currency ?? '') ? cost(paid.amount,paid.currency)
      : finite(pricing.subscriptionPaidUsd) ? cost(pricing.subscriptionPaidUsd) : t('notEntered');
    const rate = reasons.some(reason => ['modelRateMissing','cacheRateMissing'].includes(reason))
      ? 'model-price-unknown' : totalRateReason(totals);
    return `<dl class="m2-metric-row cost">${metric('reference', estimatedCost(totals.estimatedUsd, rate), totals.estimatedUsd === 0 ? t('realZero') : '', true)}${metric('savings',cost(totals.cacheSavingsUsd))}</dl>
      <dl class="m2-detail-list">${detail('actual',payment)}${detail('priced', number(totals.pricedRequests))}${detail('unpriced', number(totals.unpricedRequests))}${detail('usageCoverage', coverage)}${reasons.length ? detail('priceMissing', reasons.map(t).join(' · ')) : ''}${detail('priceSource', [pricing.version, pricing.currency].filter(Boolean).join(' · ') || t('unknown'))}${pricing.model ? detail('priceScope', pricing.model) : ''}${finite(pricing.inputUsdPerMillion) ? detail('input', `${cost(pricing.inputUsdPerMillion)} ${t('perMillion')}`) : ''}${finite(pricing.cachedInputUsdPerMillion) ? detail('cache', `${cost(pricing.cachedInputUsdPerMillion)} ${t('perMillion')}`) : ''}${finite(pricing.outputUsdPerMillion) ? detail('output', `${cost(pricing.outputUsdPerMillion)} ${t('perMillion')}`) : ''}</dl>${editPayment ? paidEditor(paid) : ''}`;
  }

  function listRows(rows, mode = 'requests') {
    if (!rows.length) return `<p class="m2-caption m2-empty-note">${title(requestRows().length ? 'noRows' : 'noRecorded')}</p>`;
    const accounts = new Map((Array.isArray(ledger().accounts) ? ledger().accounts : []).map(entry => [entry.id, entry.label]));
    return `<ul class="m2-records">${rows.slice(0, page).map(row => {
      const stateLabels = { observed:'recorded', succeeded:'success', failed:'unsuccessful', aborted:'aborted', running:'running' };
      const key = stateLabels[row.status] ?? 'unknown';
      const source = row.source === 'desktop' ? 'desktop' : row.source === 'cli' ? 'cliShort' : 'unknown';
      return `<li><div class="m2-record-title"><strong>${escape(row.model || t('unknown'))}</strong><span>${escape(date(row.at ?? row.startedAt))}</span></div>
        <div class="m2-record-summary"><span class="m2-state ${key}">${title(key)}</span><span>${title(source)}</span><span>${escape(accounts.get(accountKey(row)) ?? (accountKey(row) ? t('account') : t('unassigned')))}</span>${finite(row.totalTokens) ? `<strong class="ccv-value">${number(row.totalTokens)} Token</strong>` : ''}</div>
        ${mode === 'speed' ? `<span class="m2-record-values ccv-value">${finite(row.tokensPerSecond) ? `${number(row.tokensPerSecond, 1)} Token/s` : '—'}</span>` : `<span class="m2-record-values">${title('input')} ${recordedNumber(row.inputTokens)} (${title('cache')} ${recordedNumber(row.cachedInputTokens)}) · ${title('output')} ${recordedNumber(row.outputTokens)}</span>`}
        <span class="m2-record-values">${title('reference')} ${finite(row.estimatedUsd) ? usdReading(row.estimatedUsd,locale(),false) : escape(estimatedCost(row.estimatedUsd,row.unpricedReason))}${finite(row.latencyMs) ? ` · ${title('duration')} <span class="ccv-value">${number(row.latencyMs / 1000, 2)} s</span>` : ''}${mode !== 'speed' && finite(row.tokensPerSecond) ? ` · <span class="ccv-value">${number(row.tokensPerSecond, 1)} Token/s</span>` : ''}</span></li>`;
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
      body = `<label class="m2-row-field"><span>${title('time')}</span><select data-filter="priceRange" data-focus="price-range">${selectOptions([['all',t('fullRange')],['current',t('currentRange')]], filters.priceRange)}</select></label><label class="m2-row-field"><span>${title('costMode')}</span><select data-control="cost-mode" data-focus="cost-mode">${selectOptions(choiceKeys(['matchedMode','mixedMode','referenceMode']), costMode)}</select></label>${priceInfo(totals, estimatedRows, true)}<p class="m2-caption">${title('costHelp')}</p>`;
    } else if (selected === 'requests') {
      body = `<h3>${title('recentRecords')}</h3>${listRows(filtered)}`;
    } else {
      const ratio = finite(totals.cachedInputTokens) && finite(totals.inputTokens) && totals.inputTokens > 0 ? 100 * totals.cachedInputTokens / totals.inputTokens : null;
      body = `<dl class="m2-metric-row">${metric('input',recordedNumber(totals.inputTokens),`${t('cache')} ${recordedNumber(totals.cachedInputTokens)}`)}${metric('output',recordedNumber(totals.outputTokens))}${metric('count',recordedNumber(totals.requests))}</dl>
        <dl class="m2-detail-list">${detail('cacheRate', finite(ratio) ? pct(ratio) : t('unreported'))}</dl>
        ${totals.requests ? '' : `<p class="m2-caption">${title(rows.length ? 'noRows' : 'noRecorded')}</p>`}${priceInfo(totals)}
        ${snapshot.ledger && ready() ? `<section class="m2-chat-total"><h3>${title('chatTotal')}</h3><dl class="m2-detail-list">${detail('tokens',recordedNumber(recorded.totalTokens))}${detail('reference',estimatedCost(activity().totals?.estimatedUsd,totalRateReason(activity().totals)))}</dl></section>` : ''}`;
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
    const kindLabel = kind => ({ compaction:'compaction', compacted:'compaction', trim:'context_trim', context_trim:'context_trim', injection:'injection', model_change:'model_change', model:'model_change', 'model-changed':'model_change', 'mode-changed':'modeChange', 'context-decrease':'context_drop', context_drop:'context_drop' }[kind] ?? 'unknown');
    return `<section class="m2-section"><div class="m2-section-heading"><h2>${title('history')}</h2>${action('refresh','refresh')}</div>${!ready() ? unknown() : changes.length ? `<ul class="m2-records">${changes.slice(0,page).map(change => `<li><div class="m2-record-title"><strong>${title(kindLabel(change.kind))}</strong><span>${escape(date(change.at))}</span></div></li>`).join('')}</ul>${changes.length > page ? `<button type="button" class="m2-secondary" data-action="next-page" data-focus="next-page">${title('moreRows')}</button>` : ''}` : `<p class="m2-caption">${title('noChanges')}</p>`}${ready() ? sourceNote(usage().sampledAt) : ''}</section>`;
  }

  const releaseSettings = createReleaseSettings({
    invoke:api.invoke,
    setPrefs:api.setPrefs,
    onResume:() => api.action('resume-collection'),
    onNavigate: destination => {
      navigate(destination === 'accounts' ? 'quota' : destination);
      const pools = root.querySelector('[data-shared-pools]');
      if (destination === 'accounts' && pools) {pools.open = true;pools.querySelector('summary')?.focus();}
    },
  });
  const settingsPage = () => '<div data-release-settings></div>';

  function cliPage() {
    const cwd = cliInfo?.directory;
    const models = [...new Set([cliInfo?.model, activity().model].filter(value => typeof value === 'string' && value.length > 0))];
    const whyUnavailable = !cliInfo ? 'loading' : !cliInfo.available ? 'cliMissing'
      : !cwd ? 'cliNeedsChat' : cliInfo.directoryAvailable === false ? 'cliProjectGone' : null;
    const allowed = !whyUnavailable && !pending;
    return `<section class="m2-section" data-key="cli-page"><h2>${title('cli')}</h2><p class="m2-caption">${title(whyUnavailable ?? 'cliDescription')}</p>
      <dl class="m2-detail-list">${detail('cwd',cwd ?? t('unreported'))}${detail('cliSandbox',t('cliReadOnly'))}</dl>
      <label class="m2-row-field"><span>${title('cliModel')}</span><select data-control="cli-model" data-focus="cli-model">${selectOptions([['',t('defaultModel')], ...models.map(value => [value,value])],cliModel)}</select></label>
      <div class="m2-actions"><button type="button" class="m2-primary" data-action="launch-cli" data-focus="launch-cli"${allowed ? '' : ' disabled'}>${icon('cli')}${title('confirm')}</button><button type="button" class="m2-secondary" data-action="model-budget" data-focus="model-budget">${r('modelWindow')}</button></div>
      <details class="m2-caption"><summary>${title('version')}</summary><p>${escape(cliInfo?.version ?? t('unreported'))} · ${title('cliLogin')}</p></details></section>`;
  }

  const cliIssues = {
    'cli-unavailable':'cliSwitched', 'cli-directory-unknown':'cliNeedsChat', 'cli-directory-unavailable':'cliProjectGone',
    'cli-not-installed':'cliMissing', 'cli-invalid-model':'cliModelInvalid', 'cli-start-failed':'cliPermission',
  };
  const screens = { context, quota: quotaPage, tokens: usagePage, requests: requestPage, speed: speedPage, history: historyPage, settings: settingsPage, cli: cliPage };
  root.classList.add('m2-panel');
  root.setAttribute('aria-label', 'Codex Context Viewer');

  function paint(force = false) {
    const settingsOptions = {locale:locale(),preferences:pref(),snapshot,
      onDock:snapshot.workbenchEnabled ? dockPanel : null,
      docks:[['workspace','workspace'],['companion','companion'],['browser','open-browser']]};
    const identity = host();
    const viewData = route === 'context'
      ? [identity.usage, identity.quota, identity.activity?.speed, identity.activity?.totals, pickerOpen ? snapshot.recent : null]
      : route === 'quota' ? [identity.quota]
      : route === 'tokens' || route === 'requests' ? [snapshot.ledger, snapshot.subscription, identity.usage, identity.activity?.pricing, identity.activity?.totals, snapshot.ledger ? null : identity.activity]
      : route === 'speed' ? [identity.activity?.speed, identity.activity?.speedSamples, identity.activity?.requests, identity.activity?.model]
      : route === 'history' ? [identity.activity?.changes, identity.usage?.sampledAt]
      : route === 'cli' ? [identity.activity?.cwd]
      : [];
    const minute = Math.floor(Date.now() / 60_000);
    const expiry = route === 'context' || route === 'quota'
      ? quotaWindows(realQuota(), selectedPeriod()).map(window => window.state).join(',')
      : '';
    const state = connection();
    const signature = JSON.stringify([route, locale(), pref(), identity.status, identity.reason, identity.pinTarget, state.key, matching.phase(snapshot,state.key), viewData,
      snapshot.workbenchEnabled, snapshot.summaryPinned, snapshot.summaryPinned ? [identity.usage, identity.activity?.inflight?.length, identity.activity?.requestCount] : null,
      snapshot.scope?.bound, snapshot.viewerVersion, snapshot.releaseReminder, snapshot.companionNeedsSpace, page, filters, usageView, costMode, cliInfo,
      settingsReturn, Boolean(paidDraft), pending, feedback, error, moreOpen, pickerOpen, query, results, selectedChat?.id, searching, searchError, pinMessage,
      companionBlocked, expiry, route === 'quota' || pickerOpen ? minute : null]);
    if (!force && lastSignature === signature) { if(route==='settings') releaseSettings.update(settingsOptions); return; }
    lastSignature = signature;
    const previous = root.querySelector('.m2-panel-scroll');
    const changedRoute = previous?.dataset.route !== route;
    if (previous && changedRoute) scroll.set(previous.dataset.route, previous.scrollTop);
    const backRoute = route === 'requests' ? 'tokens' : 'context';
    const backLabel = route === 'requests' ? 'usageBack' : 'back';
    const settings = route === 'settings';
    template.innerHTML = `${header()}${settings ? '' : summaryStrip()}<div class="m2-panel-scroll" data-key="panel-scroll" data-route="${route}"><div id="m2-pane" role="${settings ? 'region' : 'tabpanel'}" aria-labelledby="${settings ? 'panel-title' : 'm2-tab-' + panelRoute(route).tab}"><div data-key="view-${route}">
      ${DETAIL_ROUTES.has(route) ? `<button class="m2-back" data-route="${backRoute}" data-focus="back" type="button"><span aria-hidden="true">${icon('chevron')}</span>${title(backLabel)}</button>` : ''}
      ${screens[route]()}</div></div></div>
      ${companionBlocked || snapshot.companionNeedsSpace ? `<div class="m2-feedback" data-key="companion-feedback" role="status"><span>${title('openFullFallback')}</span>${dockButton('workspaceHome','workspace')}</div>` : ''}
      ${feedback || pending === 'refresh' ? `<div class="m2-feedback ${error ? 'is-error' : ''}" data-key="feedback" role="status">${title(feedback || 'refreshing')}<button type="button" data-action="dismiss-feedback" data-focus="dismiss-feedback" aria-label="${title('close')}">${icon('close')}</button></div>` : ''}
      ${pinMessage ? `<p class="m2-caption m2-pin-result" data-key="pin-result" role="status">${escape(pinMessage)}</p>` : ''}`;
    const focused = root.ownerDocument.activeElement;
    const focusedMatch = focused?.dataset.action === 'quick-match' && root.contains(focused);
    patchChildren(root, template.content);
    if (focusedMatch && !focused.isConnected) {
      const next = root.querySelector('[data-action="recover-choose"]') ?? root.querySelector('#panel-title');
      next?.focus({preventScroll:true});
    }
    const body = root.querySelector('.m2-panel-scroll');
    if (route === 'settings') {
      const mount = root.querySelector('[data-release-settings]');
      if (releaseSettings.node.parentNode !== mount) mount.append(releaseSettings.node);
      releaseSettings.update(settingsOptions);
    }
    if (body && changedRoute) body.scrollTop = scroll.get(route) ?? 0;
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
    } catch (issue) {
      feedback = kind === 'cli' ? cliIssues[String(issue?.message ?? issue)] ?? failure : failure;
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
      if (next === 'settings') settingsReturn = route;
      paidDraft = null;
      feedback = '';
      pinMessage = '';
      moreOpen = false;
      pages.set(route,page);
      page = pages.get(next) ?? TABLE_PAGE;
    }
    route = next;
    if (destination === 'cache') usageView = 'statistics';
    if (route === 'cli') void fetchCli();
    paint(true);
    if (destination === 'models') releaseSettings.pick('context');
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
    const id = code.slice('codex://threads/'.length).toLowerCase();
    return beginPin('gate_pin', {link:code}, chatItems(snapshot.recent).find(item => item.id === id) ?? {id});
  }

  function finishPin() {
    if (!requestedPin?.accepted) return;
    const target = host().pinTarget;
    const id = host().threadId ?? target?.id;
    if (host().status !== 'pinned' || id !== requestedPin.item.id ||
        (snapshot.identity?.bindingGeneration ?? 0) < requestedPin.generation) return;
    clearTimeout(pinFailureTimer);
    confirmedPin = {...requestedPin.item, label:target?.label || requestedPin.item.label};
    pinMessage = '';
    requestedPin = null;
    pending = '';
    link = null;
    pickerOpen = false;
    // The button accepting the selection is intentionally removed on success.
    queueMicrotask(() => root.querySelector('[data-action="unpin"]')?.focus({preventScroll:true}));
  }

  async function beginPin(command, args, item) {
    if (pending) return;
    const pin = {item, accepted:false, generation:host().bindingGeneration ?? 0};
    requestedPin = pin;
    pending = 'pin';
    pinMessage = '';
    feedback = '';
    paint(true);
    try {
      if (await api.invoke(command,args) === false) throw new Error('pin-failed');
      if (requestedPin !== pin) return;
      pin.accepted = true;
      finishPin();
      if (requestedPin === pin) pinFailureTimer = setTimeout(() => {
        if (requestedPin !== pin) return;
        requestedPin = null;
        pending = '';
        pinMessage = t('pinFailed');
        paint(true);
      },12_000);
    } catch {
      if (requestedPin === pin) {
        requestedPin = null;
        pending = '';
        speak('pinFailed',true);
      }
    }
    paint(true);
  }

  function openPicker() {
    if (route !== 'context') navigate('context');
    pickerOpen = true;
    moreOpen = false;
    paint(true);
    root.querySelector('#m2-chat-search')?.focus();
  }

  async function searchChats(append = false) {
    clearTimeout(queryTimer);
    const serial = ++querySerial;
    const offset = append ? results?.nextOffset ?? 0 : 0;
    searching = true;
    searchError = false;
    paint(true);
    try {
      const result = await api.invoke('gate_search_sessions',{query:query.trim(),offset});
      if (serial !== querySerial) return;
      const items = new Map((append ? results.items : []).map(item => [item.id,item]));
      for (const item of chatItems(result?.items)) items.set(item.id,item);
      const nextOffset = Number.isSafeInteger(result?.nextOffset) ? result.nextOffset : 0;
      results = {items:[...items.values()],hasMore:result?.hasMore === true && nextOffset > offset,nextOffset,indexing:result?.indexing === true};
    } catch {
      if (serial === querySerial) searchError = true;
    } finally {
      if (serial === querySerial) {
        searching = false;
        paint(true);
      }
    }
  }

  async function changePrefs(patch, success) {
    try { await api.setPrefs(patch); }
    catch { speak('failed', true); return; }
    if (success) speak(success);
    else paint(true);
  }

  root.addEventListener('input', event => {
    if (event.target.form?.dataset.form === 'subscription' && paidDraft) paidDraft[event.target.name] = event.target.value;
    if (event.target.id === 'm2-deep-link') link = event.target.value;
    if (event.target.id === 'm2-chat-search') {
      query = event.target.value;
      querySerial++;
      results = null;
      selectedChat = null;
      searchError = false;
      searching = Boolean(query.trim());
      clearTimeout(queryTimer);
      if (searching) queryTimer = setTimeout(searchChats,220);
      paint(true);
    }
  });
  root.addEventListener('scroll', () => memory?.changed(), true);
  root.addEventListener('change', () => memory?.changed(), true);
  root.addEventListener('click', () => memory?.changed(), true);
  root.addEventListener('submit', event => {
    if (event.target.dataset.form === 'pin') {
      event.preventDefault();
      void pinInput(link);
    }
    if (event.target.dataset.form === 'subscription') {
      event.preventDefault();
      const values = new FormData(event.target);
      const subscription = {method:'direct',region:'',cycle:'month',expiry:'',note:'',...(snapshot.subscription ?? {}),
        amount:Number(values.get('amount')),currency:String(values.get('currency')).toUpperCase()};
      void perform('payment','release_action',{action:'save-subscription',payload:{subscription}},'updated','failed',result=>{
        paidDraft = null;
        snapshot = {...snapshot,subscription:result?.subscription ?? subscription};
      });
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
    } else if (control === 'usage-view') {
      usageView = value;
      page = TABLE_PAGE;
      paint(true);
    } else if (control === 'cost-mode') {
      costMode = value;
      paint(true);
    } else if (control === 'cli-model') cliModel = value;
  });
  root.addEventListener('focusout', event => {
    if (event.target.localName === 'select') queueMicrotask(() => paint(true));
  });
  async function dockPanel(dock, resume = false) {
    const target = ['workspace-turns','workspace-quota'].includes(dock) ? 'workspace' : dock;
    const destination = dock === 'workspace-turns' ? 'turns' : dock === 'workspace-quota' ? 'quota' : route;
    try {
      memory?.flush();
      await api.invoke('gate_m3_action',{action: target, route: destination, state: captureViewState(), ...(resume ? {resume:true} : {})});
      companionBlocked = false;
      if (dock === 'copy-link') speak('linkCopied');
      else paint(true);
    } catch (issue) {
      if (String(issue?.message ?? issue).includes('companion-space-unavailable')) {
        moreOpen = false;
        companionBlocked = true;
        paint(true);
        root.querySelector('[data-key="companion-feedback"] button')?.focus();
      } else speak('failed', true);
    }
  }
  root.addEventListener('click', async event => {
    const button = event.target.closest?.('button');
    if (moreOpen && !event.target.closest?.('.m2-more-wrap')) { moreOpen = false; paint(true); }
    if (!button || !root.contains(button)) return;
    if (button.dataset.period) { await changePrefs({quotaPeriod:button.dataset.period}); return; }
    if (button.dataset.chat && GUID.test(button.dataset.chat)) {
      selectedChat = (results?.items ?? chatItems(snapshot.recent)).find(item => item.id === button.dataset.chat) ?? null;
      paint(true);
      return;
    }
    if (button.dataset.route) { navigate(button.dataset.route); return; }
    const command = button.dataset.action;
    const dock = button.dataset.dock ?? (command === 'summary-off' ? 'toggle-summary' : null);
    if (dock) { await dockPanel(dock,button.dataset.focus === 'workspace'); return; }
    if (command === 'toggle-more') { moreOpen = !moreOpen; paint(true); return; }
    if (command === 'quick-match') { await matching.start(snapshot,connection().key); return; }
    if (command === 'picker-open' || command === 'recover-choose') { openPicker(); return; }
    if (command === 'picker-close') { pickerOpen = false; paint(true); root.querySelector('[data-action="toggle-more"]')?.focus(); return; }
    if (command === 'search-older') { await searchChats(results?.hasMore === true && !searchError); return; }
    if (command === 'confirm-chat' && selectedChat) { await beginPin('gate_pin_recent',{id:selectedChat.id},selectedChat); return; }
    if (command === 'recover-resume') {
      try { await api.action('resume-collection'); }
      catch { speak('failed',true); }
      return;
    }
    if (command === 'close-panel') { try { memory?.flush(); await api.action('close-panel'); } catch { speak('failed', true); } return; }
    if (command === 'settings') { navigate('settings'); root.querySelector('#panel-title')?.focus(); return; }
    if (command === 'settings-back') { navigate(settingsReturn); root.querySelector('[data-action=settings]')?.focus(); return; }
    if (['about','connection','model-budget'].includes(command)) {
      navigate('settings');
      releaseSettings.pick({about:'updates',connection:'local','model-budget':'context'}[command]);
      return;
    }
    if (command === 'cycle-theme') {
      const themes = ['system','light','dark'];
      await changePrefs({ theme: themes[(themes.indexOf(pref().theme ?? 'system') + 1) % themes.length] });
    }
    if (command === 'refresh' || command === 'recover-retry') await perform('refresh','gate_refresh',{},'updated','failed');
    if (command === 'unpin') await perform('pin','gate_unpin',{},'unpinAck','failed',() => { confirmedPin = null; pinMessage = ''; });
    if (command === 'paste-pin') {
      try { await pinInput(await api.invoke('gate_paste_link', {})); }
      catch { link ??= ''; speak('clipboardFailed', true); root.querySelector('#m2-deep-link')?.focus(); }
    }
    if (command === 'show-link') { link ??= ''; paint(true); root.querySelector('#m2-deep-link')?.focus(); }
    if (command === 'next-page') { page += TABLE_PAGE; paint(true); }
    if (command === 'edit-paid' || command === 'cancel-paid') {
      paidDraft = command === 'edit-paid' ? {...snapshot.subscription} : null;
      paint(true);
      root.querySelector(paidDraft ? '[data-focus=paid-amount]' : '[data-action=edit-paid]')?.focus();
      return;
    }
    if (command === 'save-usage') await changePrefs({ usageView: { statistics:'tokens', byModel:'models', reference:'cost', requests:'requests' }[usageView] ?? pref().usageView ?? 'tokens' }, 'defaultSaved');
    if (command === 'dismiss-feedback') { feedback = ''; paint(true); }
    if (command === 'launch-cli' && cliInfo?.available && cliInfo.directory && cliInfo.directoryAvailable !== false) {
      await perform('cli','gate_cli_launch',{ directory:cliInfo.directory, model:cliModel || null, sandbox:'read-only' },'launched','cliFailed');
    }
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
      const restore = !receivedRestore && !snapshot.surfaceHandoff && snapshot.remembered?.route === route ? snapshot.remembered.state : null;
      if (Object.hasOwn(snapshot,'remembered')) receivedRestore = true;
      if (restore) {
        applyHandoff(restore);
        receivedHandoff = JSON.stringify(snapshot.viewState);
        const options = restore.surface ?? {};
        for (const [name, count] of Object.entries(options.pages ?? {})) {
          if (Object.hasOwn(screens,name) && Number.isSafeInteger(count) && count >= TABLE_PAGE) pages.set(name,count);
        }
        if (Object.hasOwn(screens,options.settingsReturn)) settingsReturn = options.settingsReturn;
        releaseSettings.restoreSection(options.settingsSection);
        moreOpen = options.moreOpen === true;
        pickerOpen = options.pickerOpen === true;
        query = typeof options.query === 'string' ? options.query.slice(0,120) : '';
        searchSuspended = pickerOpen && Boolean(query.trim());
      } else applyHandoff(snapshot.viewState);
      finishPin();
      if (route === 'cli' && cliIdentity !== host().bindingGeneration) {
        cliInfo = undefined;
        void fetchCli();
      }
      paint();
      if (searchSuspended) {
        searchSuspended = false;
        if (pickerOpen && query.trim()) void searchChats();
      }
      if (restore) {
        const node = root.querySelector('.m2-panel-scroll');
        if (node) node.scrollTop = scroll.get(route) ?? 0;
      }
    },
    suspend() {
      clearTimeout(queryTimer);
      if (searching) { querySerial++; searching=false; searchSuspended=true; }
      memory?.flush();
    },
    focus() {
      root.querySelector(pickerOpen ? '#m2-chat-search' : '#panel-title')?.focus({ preventScroll: true });
      Promise.resolve(api.action('panel-focused')).catch(() => {});
    },
    closeTransient() {
      if (moreOpen || pickerOpen) {
        moreOpen = false;
        pickerOpen = false;
        paint(true);
        root.querySelector('[data-action="toggle-more"]')?.focus();
        return true;
      }
      if (route === 'settings') { navigate(settingsReturn); root.querySelector('[data-action=settings]')?.focus(); return true; }
      if (!feedback && !(route === 'context' && link !== null)) return false;
      if (!feedback && route === 'context') link = null;
      feedback = '';
      paint(true);
      return true;
    }
  };
}
