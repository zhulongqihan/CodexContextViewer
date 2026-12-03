import {quotaHistory, quotaWindow} from './quotas.mjs';
import { patchChildren, pollVisibleSurface, surfaceVisible } from './live-dom.mjs';

const MS_DAY = 86_400_000;
const FALLBACK_PALETTE = ['#e8edf1','#c7d8e8','#8db5d0','#4d8bb3','#236088'];
const LINE_COLORS = ['#4292cd','#c27632','#56a376','#9376b9','#d76373','#879a41'];
const SHORT_RANGE = {today:1,'3d':3,'5d':5,'7d':7,'30d':30};
const subscriptionDrafts = new WeakMap();
const labels = {
  analytics:['用量分析','用量分析','Usage analysis'], speed:['速度对比','速度比較','Speed comparison'], quota:['账号与共享池','帳號與共用池','Accounts and pools'], insights:['跨会话洞察','跨對話洞察','Cross-chat insights'],
  today:['今日','今日','Today'], '3d':['3 天','3 天','3 days'], '5d':['5 天','5 天','5 days'], '7d':['7 天','7 天','7 days'], '30d':['30 天','30 天','30 days'], all:['全部','全部','All'], custom:['自定义','自訂','Custom'],
  unknown:['未知','未知','Unknown'], empty:['当前筛选下暂无可验证记录','目前篩選下暫無可驗證記錄','No verified records for these filters'], partial:['索引尚不完整，统计反映已观测记录。','索引尚不完整，統計反映已觀測記錄。','Index coverage is partial. Figures reflect observed records.'],
  desktop:['桌面端','桌面端','Desktop'], cli:['CLI','CLI','CLI'], unassigned:['未归属','未歸屬','Unassigned'], source:['来源','來源','Source'], metric:['指标','指標','Metric'], agg:['统计口径','統計口徑','Aggregation'],
  first:['首字延迟','首字延遲','First token'], duration:['总耗时','總耗時','Total duration'], median:['中位数','中位數','Median'], mean:['平均值','平均值','Mean'], efficiency:['综合效率','整體效率','Aggregate efficiency'],
  apply:['应用','套用','Apply'], default:['设为默认','設為預設','Set as default'], reset:['重置','重設','Reset'], clear:['清空','清空','Clear'], save:['保存','儲存','Save'], cancel:['取消','取消','Cancel'], done:['已保存','已儲存','Saved'], failed:['操作失败','操作失敗','Operation failed'], invalid:['请核对日期和表单字段','請核對日期和表單欄位','Check the date range and form values'],
  begin:['起始日期','開始日期','Start date'], end:['结束日期','結束日期','End date'], period:['时间区间','時間區間','Date range'], prev:['上一段','上一段','Previous range'], next:['下一段','下一段','Next range'],
  trend:['走势','走勢','Trend'], rank:['模型排行','模型排行','Model ranking'], addModel:['添加对比模型','加入比較模型','Add comparison model'], model:['模型','模型','Model'], samples:['样本','樣本','Samples'], find:['搜索','搜尋','Search'], sort:['排序','排序','Sort'], export:['导出 CSV','匯出 CSV','Export CSV'], exported:['已导出','已匯出','Exported'],
  basis:['计时方式','計時方式','Timing method'], reported:['直接上报的速度','直接回報的速度','Reported speed'], logged:['用本轮总耗时计算','用本輪總耗時計算','Calculated from turn duration'], inferred:['整轮平均（含等待）','整輪平均（含等待）','Turn average (including wait)'], turn:['同一回合','同一回合','Same turn'], request:['单次请求','單次請求','Request'],
  modelDist:['Token 模型分布','Token 模型分佈','Token distribution by model'], tier:['档位','級別','Tier'], group:['分组','分組','Group'], log:['对数','對數','Logarithmic'], linear:['线性','線性','Linear'], scale:['刻度','刻度','Scale'], cache:['包含缓存','包含快取','Include cache'], hideUnknown:['隐藏未知项','隱藏未知項','Hide unknown values'],
  heat:['活动热力图','活動熱圖','Activity heatmap'], daily:['日','日','Day'], weekly:['周','週','Week'], monthly:['月','月','Month'], year:['今年','今年','This year'], monthlyActivity:['本月','本月','This month'],
  palette:['热力图五档配色','熱圖五級配色','Five activity colors'], level:['颜色档位','顏色級別','Color level'], saveColors:['保存配色','儲存配色','Save colors'], resetColors:['还原全部配色','還原全部配色','Reset all colors'],
  total:['累计 Token','累計 Token','Total tokens'], input:['输入 Token','輸入 Token','Input tokens'], output:['输出 Token','輸出 Token','Output tokens'], cached:['缓存 Token','快取 Token','Cached tokens'], date:['日期','日期','Date'], useCount:['请求数','請求數','Requests'],
  lastWeek:['近 7 日','近 7 日','Last 7 days'], prevWeek:['此前 7 日','此前 7 日','Prior 7 days'], tools:['常用工具','常用工具','Top tools'], commands:['常用命令','常用命令','Top commands'], skills:['常用技能','常用技能','Top skills'], archive:['会话档案','對話檔案','Chat archive'], project:['项目','專案','Project'], open:['打开','開啟','Open'], recent:['最近活跃','最近活躍','Most recent'], cost:['API 参考费用','API 參考費用','API reference cost'],
  account:['账号','帳號','Account'], pool:['共享池','共用池','Pool'], quotaRemain:['剩余额度','剩餘額度','Quota remaining'], resetAt:['重置时间','重設時間','Reset time'], quotaBasis:['账号和共享池来自本机日志的可核对归属。','帳號和共用池來自本機日誌可核對的歸屬。','Accounts and pools are based on verifiable local rollout metadata.'],
  quotaShort:['短周期','短週期','Short window'], quotaWeek:['周额度','週額度','Weekly'], quotaPeriod:['周期','週期','Window'], quotaStale:['待更新','待更新','Awaiting update'], quotaSample:['上次采样','上次取樣','Last sample'], quotaNoSample:['没有记录采样时间','未記錄取樣時間','Sample time unavailable'], quotaRefresh:['刷新额度','重新整理額度','Refresh quota'],
  sub:['订阅详情','訂閱詳情','Subscription'], paid:['自定义实付','自訂實付','Custom amount paid'], method:['获取方式','取得方式','Acquisition'], region:['地区','地區','Region'], currency:['币种','幣別','Currency'], amount:['实付金额','實付金額','Amount paid'], cycle:['周期','週期','Billing cycle'], expiry:['有效期','有效期','Valid through'], note:['备注','備註','Note'],
  direct:['直接订阅','直接訂閱','Direct'], store:['应用商店','應用商店','App store'], organization:['组织提供','組織提供','Organization'], other:['其他','其他','Other'], month:['月付','月付','Monthly'], annual:['年付','年付','Yearly'], once:['一次性','一次性','One-time'],
};

Object.assign(labels,{
  recentTotal:['近 7 天 · 本机 Token','近 7 天 · 本機 Token','Local tokens · last 7 days'], hitRate:['缓存命中率','快取命中率','Cache hit rate'], versus:['较前 7 天','較前 7 天','vs previous 7 days'], localDays:['本地日期','本機日期','Local dates'], otherModels:['其他','其他','Other'],
  noRecord:['无记录','無記錄','No record'], notReported:['未上报','未回報','Not reported'], missingRate:['缺费率','缺費率','Missing rate'], activityZero:['0 用量','0 用量','Zero usage'], low:['较少','較少','Less'], high:['较多','較多','More'], unavailable:['暂时读不到本地记录','暫時讀不到本機記錄','Local records unavailable'], indexing:['正在整理本地记录','正在整理本機記錄','Preparing local records'], paused:['采集已暂停','擷取已暫停','Collection paused'],
  sameSamples:['同口径样本','同口徑樣本','Comparable samples'], limitModels:['已选 6 个，移除一个再添加','已選 6 個，移除一個再加入','6 selected. Remove one to add another.'], removeModel:['移除','移除','Remove'], previousPage:['上一页','上一頁','Previous page'], nextPage:['下一页','下一頁','Next page'],
  accountAlias:['设置账号别名','設定帳號別名','Set account nickname'], nickname:['别名','別名','Nickname'], anonymous:['匿名账号','匿名帳號','Anonymous account'], untilReset:['后重置','後重設','until reset'], timeHour:['小时','小時','h'], timeMin:['分钟','分鐘','min'], paidAmount:['订阅实付','訂閱實付','Subscription paid'],
  previewArchive:['在 Viewer 查看','在 Viewer 查看','View in Viewer'], pinArchive:['固定到当前窗口','固定到目前視窗','Pin to current window'], archiveLimit:['档案仅显示最近 2,000 条','檔案僅顯示最近 2,000 筆','Archive shows the latest 2,000 chats'], scopedRanks:['两周内常用','兩週內常用','Most used in these two weeks'],
});

const finite = n => typeof n === 'number' && Number.isFinite(n);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export function weekDay(value) {
  // A date-only control denotes the named calendar day, regardless of time zone.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(value) / MS_DAY;
  const date = new Date(value);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_DAY;
}
const dayText = value => new Date(value * MS_DAY).toISOString().slice(0,10);
const timestamp = value => typeof value === 'number' ? value * (value > 1e12 ? 1 : 1000) : Date.parse(value);
const hex = value => /^#[0-9a-f]{6}$/i.test(value);
const money = (value, currency, locale) => finite(value) ? new Intl.NumberFormat(locale,{style:'currency',currency,maximumFractionDigits:4}).format(value) : '—';
const sum = (rows, field) => rows.reduce((value,row) => finite(row.totals?.[field]) ? (value ?? 0) + row.totals[field] : value, null);
const basisKey = { 'reported-rate':'reported','logged-turn-duration':'logged','client-observed-turn':'inferred' };

export function timeRange(period, state = {}, now = Date.now()) {
  const to = weekDay(now);
  if (period === 'all') return [-Infinity, to];
  if (period === 'custom') return [weekDay(state.begin),weekDay(state.end)];
  const date = new Date(now);
  const before = period === 'year' ? Date.UTC(date.getFullYear(),0,1) / MS_DAY
    : period === 'monthly' ? Date.UTC(date.getFullYear(),date.getMonth(),1) / MS_DAY
      : to - ((SHORT_RANGE[period] ?? ({daily:1,weekly:7})[period] ?? 7) - 1);
  const length = to - before + 1;
  const offset = Number.isInteger(state.offset) ? state.offset * length : 0;
  return [before + offset, to + offset];
}

function inRange(value, range) { const day = weekDay(value); return Number.isFinite(day) && day >= range[0] && day <= range[1]; }

export function displaySpeed(samples, options) {
  const metric = ({speed:'tokensPerSecond',first:'timeToFirstTokenMs',duration:'latencyMs'})[options.metric];
  const metricValue = row => metric === 'tokensPerSecond' ? row[metric] : row[metric] / 1000;
  const range = timeRange(options.period,options);
  const basisOf = row => options.metric === 'speed' ? row.basis ?? 'unspecified' : row.scope ?? 'unspecified';
  const valid = samples.filter(row => typeof row.model === 'string' && finite(row[metric]) && row[metric] >= 0 &&
    (options.source === 'all' || row.source === options.source) && inRange(row.sampledAt ?? row.at,range));
  const methods = new Map();
  for (const row of valid) { const basis = basisOf(row); methods.set(basis,(methods.get(basis) ?? 0)+1); }
  const basis = methods.has(options.basis) ? options.basis : [...methods].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  const rows = valid.filter(row => basisOf(row) === basis && (options.aggregation !== 'efficiency' || metric !== 'tokensPerSecond' ||
    (finite(row.latencyMs) && row.latencyMs > 0))).map(row => ({...row, v:metricValue(row)}));
  const aggregate = group => {
    const sorted = group.map(row=>row.v).sort((a,b)=>a-b);
    if (!sorted.length) return null;
    if (options.aggregation === 'efficiency' && metric === 'tokensPerSecond') {
      const clocked = group.filter(row => finite(row.latencyMs) && row.latencyMs > 0);
      const time = clocked.reduce((total,row)=>total+row.latencyMs,0);
      return time ? clocked.reduce((total,row)=>total+row.v*row.latencyMs,0)/time : null;
    }
    if (options.aggregation === 'mean') return sorted.reduce((a,b)=>a+b,0)/sorted.length;
    return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
  };
  const byModel = new Map();
  for (const row of rows) {
    if (!byModel.has(row.model)) byModel.set(row.model,[]);
    byModel.get(row.model).push(row);
  }
  const rank = [...byModel].map(([model, group]) => {
    const days=new Map();
    for(const row of group) { const day=weekDay(row.sampledAt ?? row.at); if(!days.has(day)) days.set(day,[]); days.get(day).push(row); }
    return {model,count:group.length,value:aggregate(group),points:[...days].sort((a,b)=>a[0]-b[0]).map(([day,samples])=>[day,aggregate(samples)]).filter(([,value])=>finite(value))};
  });
  return {basis,methods:[...methods.keys()],rank,range};
}

function csvCell(value) {
  let cell = String(value ?? '');
  if (/^[=+@\-\t\r\n]/.test(cell.trimStart()) || /^[\t\r\n]/.test(cell)) cell = `'${cell}`;
  return `"${cell.replaceAll('"','""')}"`;
}

export function speedCsv(rows, state, basis) {
  return 'model,metric,value,samples,aggregation,basis\r\n' + rows.map(row => [row.model,state.metric,row.value,row.count,state.aggregation,basis].map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function readHeat(rows, range) {
  const result = new Map();
  for (const row of rows) {
    if (!inRange(row.date,range)) continue;
    const index = weekDay(row.date);
    if (!result.has(index)) result.set(index,[]);
    result.get(index).push(row);
  }
  return [...result].sort((a,b)=>a[0]-b[0]).map(([day,buckets])=>({day,total:sum(buckets,'totalTokens'),input:sum(buckets,'inputTokens'),output:sum(buckets,'outputTokens'),cache:sum(buckets,'cachedInputTokens'),requests:sum(buckets,'requests')}));
}

function select(key, text, values, current, t, prefix = 'state') {
  return `<label class="m3a-select">${esc(text)}<select data-${prefix}="${key}">${values.map(value => {
    const item = Array.isArray(value) ? value : [value,t(value)];
    return `<option value="${esc(item[0])}"${item[0]===current?' selected':''}>${esc(item[1])}</option>`;
  }).join('')}</select></label>`;
}

function toggle(key, text, on) { return `<label class="m3a-toggle"><input type="checkbox" data-state="${key}"${on?' checked':''}> ${esc(text)}</label>`; }
function button(action, text, disabled=false) { return `<button type="button" data-action="${action}"${disabled?' disabled':''}>${esc(text)}</button>`; }
function field(label, key, value, type='text', config='') { return `<label class="m3a-select">${esc(label)}<input name="${key}" type="${type}" value="${esc(value)}" ${config}></label>`; }

function lineChart(rows, range, t, number, unit) {
  const points = rows.flatMap(row=>row.points);
  if (!points.length) return `<p class="m3a-empty">${t('empty')}</p>`;
  const span = Math.max(1, Math.max(...points.map(([d])=>d))-Math.min(...points.map(([d])=>d)));
  const firstDay = Math.min(...points.map(([d])=>d));
  const first = Number.isFinite(range[0]) ? Math.max(range[0], firstDay - Math.min(30,range[1]-range[0])) : firstDay;
  const last = Math.max(first+span,range[1]);
  const observedMax = Math.max(0.01,...points.map(([,y])=>y));
  const place = 10 ** Math.floor(Math.log10(observedMax / 4));
  const step = ([1,2,2.5,5,10].find(n=>n*place>=observedMax/4) ?? 10) * place;
  const max = step * 4;
  const x = day => 58+610*(day-first)/(last-first);
  const y = value => 171-145*value/max;
  const axis = [0,.25,.5,.75,1].map(mark=>`<line x1="58" y1="${y(max*mark)}" x2="668" y2="${y(max*mark)}"/><text x="51" y="${y(max*mark)+4}" text-anchor="end">${esc(number(max*mark,1))}</text>`).join('');
  const tracks = rows.map((row,i) => {
    const color=LINE_COLORS[i%LINE_COLORS.length];
    const segments = [];
    row.points.forEach(([day,value], index) => {
      if (!index || day - row.points[index-1][0] > 1) segments.push([]);
      segments.at(-1).push(`${x(day)},${y(value)}`);
    });
    return `${segments.filter(part=>part.length>1).map(part=>`<polyline fill="none" stroke="${color}" stroke-width="2" points="${part.join(' ')}"/>`).join('')}${row.points.map(([day,value])=>`<circle cx="${x(day)}" cy="${y(value)}" r="3" fill="${color}"><title>${esc(`${row.model} · ${dayText(day)} · ${number(value,2)} ${unit}`)}</title></circle>`).join('')}`;
  }).join('');
  return `<figure class="m3a-chart"><svg viewBox="0 0 690 202" role="img" aria-label="${t('trend')}">${axis}${tracks}<text x="58" y="193">${dayText(first)}</text><text x="668" y="193" text-anchor="end">${dayText(last)}</text></svg><figcaption>${rows.map((row,i)=>`<span><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="${LINE_COLORS[i%LINE_COLORS.length]}"/></svg><span>${esc(row.model)}</span></span>`).join('')}</figcaption></figure>`;
}

export function mountAnalytics(root, options = {}) {
  const {route='analytics',locale='zh-CN',onState=()=>{},onPreviewThread=()=>{},onPinThread=()=>{},
    onRequest,onSettings=async()=>{},onExport=async()=>{},onRefresh=()=>{},onPaint,onDataReady} = options;
  let data = options.data ?? {};
  const l = locale==='en'?2:locale==='zh-TW'?1:0;
  const t = key => labels[key]?.[l] ?? key;
  const num = (value, digits=0) => finite(value) ? new Intl.NumberFormat(locale,{maximumFractionDigits:digits}).format(value) : '—';
  const settings = {...options.settings};
  let state = {...({period:'7d',offset:0,source:'all',metric:'speed',aggregation:'median',sort:'metric',search:'',basis:'',unit:'model',
    scale:'log',cache:true,hideUnknown:false,heatPeriod:'30d',heatOffset:0,archive:'recent',archivePage:1,speedPage:1,selectedDay:null}),
    ...(route==='speed'?settings.speedDefault:null), ...options.state};
  let competitors = Array.isArray(state.models) ? state.models.slice(0,6) : null;
  let palette = Array.isArray(settings.palette) && settings.palette.length === 5 && settings.palette.every(hex) ? [...settings.palette] : [...FALLBACK_PALETTE];
  let feedback = '';
  let subDraft = subscriptionDrafts.get(root.ownerDocument) ?? null;
  let waiting = Boolean(onRequest && !data.revision);
  let disposed = false, requestEpoch = 0, requestKey = '', searchTimeout, revision;
  let aliasTarget = null;
  const template = root.ownerDocument.createElement('template');
  const scopedRows = () => (Array.isArray(data.days) ? data.days : []).filter(row=>!row.source || state.source==='all'||row.source===state.source);
  const s = (name,text,values) => select(name,text,values,state[name],t);
  const comparison = () => [timeRange('7d'),timeRange('7d',{offset:-1})];
  const heatRange = () => state.heatPeriod==='all' ? [weekDay(Date.now())+state.heatOffset*366-365,weekDay(Date.now())+state.heatOffset*366]
    : timeRange(state.heatPeriod,{offset:state.heatOffset});
  const table = (headers, rows) => `<div class="m3a-table"><table><thead><tr>${headers.map(key=>`<th scope="col">${esc(key)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const empty = () => `<p class="m3a-empty">${t('empty')}</p>`;
  const cell = val => `<td>${esc(val)}</td>`;

  function pager(kind,page,lastPage) {
    return lastPage > 1 ? `<div class="m3a-controls" data-key="${kind}-pages">${button(kind+'-prev',t('previousPage'),page<=1)}
      <span aria-live="polite">${num(page)} / ${num(lastPage)}</span>${button(kind+'-next',t('nextPage'),page>=lastPage)}</div>` : '';
  }

  function speedModel() {
    const range = timeRange(state.period,state);
    if (data.speedReport) {
      const model = data.speedReport;
      return {...model, range, lines:model.series.map(row=>({...row,points:row.points.map(([day,value])=>[weekDay(day),value])}))};
    }
    const model = displaySpeed(Array.isArray(data.speed)?data.speed:[], state);
    const best = model.rank.toSorted((a,b)=>b.count-a.count);
    const ranking = sortSpeed(model.rank.filter(row=>row.model.toLocaleLowerCase().includes(String(state.search).toLocaleLowerCase())));
    const selected = competitors ?? best.slice(0,3).map(row=>row.model);
    const lastPage = Math.max(1,Math.ceil(ranking.length/20)), page=Math.min(lastPage,state.speedPage);
    return {...model, page,lastPage, selected, models:model.rank.map(row=>row.model), exportRank:ranking,
      rank:ranking.slice((page-1)*20,page*20), sampleCount:model.rank.reduce((total,row)=>total+row.count,0),
      lines:selected.flatMap(name=>model.rank.filter(row=>row.model===name))};
  }

  function sortSpeed(rank) {
    return rank.toSorted((a,b)=> {
      const metric = state.metric==='speed' ? (b.value??-Infinity)-(a.value??-Infinity) : (a.value??Infinity)-(b.value??Infinity);
      return (state.sort==='samples' ? b.count-a.count : metric) || b.count-a.count || a.model.localeCompare(b.model);
    });
  }

  function speed() {
    const mode = speedModel();
    const unit = state.metric==='speed'?'tok/s':'s';
    const ranking = mode.rank, selected = mode.selected, lines = mode.lines;
    const metrics=[['speed',t('speed')],'first','duration'];
    const aggs=state.metric==='speed'?['median','mean','efficiency']:['median','mean'];
    const rangeOptions=['today','3d','5d','7d','30d','all','custom'];
    return `<header><h2>${t('speed')}</h2>${button('export',t('export'),!ranking.length)}</header>
      <form class="m3a-controls" data-form="speed">${s('period',t('period'),rangeOptions)}${s('source',t('source'),['all','desktop','cli'])}${s('metric',t('metric'),metrics)}${s('aggregation',t('agg'),aggs)}
      ${mode.methods.length ? s('basis',t('basis'),mode.methods.map(key=>[key,t(basisKey[key]??key)])) : ''}
      ${state.period==='custom'?field(t('begin'),'begin',state.begin,'date','required')+field(t('end'),'end',state.end,'date','required')+'<button type="submit">'+t('apply')+'</button>':''}
      ${button('speed-default',t('default'))}${button('speed-reset',t('reset'))}</form>
      <section data-key="speed-trend"><header><h3>${t('trend')} <small>${unit}</small></h3><div class="m3a-controls">${selected.length < 6
        ? select('models',t('addModel'),[['',t('addModel')],...mode.models.filter(model=>!selected.includes(model)).map(model=>[model,model])],'',t,'select')
        : `<span class="m3a-note">${t('limitModels')}</span>`}${button('speed-clear',t('clear'),!selected.length)}</div></header>
      <div class="m3a-compare">${selected.map(model=>`<button type="button" data-remove-model="${esc(model)}" title="${esc(t('removeModel')+' '+model)}" aria-label="${esc(t('removeModel')+' '+model)}"><span>${esc(model)}</span><b aria-hidden="true">×</b></button>`).join('')}</div>
      <p class="m3a-note">${esc(mode.basis ? t(basisKey[mode.basis]??mode.basis) : t('notReported'))} · ${num(mode.sampleCount)} ${t('sameSamples')}</p>${lineChart(lines,mode.range,t,num,unit)}</section>
      <section><header><h3>${t('rank')}</h3></header><div class="m3a-controls">${field(t('find'),'speed-search',state.search,'search','data-state="search"')}${s('sort',t('sort'),[['metric',t('metric')],'samples'])}</div>
      ${ranking.length ? table([t('model'),t('metric'),t('sameSamples')],ranking.map(row=>`<tr data-key="speed-${esc(row.model)}"><td class="m3a-model" title="${esc(row.model)}">${esc(row.model)}</td>${cell(finite(row.value)?num(row.value,2)+' '+unit:t('notReported'))}${cell(num(row.count))}</tr>`)) : empty()}
      ${pager('speed',mode.page,mode.lastPage)}</section>`;
  }

  function heatmap() {
    const range = heatRange();
    const items = readHeat(scopedRows(),range);
    const start = Math.max(range[0],range[1]-365);
    const days = Array.from({length:range[1]-start+1}, (_,index)=>start+index);
    const firstColumnDay = start - ((start+4)%7+7)%7;
    const column = day => Math.floor((day-firstColumnDay)/7)+1;
    const monthMarkers = days.filter(day => day===start || dayText(day).endsWith('-01'));
    const monthLabels=monthMarkers.map((day,i)=> (i!==0 || !monthMarkers[1] || column(day)!==column(monthMarkers[1]))
      ? `<span style="grid-column:${column(day)}" data-month>${esc(new Intl.DateTimeFormat(locale,{month:'short',timeZone:'UTC'}).format(day*MS_DAY))}</span>` : '').join('');
    const index = new Map(items.map(row=>[row.day,row]));
    const positive = items.map(row=>row.total).filter(value=>finite(value)&&value>0).sort((a,b)=>a-b);
    const thresholds = [0.25,0.5,0.75].map(part=>positive[Math.floor((positive.length-1)*part)]);
    const item = index.get(Number.isFinite(state.selectedDay)?state.selectedDay:range[1]);
    const grid = days.map(day=>{
      const record = index.get(day), value=record?.total;
      const level = finite(value)&&value>0 ? 1+thresholds.filter(limit=>value>limit).length : 0;
      const status = !record ? 'empty' : !finite(value) ? 'missing' : value===0 ? 'zero' : 'observed';
      const tip = `${dayText(day)} · ${!record ? t('noRecord') : finite(value) ? num(value)+' Token' : t('notReported')}`;
      return `<button type="button" class="m3a-heat-day" style="grid-column:${column(day)};grid-row:${(day-firstColumnDay)%7+2};--day-color:${palette[level]}"
        data-day="${day}" data-status="${status}" data-key="day-${day}" title="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${state.selectedDay===day}"></button>`;
    }).join('');
    return `<section data-key="heatmap"><header><h3>${t('heat')}</h3><span class="m3a-note">${dayText(start)} – ${dayText(range[1])} · ${t('localDays')}</span></header><div class="m3a-controls">${s('heatPeriod',t('period'),['30d','daily','weekly','monthly','year','all'])}${button('heat-prev',t('prev'))}${button('heat-next',t('next'),state.heatOffset>=0)}</div>
      <div class="m3a-heat-panel"><div><div class="m3a-heat-wrap"><div class="m3a-heat">${monthLabels}${grid}</div></div>
      <div class="m3a-heat-key"><span><i data-status="empty" aria-hidden="true"></i>${t('noRecord')}</span><span><i data-status="missing" aria-hidden="true"></i>${t('notReported')}</span><span><i data-status="zero" style="--day-color:${palette[0]}" aria-hidden="true"></i>${t('activityZero')}</span>
        <span>${t('low')} ${palette.slice(1).map(color=>`<i data-status="observed" style="--day-color:${color}" aria-hidden="true"></i>`).join('')} ${t('high')}</span></div></div>
      <dl class="m3a-metrics"><div><dt>${t('date')}</dt><dd>${dayText(state.selectedDay ?? range[1])}</dd></div>${[['total','total'],['input','input'],['output','output'],['cache','cached']].map(([key,label])=>`<div><dt>${t(label)}</dt><dd>${!item ? t('noRecord') : finite(item[key]) ? num(item[key]) : t('notReported')}</dd></div>`).join('')}</dl></div>
      <details class="m3a-palette"><summary>${t('palette')}</summary><form data-form="palette"><div class="m3a-controls">${palette.map((value,index)=>field(`${t('level')} ${index+1}`,`color${index}`,value,'color',`data-color-index="${index}"`)+button(`color-${index}`,`${t('reset')} ${index+1}`)).join('')}</div><div class="m3a-controls"><button type="submit">${t('saveColors')}</button>${button('palette-reset',t('resetColors'))}</div></form></details></section>`;
  }

  function distribution() {
    const range=timeRange(state.period,state);
    const bins=new Map();
    for(const row of scopedRows().filter(row=>inRange(row.date,range))) {
      const group=row[state.unit];
      if(!group && state.hideUnknown) continue;
      if (!bins.has(group??t('unknown'))) bins.set(group??t('unknown'),[]);
      bins.get(group??t('unknown')).push(row);
    }
    const localDistribution = [...bins].map(([name,rows]) => {
      const total=sum(rows,'totalTokens'), cache=sum(rows,'cachedInputTokens');
      return [name,state.cache ? total : finite(total)&&finite(cache) ? Math.max(0,total-cache): null];
    }).sort((a,b)=>(b[1]??-1)-(a[1]??-1));
    const values = data.distribution ? data.distribution.map(item=>[item.other?t('otherModels'):item.name??t('unknown'),item.value])
      : localDistribution.slice(0,8);
    if (!data.distribution && localDistribution.length>8) {
      values.push([t('otherModels'),localDistribution.slice(8).reduce((total,[,value])=> finite(value)?(total??0)+value:total,null)]);
    }
    const max = Math.max(1,...values.map(([,value])=>value??0));
    const width = value => state.scale==='log'?100*Math.log1p(value)/Math.log1p(max):100*value/max;
    const [last, previous] = comparison();
    const summaryRows = scopedRows();
    const summary = data.summary?.current;
    const current = summaryRows.filter(row=>inRange(row.date,last));
    const recentTotal = summary ? summary.totalTokens : sum(current,'totalTokens');
    const recentCache = summary ? summary.cachedInputTokens : sum(current,'cachedInputTokens');
    const recentInput = summary ? summary.inputTokens : sum(current,'inputTokens');
    const before = data.summary ? data.summary.previous.totalTokens : sum(summaryRows.filter(row=>inRange(row.date,previous)),'totalTokens');
    const change = finite(recentTotal) && finite(before) && before>0 ? (recentTotal-before)/before : null;
    const percent = (value, signed=false) => finite(value) ? new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:1,signDisplay:signed?'exceptZero':'auto'}).format(value) : t('notReported');
    return `<header><h2>${t('analytics')}</h2></header>
      <dl class="m3a-metrics m3a-topline" data-key="usage-overview"><div><dt>${t('recentTotal')}</dt><dd>${finite(recentTotal) ? num(recentTotal) : t('noRecord')}</dd></div>
      <div><dt>${t('hitRate')}</dt><dd>${percent(finite(recentCache)&&recentInput>0 ? recentCache / recentInput : null)}</dd></div>
      <div><dt>${t('versus')}</dt><dd>${percent(change,true)}</dd></div></dl>
      <section data-key="distribution"><header><h3>${t('modelDist')}</h3><span class="m3a-note">${dayText(range[0])} – ${dayText(range[1])}</span></header>
      <div class="m3a-controls">${s('period',t('period'),['7d','30d'])}${s('source',t('source'),['all','desktop','cli'])}${s('unit',t('group'),['model','tier'])}${s('scale',t('scale'),['linear','log'])}${toggle('cache',t('cache'),state.cache)}${toggle('hideUnknown',t('hideUnknown'),state.hideUnknown)}${button('prev',t('prev'))}${button('next',t('next'),state.offset>=0)}</div>
      ${values.length ? `<ul class="m3a-dist">${values.map(([name,value])=>`<li><span title="${esc(name)}">${esc(name)}</span><progress max="100" value="${finite(value)?width(value):0}" aria-label="${esc(`${name} · ${num(value)} Token`)}"></progress><strong>${finite(value)?num(value):t('notReported')}</strong></li>`).join('')}</ul>` : empty()}</section>${heatmap()}${subscriptionForm()}`;
  }

  function subscriptionForm() {
    const saved = settings.subscription;
    const s0 = subDraft ?? saved ?? {method:'direct',region:'',currency:'USD',amount:'',cycle:'month',expiry:'',note:''};
    return `<section data-key="subscription"><header><h3>${t('paidAmount')}</h3><strong>${saved ? esc(money(saved.amount,saved.currency,locale)) : t('notReported')}</strong></header>
    <details${subDraft?' open':''}><summary>${t('paid')}</summary><form class="m3a-sub" data-form="subscription">
    ${select('method',t('method'),['direct','store','organization','other'],s0.method,t,'sub')}${field(t('region'),'region',s0.region,'text','maxlength="40"')}${field(t('currency'),'currency',s0.currency,'text','minlength="3" maxlength="3" pattern="[A-Za-z]{3}" required')}
    ${field(t('amount'),'amount',s0.amount,'number','min="0" max="1000000" step="any" required')}${select('cycle',t('cycle'),['month',['year',t('annual')],'once'],s0.cycle,t,'sub')}${field(t('expiry'),'expiry',s0.expiry,'date')}${field(t('note'),'note',s0.note,'text','maxlength="200"')}
    <div class="m3a-controls"><button type="submit">${t('save')}</button>${button('subscription-cancel',t('cancel'))}${button('subscription-clear',t('clear'),!saved)}</div></form></details></section>`;
  }

  function accounts() {
    const accounts = Array.isArray(data.quotaAccounts) ? data.quotaAccounts : [];
    const now = Date.now();
    const time = value => value === null ? t('notReported') : new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'}).format(value);
    const lines = accounts.map((account,index)=>{
      const key = account.accountId || (account.threadId ? 'session:'+account.threadId : '');
      const nickname = settings.accountAliases?.[key] ?? account.label ?? `${t('anonymous')} ${index+1}`;
      const windows = Array.isArray(account.windows) && account.windows.length ? account.windows : [null];
      const readings = windows.map(item=>quotaWindow(item, account.sampledAt, now)).sort((a,b)=>
        (a.cycle==='short'?0:a.cycle==='week'?1:2)-(b.cycle==='short'?0:b.cycle==='week'?1:2)
        || (a.state==='current'?0:1)-(b.state==='current'?0:1) || (a.remaining??Infinity)-(b.remaining??Infinity));
      const quotaCards = readings.map(window=>{
        const cycle = t(window.cycle === 'short' ? 'quotaShort' : window.cycle === 'week' ? 'quotaWeek' : 'quotaPeriod');
        const value = window.state === 'current' ? num(window.remaining,1)+'%' : window.state === 'stale' ? t('quotaStale') : t('notReported');
        const sample = window.sampledAt === null ? t('quotaNoSample') : time(window.sampledAt);
        const minutes = Math.ceil((window.resetsAt-now)/60_000);
        const until = window.state==='current' && minutes > 0
          ? ` · ${minutes>=60?`${num(Math.floor(minutes/60))} ${t('timeHour')} `:''}${num(minutes%60)} ${t('timeMin')} ${t('untilReset')}` : '';
        return `<div class="m3a-quota-reading" data-quota-state="${window.state}"><span>${cycle}${window.pool?' · '+esc(window.pool):''}</span>
          <strong>${esc(value)}</strong><span>${esc(until.slice(3))}</span><small title="${esc(time(window.resetsAt))}">${window.state === 'stale' ? esc(quotaHistory(window, locale)) : t('quotaSample')+' · '+esc(sample)}</small></div>`;
      });
      return `<article class="m3a-quota-account" data-key="account-${esc(key||index)}"><header><h3>${esc(nickname)}</h3>
        <span>${esc(account.planType ?? '')}</span>${key ? `<button type="button" data-alias="${esc(key)}">${t('accountAlias')}</button>` : ''}</header>
        ${aliasTarget===key ? `<form class="m3a-controls" data-form="alias">${field(t('nickname'),'nickname',settings.accountAliases?.[key]??'','text','maxlength="32"')}
        <button type="submit">${t('save')}</button>${button('alias-cancel',t('cancel'))}</form>` : ''}
        <div class="m3a-quota-grid">${quotaCards.join('')}</div></article>`;
    });
    return `<header><h2>${t('quota')}</h2>${button('refresh',t('quotaRefresh'))}</header><section data-key="accounts" class="m3a-account-list">${lines.length?lines.join(''):empty()}</section>${subscriptionForm()}`;
  }

  function insights() {
    const [last, previous] = comparison();
    const compare = [[t('lastWeek'),last],[t('prevWeek'),previous]];
    const when = state.selectedDay===null?null:Number(state.selectedDay);
    const rows = (Array.isArray(data.sessions) ? data.sessions : []).filter(chat => (state.source==='all'||chat.source===state.source)
      && (when===null||weekDay(chat.sampledAt)===when) && (!state.search || [chat.project,chat.preview,chat.model].some(value=>typeof value==='string'&&value.toLowerCase().includes(String(state.search).toLowerCase()))));
    const sorter = (a,b) => state.archive==='recent' ? timestamp(b.sampledAt)-timestamp(a.sampledAt)
      : (b.totals?.[state.archive==='cost'?'estimatedUsd':'totalTokens']??-1)-(a.totals?.[state.archive==='cost'?'estimatedUsd':'totalTokens']??-1);
    const pageSize=20, lastPage=data.archive?.lastPage ?? Math.max(1,Math.ceil(rows.length/pageSize));
    const page=data.archive?.page ?? Math.max(1,Math.min(state.archivePage,lastPage));
    const visible = data.archive?.items ?? rows.sort(sorter).slice((page-1)*pageSize,page*pageSize);
    const summaries = ['tools','commands','skills'].map(key=>{
      const values = Array.isArray(data[key]) ? data[key] : [];
      return `<div><h4>${t(key)}</h4>${values.length ? `<ol>${values.slice(0,6).map(row=>`<li><span>${esc(row.name)}</span><strong>${num(row.count)}</strong></li>`).join('')}</ol>`:empty()}</div>`;
    });
    return `<header><h2>${t('insights')}</h2></header><section data-key="insight-totals"><dl class="m3a-metrics">${compare.map(([label,range],index)=>{
      const all=scopedRows().filter(row=>inRange(row.date,range));
      const totals = data.summary?.[index===0?'current':'previous'];
      const tokens = totals ? totals.totalTokens : sum(all,'totalTokens');
      const requests = totals ? totals.requests : sum(all,'requests');
      return `<div><dt>${label}</dt><dd>${finite(tokens)?num(tokens)+' Token':t('noRecord')}</dd><small>${finite(requests)?num(requests)+' '+t('useCount'):t('notReported')}</small></div>`;
    }).join('')}</dl><p class="m3a-note">${t('scopedRanks')} · ${dayText(previous[0])} – ${dayText(last[1])} · ${t('localDays')}</p><div class="m3a-insights-groups">${summaries.join('')}</div></section>
    <section data-key="archive"><header><h3>${t('archive')}</h3><span>${num(data.archive?.count ?? rows.length)}</span></header>
    <div class="m3a-controls">${s('source',t('source'),['all','desktop','cli'])}${field(t('find'),'archive-search',state.search,'search','data-state="search" maxlength="200"')}${s('archive',t('sort'),['recent','total','cost'])}${field(t('date'),'archive-date',when===null?'':dayText(when),'date','data-state="selectedDay"')}${button('archive-clear',t('clear'),when===null&&!state.search&&state.source==='all'&&state.archive==='recent')}</div>
    ${data.archive?.truncated || data.archiveTruncated ? `<p class="m3a-note">${t('archiveLimit')}</p>` : ''}
    ${visible.length ? `<ol class="m3a-archive">${visible.map(chat=>`<li data-key="chat-${esc(chat.threadId)}">
        <div><strong>${esc(chat.project??t('unknown'))}</strong>${chat.preview?`<span>${esc(chat.preview)}</span>`:''}
        <small title="${esc(chat.model??t('notReported'))}">${esc(chat.model??t('notReported'))} · ${t(chat.source??'unknown')} · ${esc(finite(timestamp(chat.sampledAt))?new Date(timestamp(chat.sampledAt)).toLocaleDateString(locale):t('notReported'))}</small></div>
        <div class="m3a-archive-readings"><span>${finite(chat.totals?.totalTokens)?num(chat.totals.totalTokens)+' Token':t('notReported')}</span>
        <span title="${t('cost')}">${esc(finite(chat.totals?.estimatedUsd)?money(chat.totals.estimatedUsd,'USD',locale):chat.totals?.unpricedRequests>(chat.totals?.requestsMissingUsage??0)?t('missingRate'):t('notReported'))}</span></div>
        ${chat.threadId ? `<div class="m3a-archive-actions"><button type="button" data-preview-thread="${esc(chat.threadId)}">${t('previewArchive')}</button><button type="button" data-pin-thread="${esc(chat.threadId)}">${t('pinArchive')}</button></div>` : ''}
        </li>`).join('')}</ol>` : empty()}${pager('archive',page,lastPage)}</section>`;
  }

  function paint() {
    root.classList.add('m3a-analytics');
    const notice = waiting ? t('indexing') : data.unavailable ? t(data.unavailable) : data.coverage==='partial' ? t('partial') : '';
    template.innerHTML = `${({analytics:distribution,speed,quota:accounts,insights}[route]??distribution)()}
      <p class="m3a-note" data-key="data-status"${notice?'':' hidden'}>${esc(notice)}</p><p class="m3a-status" data-key="action-status" role="status">${esc(feedback)}</p>`;
    patchChildren(root,template.content);
    onPaint?.();
  }
  const emit = () => onState({...state,models:competitors});
  const notify = text => {feedback=text; const node=root.querySelector('.m3a-status'); if(node)node.textContent=text;};
  function keepSubscription(form) {
    const fields=Object.fromEntries(new FormData(form));
    fields.method=form.querySelector('[data-sub="method"]').value;
    fields.cycle=form.querySelector('[data-sub="cycle"]').value;
    subDraft=fields;
    subscriptionDrafts.set(root.ownerDocument,fields);
  }
  function clearSubscriptionDraft() { subDraft=null; subscriptionDrafts.delete(root.ownerDocument); }
  async function saveSettings(patch) {
    try { const saved = await onSettings(patch); Object.assign(settings,saved??patch); notify(t('done')); paint(); }
    catch { notify(t('failed')); }
  }

  function query() {
    const dates = bounds => bounds.map(day=>finite(day)?dayText(day):null);
    const [current,previous] = comparison();
    const common = {route,source:state.source};
    if (route==='analytics') return {...common,currentRange:dates(current),previousRange:dates(previous),
      range:dates(timeRange(state.period,state)),heatRange:dates(heatRange()),unit:state.unit,cache:state.cache,hideUnknown:state.hideUnknown};
    if (route==='speed') return {...common,metric:state.metric,aggregation:state.aggregation,basis:state.basis,sort:state.sort,
      range:dates(timeRange(state.period,state)),search:state.search,models:competitors,page:state.speedPage};
    if (route==='insights') return {...common,currentRange:dates(current),previousRange:dates(previous),sort:state.archive,search:state.search,
      date:finite(state.selectedDay)?dayText(state.selectedDay):null,page:state.archivePage};
    return common;
  }

  async function refresh(force = false) {
    if (disposed || !onRequest || !surfaceVisible(root.ownerDocument)) return;
    const args = query();
    const key = JSON.stringify(args);
    if (!force && key===requestKey && requestInFlight) return;
    if (force || key!==requestKey) revision=undefined;
    const epoch = ++requestEpoch;
    requestKey = key;
    requestInFlight = true;
    try {
      const response = await onRequest({...args,knownRevision:revision});
      if (disposed || epoch!==requestEpoch || !response || !surfaceVisible(root.ownerDocument)) return;
      if (response.loading || response.unchanged) {
        if (route==='quota') paint();
      } else {
        revision = response.revision;
        waiting = false;
        data = response;
        paint();
      }
      if (!response.loading && !response.unavailable && Number.isSafeInteger(response.revision)) onDataReady?.();
    } catch {
      if (epoch===requestEpoch && waiting && surfaceVisible(root.ownerDocument)) {
        waiting=false;
        data={unavailable:'unavailable'};
        paint();
      }
    } finally {
      if (epoch===requestEpoch) requestInFlight = false;
    }
  }

  let requestInFlight = false;
  function change() {
    emit();
    paint();
    if (onRequest) void refresh();
  }

  root.oninput = event => {
    const form=event.target.closest('form[data-form="subscription"]');
    if(form)keepSubscription(form);
    if (event.target.dataset.state!=='search') return;
    state.search=event.target.value;
    state.archivePage=1;
    state.speedPage=1;
    emit();
    if (onRequest) {
      clearTimeout(searchTimeout);
      searchTimeout=setTimeout(()=>void refresh(),110);
    } else paint();
  };
  root.onchange = event => {
    const target=event.target;
    if (target.dataset.select==='models'&&target.value) {
      const selected = competitors ?? speedModel().selected;
      if(selected.length>=6 || selected.includes(target.value)) return;
      competitors=[...selected,target.value];
      target.value='';
      change();
      return;
    }
    if(target.dataset.colorIndex!==undefined){ if(hex(target.value))palette[Number(target.dataset.colorIndex)]=target.value; return; }
    if(target.dataset.sub){ keepSubscription(target.form); return; }
    const key=target.dataset.state;
    if(!key||key==='search')return;
    state[key]=target.type==='checkbox'?target.checked:key==='selectedDay'?(target.value?weekDay(target.value):null):target.value;
    if(key==='period')state.offset=0;
    if(key==='heatPeriod'){state.heatOffset=0;state.selectedDay=null;}
    if(route==='insights'&&['source','archive','selectedDay','search'].includes(key))state.archivePage=1;
    if(route==='speed')state.speedPage=1;
    if(key==='metric'&&state.metric!=='speed'&&state.aggregation==='efficiency')state.aggregation='median';
    if(key==='period'&&state.period==='custom'){const [last]=comparison();state.begin??=dayText(last[0]);state.end??=dayText(last[1]);}
    change();
  };
  root.onsubmit = event => {
    event.preventDefault();
    const fields=new FormData(event.target);
    const form=event.target.dataset.form;
    if(form==='palette'){void saveSettings({palette:[...palette]});return;}
    if(form==='speed') { const begin=fields.get('begin'),end=fields.get('end');if(!begin||!end||begin>end){notify(t('invalid'));return;} state.begin=begin;state.end=end;state.speedPage=1;change(); }
    if(form==='alias' && aliasTarget) {
      const aliases={...settings.accountAliases};
      const value=String(fields.get('nickname')??'').trim();
      if (value) aliases[aliasTarget]=value;
      else delete aliases[aliasTarget];
      aliasTarget=null;
      void saveSettings({accountAliases:aliases});
    }
    if(form==='subscription'){
      const val=Object.fromEntries(fields);
      val.method=event.target.querySelector('[data-sub="method"]').value;
      val.cycle=event.target.querySelector('[data-sub="cycle"]').value;
      if(!val.amount || !/^[A-Za-z]{3}$/.test(val.currency)){notify(t('invalid'));return;}
      clearSubscriptionDraft();
      void saveSettings({subscription:{...val,amount:Number(val.amount),currency:val.currency.toUpperCase()}});
    }
  };
  root.onclick = async event => {
    const target=event.target.closest('button');if(!target||!root.contains(target))return;
    if(target.dataset.previewThread){await onPreviewThread(target.dataset.previewThread,target);return;}
    if(target.dataset.pinThread){await onPinThread(target.dataset.pinThread,target);return;}
    if(target.dataset.alias){aliasTarget=target.dataset.alias;paint();root.querySelector('[name="nickname"]')?.focus();return;}
    if(target.dataset.removeModel){competitors=(competitors??speedModel().selected).filter(model=>model!==target.dataset.removeModel);change();return;}
    if(target.dataset.day){state.selectedDay=Number(target.dataset.day);emit();paint();return;}
    const action=target.dataset.action;
    if(action==='export'){
      const snapshot={...state};
      try {
        const spec = onRequest ? (await onRequest({...query(),export:true})).speedReport : speedModel();
        if (!spec) throw new Error('speed-export-unavailable');
        const record=await onExport(speedCsv(spec.exportRank??spec.rank,snapshot,spec.basis));
        notify(`${t('exported')}${record?.path?' · '+record.path:''}`);
      } catch {notify(t('failed'));}
      return;
    }
    if(action==='speed-default'){void saveSettings({speedDefault:Object.fromEntries(['period','metric','aggregation','source','begin','end'].filter(key=>state[key]!==undefined).map(key=>[key,state[key]]))});return;}
    if(action==='speed-reset'){state={...state,period:'7d',source:'all',metric:'speed',aggregation:'median',search:'',basis:'',sort:'metric',speedPage:1};competitors=null;}
    else if(action==='speed-clear')competitors=[];
    else if(action==='prev'||action==='next')state.offset+=action==='prev'?-1:1;
    else if(action==='heat-prev'||action==='heat-next'){state.heatOffset+=action==='heat-prev'?-1:1;state.selectedDay=null;}
    else if(action==='archive-clear'){
      state={...state,source:'all',archive:'recent',search:'',selectedDay:null,archivePage:1};
      root.querySelector('[name="archive-search"]').value='';
      root.querySelector('[name="archive-date"]').value='';
    }
    else if(action==='archive-prev'||action==='archive-next')state.archivePage=(data.archive?.page??state.archivePage)+(action==='archive-prev'?-1:1);
    else if(action==='speed-prev'||action==='speed-next')state.speedPage=(data.speedReport?.page??state.speedPage)+(action==='speed-prev'?-1:1);
    else if(action==='palette-reset'){palette=[...FALLBACK_PALETTE];void saveSettings({palette});return;}
    else if(/^color-[0-4]$/.test(action??'')){const i=Number(action.at(-1));palette[i]=FALLBACK_PALETTE[i];}
    else if(action==='subscription-clear'){clearSubscriptionDraft();void saveSettings({subscription:null});return;}
    else if(action==='subscription-cancel'){clearSubscriptionDraft();paint();const form=root.querySelector('.m3a-sub');if(form){form.reset();form.closest('details').open=false;}return;}
    else if(action==='alias-cancel'){aliasTarget=null;paint();return;}
    else if(action==='refresh'){await onRefresh();void refresh(true);return;}
    else return;
    change();
  };
  paint();
  const stopPolling = onRequest ? pollVisibleSurface(refresh,1800,{
    document:root.ownerDocument,
    onHide() { clearTimeout(searchTimeout); requestEpoch++; requestInFlight=false; },
  }) : null;
  return {
    update(next={}) {
      if (disposed) return;
      const newData = next.data && !onRequest && next.data !== data;
      const newSettings = next.settings && Object.keys(next.settings).some(
        key=>JSON.stringify(next.settings[key])!==JSON.stringify(settings[key]));
      if (newData) data=next.data;
      if (newSettings) Object.assign(settings,next.settings);
      if (newData || newSettings) paint();
    },
    refresh:()=>refresh(true),
    dispose() {
      disposed=true;
      stopPolling?.();
      clearTimeout(searchTimeout);
      root.oninput=root.onchange=root.onsubmit=root.onclick=null;
    },
  };
}
