const get = key => document.getElementById(key);
const text = (tag, value) => { const el = document.createElement(tag); el.textContent = value; return el; };
const number = new Intl.NumberFormat('zh-CN');
const print = count => Number.isFinite(count) ? number.format(count) : '—';
const sourceName = source => ({desktop:'桌面端',cli:'CLI'})[source] ?? '来源未知';
const fields = [['requests','请求'],['totalTokens','累计 Token'],['inputTokens','输入'],['cachedInputTokens','缓存'],['outputTokens','输出']];
let busy = false;

function render(data) {
  get('status').textContent = ({complete:'本机 rollout · 已读完本次索引',partial:'本机 rollout · 仍有记录待解析',unavailable:'暂时无法读取本机记录'})[data.coverage] ?? '数据覆盖未知';
  const totals = {};
  for (const row of data.days ?? []) {
    for (const [field] of fields) {
      if (Number.isFinite(row.totals?.[field])) totals[field] = (totals[field] ?? 0) + row.totals[field];
    }
  }
  get('totals').replaceChildren(...fields.map(([field, label]) => {
    const box = document.createElement('div');
    box.append(text('dt',label),text('dd',print(totals[field])));
    return box;
  }));
  const rows = (data.sessions ?? []).slice(0,20);
  get('sessions').replaceChildren(...(rows.length ? rows.map(chat => {
    const li = document.createElement('li');
    const summary = document.createElement('div');
    summary.append(text('strong',chat.project || '本机会话'),text('p',[chat.model,sourceName(chat.source),chat.sampledAt].filter(Boolean).join(' · ')));
    li.append(summary,text('span',`${print(chat.totals?.totalTokens)} Token`));
    return li;
  }) : [text('li','暂无已校验的会话记录')]));
}

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch('api',{cache:'no-store',signal:AbortSignal.timeout(2500)});
    if (!response.ok) throw new Error('not available');
    render(await response.json());
  } catch { get('status').textContent = '本机看板暂时不可用，可刷新重试'; }
  finally { busy = false; }
}

get('refresh').addEventListener('click',refresh);
void refresh();
setInterval(refresh,2000);
