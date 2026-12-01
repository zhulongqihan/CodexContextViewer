const get = id => document.getElementById(id);
const make = (tag, value) => {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
};

const copy = {
  subtitle: ['本机用量看板','本機用量看板','Local usage dashboard'],
  refresh: ['刷新','重新整理','Refresh'],
  refreshed: ['最后刷新','最後更新','Last refreshed'],
  period: ['时间范围','時間範圍','Date range'],
  day: ['今天','今天','Today'],
  week: ['最近 7 天','最近 7 天','Last 7 days'],
  month: ['最近 30 天','最近 30 天','Last 30 days'],
  all: ['全部','全部','All time'],
  dateBasis: ['日期按 UTC','日期以 UTC 為準','Dates use UTC'],
  language: ['语言','語言','Language'],
  theme: ['主题','主題','Theme'],
  system: ['跟随系统','跟隨系統','System'],
  light: ['浅色','淺色','Light'],
  dark: ['深色','深色','Dark'],
  usage: ['用量概览','用量總覽','Usage overview'],
  sessions: ['会话','工作階段','Sessions'],
  previous: ['上一页','上一頁','Previous'],
  next: ['下一页','下一頁','Next'],
  requests: ['请求','請求','Requests'],
  totalTokens: ['累计 Token','累計 Token','Total tokens'],
  inputTokens: ['输入','輸入','Input'],
  cachedInputTokens: ['缓存','快取','Cached input'],
  outputTokens: ['输出','輸出','Output'],
  desktop: ['桌面端','桌面版','Desktop'],
  cli: ['CLI','CLI','CLI'],
  unknown: ['来源未知','來源未知','Unknown source'],
  untitled: ['本机会话','本機工作階段','Local session'],
  empty: ['此范围内没有已校验的会话','這個範圍內沒有已驗證的工作階段','No verified sessions in this range'],
  loading: ['正在读取本机记录','正在讀取本機記錄','Reading local records'],
  unavailable: ['暂时无法读取本机记录，可刷新重试','暫時無法讀取本機記錄，可重新整理','Local records unavailable. Try refreshing.'],
  complete: ['本机记录 · 索引读取完成','本機記錄 · 索引讀取完成','Local records · Index loaded'],
  partial: ['本机记录 · 仍有记录待解析','本機記錄 · 仍有記錄待解析','Local records · Some records are still being read'],
  count: ['显示 {start}–{end} 条，共 {total} 条','顯示第 {start}–{end} 筆，共 {total} 筆','Showing {start}–{end} of {total}'],
  countEmpty: ['共 0 条','共 0 筆','0 sessions'],
};
const locales = ['zh-CN','zh-TW','en'];
const themes = ['system','light','dark'];
const periods = {day:1,week:7,month:30};
const fields = ['requests','totalTokens','inputTokens','cachedInputTokens','outputTokens'];
const pageSize = 20;
const pollMillis = 2000;
const pollTimeoutMillis = 5000;
const dayMillis = 86_400_000;

function preference(key, values) {
  try {
    const saved = localStorage.getItem(key);
    if (values.includes(saved)) return saved;
  } catch {}
  return values[0];
}

function remember(key, value) {
  try { localStorage.setItem(key,value); } catch {}
}

let locale = preference('language',locales);
let theme = preference('theme',themes);
let period = 'all';
let page = 0;
let snapshot;
let status = 'loading';
let busy = false;
let number, sampledFormat, refreshedFormat;

const t = key => copy[key][locales.indexOf(locale)];
const print = count => Number.isFinite(count) ? number.format(count) : '—';

function localize() {
  document.documentElement.lang = locale;
  get('language').value = locale;
  for (const el of document.querySelectorAll('[data-copy]')) el.textContent = t(el.dataset.copy);
  number = new Intl.NumberFormat(locale);
  sampledFormat = new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});
  refreshedFormat = new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'medium'});
}

function setTheme() {
  document.documentElement.dataset.theme = theme;
  get('theme').value = theme;
}

function setTime(el, date, format) {
  el.dateTime = date.toISOString();
  el.textContent = format.format(date);
}

function renderSession(chat) {
  const li = document.createElement('li');
  const identity = document.createElement('div');
  const detail = make('p',[chat.model,t(chat.source === 'desktop' || chat.source === 'cli' ? chat.source : 'unknown')].filter(Boolean).join(' · '));
  const sampled = new Date(chat.sampledAt);
  if (chat.sampledAt && Number.isFinite(sampled.valueOf())) {
    const time = document.createElement('time');
    setTime(time,sampled,sampledFormat);
    detail.append(' · ',time);
  }
  identity.append(make('strong',chat.project || t('untitled')),detail);
  li.append(identity,make('span',print(chat.totals?.totalTokens) + ' Token'));
  return li;
}

function totalsFor(start, end) {
  if (!snapshot || period === 'all') return snapshot?.totals;
  const totals = {requests:0};
  for (const row of snapshot.days) {
    if (row.date < start || row.date > end) continue;
    for (const field of fields) {
      const value = row.totals[field];
      if (Number.isFinite(value)) totals[field] = (totals[field] ?? 0) + value;
    }
  }
  return totals;
}

function render() {
  if (get('status').textContent !== t(status)) get('status').textContent = t(status);
  const refreshed = new Date(snapshot?.refreshedAtMillis);
  const hasRefresh = Number.isFinite(refreshed.valueOf());
  get('last-refresh').hidden = !hasRefresh;
  if (hasRefresh) setTime(get('last-refresh').querySelector('time'),refreshed,refreshedFormat);

  const day = (hasRefresh ? refreshed.valueOf() : Date.now());
  const end = new Date(day).toISOString().slice(0,10);
  const start = period === 'all' ? '' : new Date(day - (periods[period] - 1) * dayMillis).toISOString().slice(0,10);
  const totals = totalsFor(start,end);
  get('totals').replaceChildren(...fields.map(field => {
    const box = document.createElement('div');
    box.append(make('dt',t(field)),make('dd',print(totals?.[field])));
    return box;
  }));

  get('pagination').hidden = !snapshot;
  if (!snapshot) return;
  const rows = period === 'all' ? snapshot.sessions : snapshot.sessions.filter(chat => {
    const date = chat.sampledAt?.slice(0,10);
    return date >= start && date <= end;
  });
  const lastPage = Math.max(0,Math.ceil(rows.length / pageSize) - 1);
  page = Math.min(page,lastPage);
  const offset = page * pageSize;
  const visible = rows.slice(offset,offset + pageSize);
  get('sessions').replaceChildren(...(visible.length ? visible.map(renderSession) : [make('li',t('empty'))]));
  const count = rows.length ? t('count').replace('{start}',print(offset + 1))
    .replace('{end}',print(offset + visible.length)).replace('{total}',print(rows.length)) : t('countEmpty');
  if (get('session-count').textContent !== count) get('session-count').textContent = count;
  get('previous').setAttribute('aria-disabled',String(page === 0));
  get('next').setAttribute('aria-disabled',String(page === lastPage));
}

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch('api',{cache:'no-store',signal:AbortSignal.timeout(pollTimeoutMillis)});
    if (!response.ok) throw new Error('Dashboard unavailable');
    const data = await response.json();
    if (!['complete','partial'].includes(data.coverage)) throw new Error('Dashboard unavailable');
    status = data.coverage;
    snapshot = data;
  } catch {
    status = 'unavailable';
  } finally {
    busy = false;
    render();
  }
}

get('period').addEventListener('change',event => {
  period = event.target.value;
  page = 0;
  render();
});
get('language').addEventListener('change',event => {
  locale = event.target.value;
  remember('language',locale);
  localize();
  render();
});
get('theme').addEventListener('change',event => {
  theme = event.target.value;
  remember('theme',theme);
  setTheme();
});
for (const [id,direction] of [['previous',-1],['next',1]]) {
  get(id).addEventListener('click',event => {
    if (event.currentTarget.getAttribute('aria-disabled') === 'true') return;
    page += direction;
    render();
  });
}
get('refresh').addEventListener('click',refresh);
document.addEventListener('visibilitychange',() => { if (!document.hidden) void refresh(); });
localize();
setTheme();
render();
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); },pollMillis);
