import { connectionStatus, createQuickMatch, matchLabel } from './connection.mjs';
import { quotaHistory, quotaWindows } from './quotas.mjs';
import { compactTokens } from './readings.mjs';
import { surfaceVisible } from './live-dom.mjs';

const labels = {
  "zh-CN": {
    waitingData:"等待读数", chatDetails:"查看会话",
    orbQueued: "请求排队中", orbWaiting: "等待首字", orbRunning: "回合进行中", orbStreaming: "流式生成中", orbElapsed: "已用时",
    context: "当前会话", quota: "模型额度", tokens: "Token 用量", speed: "速度对比", requests: "实时请求",
    cli: "命令行", settings: "设置", more: "更多", shortcuts: "快捷入口", orb: "悬浮圆球", orbit: "六项快捷入口",
    expand: "展开快捷入口", collapse: "收起快捷入口", dragHint: "拖动移动，右键管理", close: "关闭",
    restoreOrb: "显示悬浮圆球", hideOrb: "隐藏悬浮圆球", exit: "退出 Viewer", history: "详情与历史", cache: "缓存命中",
    unknown: "暂无数据", remaining: "剩余", occupied: "占用", past: "待更新", weekly: "周", short: "短周期", requestUnit: "次", firstToken: "首字", following: "自动跟随中", pinned: "已固定",
    quotaName:"额度", quotaLeft:"额度余", weekLeft:"周余", shortLeft:"短余", contextUsed:"上下文", unpin:"固定·解除", unpinHint:"解除固定，恢复自动跟随", sampled:"上次采样", notRecorded:"未记录", sessionTotal:"本会话累计", openFailed:"未打开", actionFailed:"未打开，请切回 Codex 重试", drag:"拖动圆球", orbShortQueued:"排队", orbShortWaiting:"等首字", orbShortRunning:"运行中", orbShortStreaming:"生成中",
  },
  "zh-TW": {
    waitingData:"等候讀數", chatDetails:"查看對話",
    orbQueued: "請求排隊中", orbWaiting: "等待首字", orbRunning: "回合進行中", orbStreaming: "串流生成中", orbElapsed: "已用時",
    context: "目前對話", quota: "模型額度", tokens: "Token 用量", speed: "速度比較", requests: "即時請求",
    cli: "命令列", settings: "設定", more: "更多", shortcuts: "快速入口", orb: "懸浮圓球", orbit: "六項快速入口",
    expand: "展開快速入口", collapse: "收合快速入口", dragHint: "拖曳移動，按右鍵管理", close: "關閉",
    restoreOrb: "顯示懸浮圓球", hideOrb: "隱藏懸浮圓球", exit: "結束 Viewer", history: "詳細資料與歷史", cache: "快取命中",
    unknown: "暫無資料", remaining: "剩餘", occupied: "佔用", past: "待更新", weekly: "週", short: "短週期", requestUnit: "次", firstToken: "首字", following: "自動跟隨中", pinned: "已固定",
    quotaName:"額度", quotaLeft:"額度餘", weekLeft:"週餘", shortLeft:"短餘", contextUsed:"上下文", unpin:"固定·解除", unpinHint:"解除固定，恢復自動跟隨", sampled:"上次採樣", notRecorded:"未記錄", sessionTotal:"本對話累計", openFailed:"未開啟", actionFailed:"未開啟，請切回 Codex 再試", drag:"拖曳圓球", orbShortQueued:"排隊", orbShortWaiting:"等首字", orbShortRunning:"執行中", orbShortStreaming:"生成中",
  },
  en: {
    waitingData:"Awaiting data", chatDetails:"Chat details",
    orbQueued: "Request queued", orbWaiting: "Waiting for first token", orbRunning: "Turn in progress", orbStreaming: "Streaming", orbElapsed: "Elapsed",
    context: "Current chat", quota: "Model quota", tokens: "Token usage", speed: "Speed comparison", requests: "Live requests",
    cli: "Command line", settings: "Settings", more: "More", shortcuts: "Quick actions", orb: "Floating ring", orbit: "Six quick actions",
    expand: "Show shortcuts", collapse: "Close shortcuts", dragHint: "Drag to move, right-click to manage", close: "Close",
    restoreOrb: "Show floating ring", hideOrb: "Hide floating ring", exit: "Exit Viewer", history: "Details and history", cache: "Cache hits",
    unknown: "No data yet", remaining: "remaining", occupied: "used", past: "Pending", weekly: "Weekly", short: "Short", requestUnit: "requests", firstToken: "first token", following: "Following automatically", pinned: "Pinned",
    quotaName:"Quota", quotaLeft:"Quota left", weekLeft:"Week left", shortLeft:"Short left", contextUsed:"Ctx used", unpin:"Unpin", unpinHint:"Unpin and follow active chat", sampled:"Last sampled", notRecorded:"Not recorded", sessionTotal:"Session total", openFailed:"Try again", actionFailed:"Could not open. Return to Codex and try again.", drag:"Move floating ring", orbShortQueued:"Queue", orbShortWaiting:"Wait", orbShortRunning:"Run", orbShortStreaming:"Live",
  },
};

const shapes = {
  context: '<path d="M7 5.5h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-5.2L8 19v-2.5H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z"/><path d="M8.5 9.2h7M8.5 12.3h4.6"/>',
  quota: '<path d="M5 16.5a8 8 0 1 1 14 0M12 12l3.7-3.6M12 4v2M5.5 8l1.5 1M18.5 8 17 9"/><circle cx="12" cy="12" r="1"/>',
  tokens: '<path d="m12 4 7 4-7 4-7-4 7-4Zm-7 8 7 4 7-4M5 16l7 4 7-4"/>',
  speed: '<path d="m13 3-7 10h5l-1 8 8-11h-5l1-7Z"/>',
  requests: '<path d="M4 12h4l2.5-5 3 10L16 12h4"/>',
  cli: '<rect x="4" y="5" width="16" height="14" rx="3"/><path d="m8 9 3 3-3 3m5 0h4"/>',
  settings: '<path d="M5 7h14M5 12h14M5 17h14M9 5v4M15 10v4M11 15v4"/>',
  more: '<circle cx="5" cy="12" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="19" cy="12" r=".9"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  theme: '<path d="M19.3 13.3A7.8 7.8 0 0 1 10.7 4 8 8 0 1 0 19.3 13.3Z"/>',
  refresh: '<path d="M19.3 10a7.5 7.5 0 1 0-2 7.5M19.5 5.5V10H15"/>',
  pin: '<path d="m14 4 6 6-4 1-3 5-5-5 5-3 1-4ZM9.5 14.5 5 19"/>',
  workspace: '<path d="M12 5h7v7m0-7-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4"/>',
  unpinSummary: '<path d="m14 4 6 6-4 1-1.7 2.8M9.5 14.5 5 19M4 4l16 16"/>',
  unpin: '<path d="m14 4 6 6-4 1-1.7 2.8M9.5 14.5 5 19M4 4l16 16"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  orb: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5a4.5 4.5 0 0 1 4.5 4.5"/>',
  check: '<path d="m6 12 4 4 8-8"/>',
  history: '<path d="M4.5 10a8 8 0 1 1 2.1 7.6M4.5 5.5V10H9m3-2v4l2.8 1.8"/>',
  cache: '<ellipse cx="12" cy="7" rx="7" ry="3"/><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>',
  exit: '<path d="M13 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6m3-3 4-4-4-4m-6 4h10"/>',
  minimize: '<path d="M5 15h14"/>',
  maximize: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  external: '<path d="M14 5h5v5m0-5-7 7m7 2v3a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3"/>',
  alert: '<path d="M12 4 3.5 19h17L12 4Zm0 6v4m0 2.5h.01"/>',
  information: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5m0-8h.01"/>',
  grip: '<circle cx="5" cy="12" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="19" cy="12" r=".9"/>',
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${Object.hasOwn(shapes, name) ? shapes[name] : shapes.context}</svg>`;
}

const fullRoutes = Object.freeze(["quota", "context", "speed", "tokens", "more"]);
const compactRoutes = Object.freeze(["quota", "context", "more"]);
const numericRoutes = new Set(["quota", "context", "speed", "tokens"]);
const menuRoutes = Object.freeze(["quota", "context", "history", "speed", "tokens", "requests", "cache", "cli", "settings"]);
export const orbitalRoutes = Object.freeze(["context", "quota", "tokens", "speed", "requests", "cli"]);

export function barRoutes(mode) {
  return { complete: fullRoutes, compact: compactRoutes, entry: ["more"], hidden: [] }[mode] || [];
}

function word(locale, key) {
  return (labels[locale] || labels["zh-CN"])[key] || key;
}

export function t(key, locale = "zh-CN") { return word(locale, key); }

function isNumber(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0; }

function level(percent) { return percent >= 90 ? "critical" : percent >= 75 ? "caution" : "good"; }

const formatters = new Map(Object.keys(labels).map(locale => [locale, {
  whole: new Intl.NumberFormat(locale),
  abbreviated: new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }),
  decimal: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
}]));

function sampleText(stamp, locale) {
  return isNumber(stamp) && stamp <= 8.64e15 ? new Intl.DateTimeFormat(locale, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }).format(stamp) : word(locale,'notRecorded');
}

export function readingModel(snapshot, prefs = {}) {
  const locale = Object.hasOwn(labels, prefs.locale) ? prefs.locale : "zh-CN";
  const identity = snapshot?.identity;
  const connection = connectionStatus(snapshot, locale);
  const connected = ['bound','pinned'].includes(connection.key);
  const usage = connected ? identity.usage : null;
  const activity = connected ? identity.activity : null;
  const quota = connected ? identity.quota : null;
  const model = {};
  for (const route of ["context", "quota", "tokens", "speed", "requests"]) {
    model[route] = { value: "—", fraction: null, level: "unknown", detail: word(locale, "unknown") };
  }
  model.context.label = word(locale,'contextUsed');
  if (!connected) model.context.detail = connection.label;
  model.quota.label = word(locale,'quotaLeft');
  const { whole, abbreviated, decimal } = formatters.get(locale);
  if (isNumber(usage?.contextTokens) && isNumber(usage?.contextWindow) && usage.contextWindow > 0) {
    const ratio = 100 * usage.contextTokens / usage.contextWindow;
    model.context = { label: model.context.label, value: `${Math.round(ratio)}%`, fraction: Math.min(1, ratio / 100), level: level(ratio),
      detail: `${whole.format(usage.contextTokens)} / ${whole.format(usage.contextWindow)} · ${Math.round(ratio)}% ${word(locale, "occupied")}` };
  }

  const window = quotaWindows(quota, prefs.quotaPeriod === 'both' ? 'auto' : prefs.quotaPeriod ?? 'auto')[0];
  if (window?.state !== 'missing' && isNumber(window?.remaining)) {
    const label = word(locale, window.cycle === 'week' ? 'weekLeft' : window.cycle === 'short' ? 'shortLeft' : 'quotaLeft');
    const value = `${Math.round(window.remaining)}%`;
    const sampled = `${word(locale, 'sampled')} ${sampleText(window.sampledAt,locale)}`;
    model.quota = window.state === 'current'
      ? { label:model.quota.label, compactLabel:label, value, fraction: window.remaining / 100, level: level(100-window.remaining), detail: `${label} ${value} · ${sampled}` }
      : { label:model.quota.label, compactLabel:word(locale,'quotaName'), value:word(locale,'past'), fraction:null, level:'historical', detail:`${label} · ${word(locale,'past')} · ${quotaHistory(window, locale)}` };
  }
  if (isNumber(usage?.totalTokens)) {
    model.tokens = { value: compactTokens(usage.totalTokens), level: "good", detail: `${word(locale,"sessionTotal")} ${whole.format(usage.totalTokens)} Token` };
  }
  if (isNumber(activity?.speed?.tokensPerSecond)) {
    const speed = decimal.format(activity.speed.tokensPerSecond);
    const ttft = isNumber(activity.speed.timeToFirstTokenMs) ?
      ` · ${word(locale, "firstToken")} ${whole.format(activity.speed.timeToFirstTokenMs)} ms` : "";
    model.speed = { value: activity.speed.tokensPerSecond >= 1000 ? compactTokens(activity.speed.tokensPerSecond) : speed,
      level: "good", detail: `${speed} tok/s${ttft}` };
  }
  if (isNumber(activity?.requestCount)) {
    model.requests = { value: abbreviated.format(activity.requestCount), level: "good",
      detail: `${whole.format(activity.requestCount)} ${word(locale, "requestUnit")}` };
  }
  return model;
}

export function orbRunModel(snapshot, locale = "zh-CN", now = Date.now()) {
  const identity = snapshot?.identity;
  if (identity?.status !== "bound" && identity?.status !== "pinned") return null;
  const live = identity.activity?.inflight;
  if (!Array.isArray(live)) return null;
  const turn = live.findLast(item => {
    const when = Date.parse(item?.startedAt ?? item?.queuedAt ?? "");
    return Number.isFinite(when) && now - when >= 0 && now - when <= 20 * 60_000;
  });
  if (!turn) return null;
  const elapsed = Math.floor((now - Date.parse(turn.startedAt ?? turn.queuedAt)) / 1000);
  const time = elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed / 60)}m`;
  const phase = turn.phase;
  const rate = phase === "streaming" && isNumber(turn.tokensPerSecond)
    ? Math.round(turn.tokensPerSecond) : null;
  const title = word(locale, phase === "queued" ? "orbQueued" : phase === "waiting-first-token" ? "orbWaiting" : phase === "streaming" ? "orbStreaming" : "orbRunning");
  const short = word(locale, phase === 'queued' ? 'orbShortQueued' : phase === 'waiting-first-token' ? 'orbShortWaiting' : phase === 'streaming' ? 'orbShortStreaming' : 'orbShortRunning');
  return { short, detail: `${title} · ${rate === null ? `${word(locale, "orbElapsed")} ${time}` : `${rate} tok/s`}` };
}

function ring(sizeClass) {
  return `<svg class="${sizeClass}" viewBox="0 0 24 24" focusable="false" aria-hidden="true"><circle class="ccv-ring-track" cx="12" cy="12" r="9.25"/><circle class="ccv-ring-fill" cx="12" cy="12" r="9.25" pathLength="100" stroke-dasharray="0 100" transform="rotate(-90 12 12)"/></svg>`;
}

function paintRing(element, reading) {
  element.dataset.level = reading?.level || "unknown";
  const fill = element.querySelector(".ccv-ring-fill");
  if (fill) {
    fill.setAttribute("stroke-dasharray", `${Math.round((reading?.fraction ?? 0) * 100)} 100`);
  }
}

function actionButton(document, classes, content) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = classes;
  button.innerHTML = content;
  return button;
}

function text(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function localPrefs(api) {
  const prefs = api.prefs?.() || {};
  return { ...prefs, locale: api.locale?.() || prefs.locale };
}

function run(callback) { return Promise.resolve().then(callback).catch(() => {}); }

function describe(button, label, reading) {
  const title = reading ? `${label} · ${reading.detail}` : label;
  button.setAttribute("aria-label", title);
  button.title = title;
}

export function createBar(root, api) {
  const document = root.ownerDocument;
  root.classList.add("ccv-topbar");
  root.setAttribute("role", "toolbar");
  let currentMode;
  let controls = [];
  let latest;
  const matching = createQuickMatch(api.invoke, () => {
    if (surfaceVisible(document)) update(latest);
  });
  const status = document.createElement('span');
  status.className = 'ccv-rail-status';
  status.setAttribute('role','status');
  const manual = actionButton(document,'ccv-rail-button ccv-rail-manual','');
  manual.dataset.action = 'choose-chat';
  let choosing = false;
  let failedHost;
  manual.addEventListener('click',async () => {
    if (choosing) return;
    choosing = true;
    failedHost = undefined;
    const host = latest?.hostGeneration ?? latest?.generation;
    try {
      await api.navigate('choose-chat');
      if ((latest?.hostGeneration ?? latest?.generation) === host) matching.reset();
    }
    catch { failedHost = host; }
    finally { choosing = false; update(latest); }
  });
  const unpin = actionButton(document,'ccv-rail-button ccv-rail-unpin',icon("unpin"));
  unpin.hidden = true;
  unpin.addEventListener('click',async () => {
    try { await api.invoke('gate_unpin'); }
    catch { unpin.title = word(localPrefs(api).locale,'actionFailed'); }
  });

  function update(snapshot) {
    latest = snapshot;
    const prefs = localPrefs(api);
    const mode = snapshot?.barMode || prefs.barMode || "complete";
    if (currentMode !== mode) {
      currentMode = mode;
      root.dataset.variant = mode;
      root.hidden = mode === "hidden";
      controls = barRoutes(mode).map(route => {
        const metric = numericRoutes.has(route);
        const symbol = route === "quota" || route === "context" ? ring("ccv-small-ring") : icon(route);
        const visual = route === "context" ? `<span class="ccv-context-symbol">${symbol}${icon("pin")}</span>` : symbol;
        const button = actionButton(document, `ccv-rail-button${metric ? " ccv-rail-metric" : ""}`,
          visual + (metric ? '<span class="ccv-rail-label"></span><span class="ccv-rail-reading"></span>' : ""));
        button.dataset.route = route;
        button.addEventListener("click", () => {
          if (route === 'context') {
            const state = connectionStatus(latest);
            const phase = matching.phase(latest,state.key);
            if (phase === 'busy') return;
            if (phase === 'start') { failedHost = undefined; void matching.start(latest,state.key); return; }
            if (phase === 'choose') return;
            if (state.action === 'resume') { run(() => api.action('resume-collection')); return; }
          }
          run(() => api.navigate(route));
        });
        if (metric) button.addEventListener("contextmenu", event => event.preventDefault());
        return { route, button, label:button.querySelector('.ccv-rail-label'), value: button.querySelector(".ccv-rail-reading") };
      });
      const nodes = controls.map(item=>item.button);
      const context = controls.findIndex(item=>item.route === 'context');
      if (context >= 0) { nodes.unshift(status); nodes.splice(context + 2,0,manual,unpin); }
      root.replaceChildren(...nodes);
    }
    root.setAttribute("aria-label", word(prefs.locale, "shortcuts"));
    const readings = readingModel(snapshot, prefs);
    const connection = connectionStatus(snapshot,prefs.locale);
    const phase = matching.phase(snapshot,connection.key);
    const ready = ['bound','pinned'].includes(connection.key);
    const quiet = (mode === 'complete' || mode === 'compact') && (!ready || controls.every(({route}) => !numericRoutes.has(route) || readings[route].level === 'unknown'));
    root.dataset.layout = quiet ? 'status' : 'readings';
    status.hidden = !quiet;
    const host = snapshot?.hostGeneration ?? snapshot?.generation;
    if (ready || failedHost !== host) failedHost = undefined;
    const message = phase === 'choose' ? matching.result(prefs.locale) : ready ? word(prefs.locale,'waitingData') : connection.short;
    text(status,failedHost !== undefined ? word(prefs.locale,'openFailed') : message);
    status.title = phase === 'choose' ? matching.result(prefs.locale,true) : connection.label;
    const wasMatching = controls.find(({route})=>route === 'context')?.button === document.activeElement;
    manual.hidden = !quiet || !(phase || connection.action === 'choose');
    text(manual,matchLabel('choose',prefs.locale));
    if (phase === 'choose') manual.dataset.matchAction = 'choose';
    else delete manual.dataset.matchAction;
    root.dataset.connection = connection.key;
    unpin.hidden = connection.key !== 'pinned' || !controls.some(item => item.route === 'context');
    describe(unpin,`${word(prefs.locale,'pinned')} · ${word(prefs.locale,'unpinHint')}`);
    for (const { route, button, value, label } of controls) {
      const reading = readings[route];
      if (quiet) {
        button.hidden = route === 'context' ? phase === 'choose' || (!phase && !ready && (!connection.action || connection.action === 'choose')) : route !== 'more';
      } else {
        button.hidden = numericRoutes.has(route) && reading.level === 'unknown';
      }
      const binding = route === "context" ? snapshot?.identity?.status : null;
      const bindingMode = binding === "pinned" ? "pinned" : binding === "bound" ? "following" : null;
      if (route === "context") button.dataset.binding = binding ?? "unknown";
      const title = word(prefs.locale, route);
      describe(button, bindingMode ? `${title} · ${word(prefs.locale, bindingMode)}` : title, value ? reading : route === 'more' ? {detail:connection.label} : null);
      if (route === 'context') {
        if (phase && phase !== 'choose') {
          button.dataset.matchAction = phase;
          describe(button,matchLabel(phase,prefs.locale),{detail:connection.label});
        } else delete button.dataset.matchAction;
        if (phase === 'busy') {
          button.setAttribute('aria-busy','true');
          button.setAttribute('aria-disabled','true');
        } else {
          button.removeAttribute('aria-busy');
          button.removeAttribute('aria-disabled');
        }
      }
      if (value) {
        const awaiting = route === 'context' && !['bound','pinned'].includes(connection.key);
        label.hidden = awaiting || !reading.label;
        const narrowLabel = mode === 'compact' || connection.key === 'pinned' || reading.level === 'historical';
        const metricLabel = (narrowLabel ? reading.compactLabel : null) ?? reading.label ?? '';
        text(label,bindingMode === 'pinned' ? word(prefs.locale,'occupied') : metricLabel);
        const statusAction = matchLabel(phase,prefs.locale) || (connection.action === 'resume' ? connection.actionLabel : word(prefs.locale,'chatDetails'));
        text(value,quiet ? statusAction : reading.value);
        if (quiet) label.hidden = true;
        if (quiet && route === 'context' && !phase) describe(button,statusAction,{detail:connection.label});
        paintRing(button, reading);
      }
    }
    if (phase === 'choose' && wasMatching) manual.focus({preventScroll:true});
  }

  update();
  return { update, closeTransient: () => false };
}

export function createOrb(root, api) {
  const document = root.ownerDocument;
  root.classList.add("ccv-orbit");
  root.setAttribute("role", "group");
  const center = actionButton(document, "ccv-orbit-center", `${ring("ccv-center-ring")}<span class="ccv-center-reading"></span><span class="ccv-center-state" aria-hidden="true"></span><span class="ccv-center-close">${icon("close")}</span>`);
  center.setAttribute("aria-controls", "ccv-orbit-petals");
  const centralValue = center.querySelector(".ccv-center-reading");
  const centralState = center.querySelector('.ccv-center-state');
  const grip = document.createElement('span');
  grip.className = 'ccv-orbit-grip';
  grip.innerHTML = icon('grip');
  grip.setAttribute('aria-hidden','true');
  const petals = document.createElement("div");
  petals.className = "ccv-orbit-petals";
  petals.id = "ccv-orbit-petals";
  petals.setAttribute("role", "group");
  const tag = document.createElement("div");
  tag.className = "ccv-orbit-tag";
  tag.setAttribute("aria-hidden", "true");
  tag.hidden = true;
  let expanded = false;
  let inFlight = false;
  let lastSnapshot;
  let activePetal = null;
  let labelKey = "";
  let pointer = null;
  let failed = false;

  async function openRoute(route) {
    try {
      await api.navigate(route);
      failed = false;
      expanded = false;
      updateLabel(null);
    } catch { failed = true; }
    paint();
  }

  const entries = orbitalRoutes.map(route => {
    const button = actionButton(document, "ccv-orbit-petal", icon(route));
    button.dataset.route = route;
    button.addEventListener("pointerenter", () => updateLabel(route));
    button.addEventListener("pointerleave", () => updateLabel(petals.querySelector(":focus")?.dataset.route));
    button.addEventListener("focus", () => updateLabel(route));
    button.addEventListener("blur", () => updateLabel(petals.querySelector("button:hover")?.dataset.route));
    button.addEventListener("click", () => void openRoute(route));
    if (route === "cli") button.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
      void openRoute('settings');
    });
    return button;
  });
  petals.append(...entries);
  root.replaceChildren(center, grip, petals, tag);

  function updateLabel(route) {
    activePetal = expanded ? route : null;
    tag.hidden = !expanded || (!route && !failed);
    const value = tag.hidden ? "" : word(api.locale?.(), failed ? 'openFailed' : route);
    const key = tag.hidden ? "" : `${route || ""}/${value}`;
    if (labelKey === key) return;
    labelKey = key;
    tag.dataset.route = route || "";
    text(tag, value);
    const box = tag.getBoundingClientRect();
    const bounds = tag.hidden ? null : [Math.floor(box.left),Math.floor(box.top),Math.ceil(box.right),Math.ceil(box.bottom)];
    if (api.invoke) run(() => api.invoke("gate_orb_label", {bounds}));
  }

  function paint() {
    const prefs = localPrefs(api);
    const model = readingModel(lastSnapshot, prefs);
    const dynamic = !expanded ? orbRunModel(lastSnapshot,prefs.locale) : null;
    const reading = model.context;
    const connection = connectionStatus(lastSnapshot,prefs.locale);
    root.setAttribute("aria-label", word(prefs.locale, "orb"));
    petals.setAttribute("aria-label", word(prefs.locale, "orbit"));
    center.setAttribute("aria-expanded", String(expanded));
    describe(center,word(prefs.locale,expanded ? 'collapse' : 'expand'),{detail:[reading.detail,dynamic?.detail,failed ? word(prefs.locale,'actionFailed') : null].filter(Boolean).join(' · ')});
    grip.title = word(prefs.locale,'drag');
    root.dataset.expanded = String(expanded);
    const opening = expanded && petals.hidden;
    petals.hidden = !expanded;
    if (opening) activePetal = petals.querySelector("button:hover")?.dataset.route ?? petals.querySelector("button:focus")?.dataset.route;
    updateLabel(activePetal);
    text(centralValue,reading.value);
    text(centralState,failed ? word(prefs.locale,'openFailed') : dynamic?.short ?? (connection.key === 'paused' ? connection.short : ''));
    root.dataset.activity = dynamic ? 'active' : '';
    paintRing(center, reading);
    entries.forEach((button, index) => {
      const key = orbitalRoutes[index];
      describe(button, word(prefs.locale, key), model[key]);
      button.removeAttribute("title");
    });
  }

  async function change(next) {
    if (next === expanded || inFlight) return;
    expanded = next;
    if (!next) updateLabel(null);
    inFlight = true;
    paint();
    try {
      await api.action("toggle-orb");
      failed = false;
      if (expanded) labelKey = null;
    }
    catch { expanded = !next; failed = true; }
    finally { inFlight = false; paint(); }
  }

  function closeTransient() {
    if (!expanded) return false;
    run(() => change(false));
    center.focus({ preventScroll: true });
    return true;
  }

  center.addEventListener("click", event => {
    run(async () => {
      if (lastSnapshot?.orbNarrow) {
        await openRoute('more');
        return;
      }
      const willOpen = !expanded;
      await change(willOpen);
      if (willOpen && event.detail === 0) entries[0].focus({ preventScroll: true });
    });
  });
  center.addEventListener("contextmenu", event => {
    event.preventDefault();
    void openRoute('orb-menu');
  });
  grip.addEventListener('contextmenu',event=>{ event.preventDefault(); void openRoute('orb-menu'); });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && closeTransient()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!expanded) return;
    const index = entries.indexOf(document.activeElement);
    const delta = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    const target = event.key === "Home" ? 0 : event.key === "End" ? entries.length - 1 : delta ? (index + delta + entries.length) % entries.length : null;
    if (target !== null) { event.preventDefault(); entries[target].focus({ preventScroll: true }); }
  });

  grip.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer) return;
    pointer = { id:event.pointerId, task:run(()=>api.action('drag-start',event)) };
    grip.setPointerCapture?.(event.pointerId);
  });
  function finishDrag(event) {
    const drag = pointer;
    if (!drag || drag.id !== event.pointerId) return;
    pointer = null;
    drag.task.then(() => run(() => api.action("drag-end", event)));
  }
  grip.addEventListener("pointerup", finishDrag);
  grip.addEventListener("pointercancel", finishDrag);
  grip.addEventListener("lostpointercapture", finishDrag);

  function update(snapshot) {
    lastSnapshot = snapshot;
    if (typeof snapshot?.expanded === "boolean" && !inFlight) {
      if (expanded && !snapshot.expanded) failed = false;
      expanded = snapshot.expanded;
    }
    root.hidden = localPrefs(api).orbVisible === false;
    paint();
  }

  window.addEventListener("resize", () => {
    if (expanded && activePetal) { labelKey = null; updateLabel(activePetal); }
  });

  update();
  return { update, closeTransient };
}

export function createQuickMenu(root, api, route = "more") {
  const document = root.ownerDocument;
  root.classList.add("ccv-quick-menu");
  let buttons = [];
  let previous = "";
  let heading;

  function focus() { buttons[0]?.focus({ preventScroll: true }); }

  function update(snapshot) {
    const prefs = localPrefs(api);
    const orbMenu = (snapshot?.route || route) === "orb-menu";
    const signature = `${prefs.locale}|${prefs.orbVisible !== false}|${orbMenu}`;
    if (previous === signature) return;
    previous = signature;
    const header = document.createElement("header");
    heading = document.createElement("h1");
    heading.tabIndex = -1;
    text(heading, word(prefs.locale, orbMenu ? "orb" : "shortcuts"));
    const close = actionButton(document, "ccv-quick-close", icon("close"));
    describe(close, word(prefs.locale, "close"));
    close.addEventListener("click", () => run(() => api.action("close-panel")));
    header.append(heading, close);
    const menu = document.createElement("div");
    menu.className = "ccv-quick-grid";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", heading.textContent);

    function make(key, glyph, callback) {
      const button = actionButton(document, "ccv-quick-row", `${icon(glyph)}<span></span>`);
      button.dataset.route = key;
      text(button.querySelector("span"), word(prefs.locale, key));
      button.addEventListener("click", () => run(callback));
      return button;
    }

    buttons = orbMenu ? [
      make("hideOrb", "minimize", async () => { await api.action("orb-hide"); await api.action("close-panel"); }),
      make("settings", "settings", () => api.navigate("settings")),
    ] : menuRoutes.map(key => make(key, key, () => api.navigate(key)));
    if (!orbMenu && prefs.orbVisible === false) buttons.push(make("restoreOrb", "orb", async () => {
      await api.action("orb-show"); await api.action("close-panel");
    }));
    if (!orbMenu) buttons.push(make("exit", "exit", () => api.action("exit")));
    menu.append(...buttons);
    root.replaceChildren(header, menu);
    root.dataset.variant = orbMenu ? "orb-menu" : "more";
  }

  root.addEventListener("keydown", event => {
    if (!root.isConnected || !root.classList.contains("ccv-quick-menu")) return;
    if (event.key === "Escape") { event.preventDefault(); run(() => api.action("close-panel")); return; }
    const index = buttons.indexOf(document.activeElement);
    const delta = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : delta ? (index + delta + buttons.length) % buttons.length : null;
    if (next !== null) { event.preventDefault(); buttons[next]?.focus({ preventScroll: true }); }
  });

  update();
  return { update, focus, closeTransient: () => false };
}
