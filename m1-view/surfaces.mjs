const labels = {
  "zh-CN": {
    orbQueued: "请求排队中", orbWaiting: "等待首字", orbRunning: "回合进行中", orbStreaming: "流式生成中", orbElapsed: "已用时",
    context: "当前会话", quota: "模型额度", tokens: "Token 用量", speed: "速度对比", requests: "实时请求",
    cli: "命令行", settings: "设置", more: "更多", shortcuts: "快捷入口", orb: "悬浮圆球", orbit: "六项快捷入口",
    expand: "展开快捷入口", collapse: "收起快捷入口", dragHint: "拖动移动，右键管理", close: "关闭",
    restoreOrb: "显示悬浮圆球", hideOrb: "隐藏悬浮圆球", exit: "退出 Viewer", history: "详情与历史", cache: "缓存命中",
    unknown: "未知", remaining: "剩余", occupied: "占用", past: "历史快照", weekly: "周", short: "短周期", requestUnit: "次", firstToken: "首字", following: "自动跟随中", pinned: "已人工固定",
  },
  "zh-TW": {
    orbQueued: "請求排隊中", orbWaiting: "等待首字", orbRunning: "回合進行中", orbStreaming: "串流生成中", orbElapsed: "已用時",
    context: "目前對話", quota: "模型額度", tokens: "Token 用量", speed: "速度比較", requests: "即時請求",
    cli: "命令列", settings: "設定", more: "更多", shortcuts: "快速入口", orb: "懸浮圓球", orbit: "六項快速入口",
    expand: "展開快速入口", collapse: "收合快速入口", dragHint: "拖曳移動，按右鍵管理", close: "關閉",
    restoreOrb: "顯示懸浮圓球", hideOrb: "隱藏懸浮圓球", exit: "結束 Viewer", history: "詳細資料與歷史", cache: "快取命中",
    unknown: "未知", remaining: "剩餘", occupied: "占用", past: "歷史快照", weekly: "週", short: "短週期", requestUnit: "次", firstToken: "首字", following: "自動跟隨中", pinned: "已手動固定",
  },
  en: {
    orbQueued: "Request queued", orbWaiting: "Waiting for first token", orbRunning: "Turn in progress", orbStreaming: "Streaming", orbElapsed: "Elapsed",
    context: "Current chat", quota: "Model quota", tokens: "Token usage", speed: "Speed comparison", requests: "Live requests",
    cli: "Command line", settings: "Settings", more: "More", shortcuts: "Quick actions", orb: "Floating ring", orbit: "Six quick actions",
    expand: "Show shortcuts", collapse: "Close shortcuts", dragHint: "Drag to move, right-click to manage", close: "Close",
    restoreOrb: "Show floating ring", hideOrb: "Hide floating ring", exit: "Exit Viewer", history: "Details and history", cache: "Cache hits",
    unknown: "Unknown", remaining: "remaining", occupied: "used", past: "Historical snapshot", weekly: "Weekly", short: "Short", requestUnit: "requests", firstToken: "first token", following: "Following automatically", pinned: "Pinned manually",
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
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${Object.hasOwn(shapes, name) ? shapes[name] : shapes.context}</svg>`;
}

const fullRoutes = Object.freeze(["quota", "context", "speed", "tokens", "requests", "cli", "settings", "more"]);
const compactRoutes = Object.freeze(["quota", "context", "speed", "tokens", "more"]);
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

function quotaCycle(window) {
  if (window.cycle === "week" || window.windowMinutes === 10080) return "week";
  if (window.cycle === "short" || (isNumber(window.windowMinutes) && window.windowMinutes > 0 && window.windowMinutes < 10080)) return "short";
  return null;
}

export function pickQuota(windows, period) {
  if (!Array.isArray(windows)) return null;
  const selected = windows.filter(item => item && isNumber(item.usedPercent) && item.usedPercent <= 100 &&
    ((period !== "short" && period !== "week") || quotaCycle(item) === period));
  return selected.sort((a, b) => b.usedPercent - a.usedPercent || resetOrder(a) - resetOrder(b))[0] ?? null;
}

function resetOrder(item) { return isNumber(item.resetsAt) ? item.resetsAt : Infinity; }

function level(percent) { return percent >= 90 ? "critical" : percent >= 75 ? "caution" : "good"; }

const formatters = new Map(Object.keys(labels).map(locale => [locale, {
  whole: new Intl.NumberFormat(locale),
  abbreviated: new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }),
  decimal: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
}]));
const railTokens = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

export function readingModel(snapshot, prefs = {}) {
  const locale = Object.hasOwn(labels, prefs.locale) ? prefs.locale : "zh-CN";
  const identity = snapshot?.identity;
  const connected = identity?.status === "bound" || identity?.status === "pinned";
  const usage = connected ? identity.usage : null;
  const activity = connected ? identity.activity : null;
  const quota = connected ? identity.quota : null;
  const model = {};
  for (const route of ["context", "quota", "tokens", "speed", "requests"]) {
    model[route] = { value: "—", fraction: null, level: "unknown", detail: word(locale, "unknown") };
  }
  const { whole, abbreviated, decimal } = formatters.get(locale);
  if (isNumber(usage?.contextTokens) && isNumber(usage?.contextWindow) && usage.contextWindow > 0) {
    const ratio = 100 * usage.contextTokens / usage.contextWindow;
    model.context = { value: `${Math.round(ratio)}%`, fraction: Math.min(1, ratio / 100), level: level(ratio),
      detail: `${whole.format(usage.contextTokens)} / ${whole.format(usage.contextWindow)} · ${Math.round(ratio)}% ${word(locale, "occupied")}` };
  }

  const quotaWindow = pickQuota(quota?.windows, prefs.quotaPeriod);
  if (quotaWindow) {
    const remaining = 100 - quotaWindow.usedPercent;
    const cycle = quotaCycle(quotaWindow);
    const expired = isNumber(quotaWindow.resetsAt) && quotaWindow.resetsAt <= Date.now() / 1000;
    const detail = `${cycle ? `${word(locale, cycle === "week" ? "weekly" : "short")} · ` : ""}${Math.round(remaining)}% ${word(locale, "remaining")}`;
    model.quota = { value: `${Math.round(remaining)}%`, fraction: remaining / 100,
      level: expired ? "historical" : level(quotaWindow.usedPercent), detail: expired ? `${detail} · ${word(locale, "past")}` : detail };
  }
  if (isNumber(usage?.totalTokens)) {
    model.tokens = { value: railTokens.format(usage.totalTokens), level: "good", detail: `${whole.format(usage.totalTokens)} Token` };
  }
  if (isNumber(activity?.speed?.tokensPerSecond)) {
    const speed = decimal.format(activity.speed.tokensPerSecond);
    const ttft = isNumber(activity.speed.timeToFirstTokenMs) ?
      ` · ${word(locale, "firstToken")} ${whole.format(activity.speed.timeToFirstTokenMs)} ms` : "";
    model.speed = { value: speed, level: "good", detail: `${speed} tok/s${ttft}` };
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
  return { value: rate === null ? time : String(rate), fraction: .28, level: "live", detail: `${title} · ${rate === null ? `${word(locale, "orbElapsed")} ${time}` : `${rate} tok/s`}` };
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

  function update(snapshot) {
    const prefs = localPrefs(api);
    const mode = snapshot?.barMode || prefs.barMode || "complete";
    if (currentMode !== mode) {
      currentMode = mode;
      root.dataset.variant = mode;
      root.hidden = mode === "hidden";
      controls = barRoutes(mode).map(route => {
        const metric = compactRoutes.includes(route) && route !== "more";
        const symbol = route === "quota" || route === "context" ? ring("ccv-small-ring") : icon(route);
        const visual = route === "context" ? `<span class="ccv-context-symbol">${symbol}${icon("pin")}</span>` : symbol;
        const button = actionButton(document, `ccv-rail-button${metric ? " ccv-rail-metric" : ""}`,
          visual + (metric ? '<span class="ccv-rail-reading"></span>' : ""));
        button.dataset.route = route;
        button.addEventListener("click", () => run(() => api.navigate(route)));
        if (metric) button.addEventListener("contextmenu", event => event.preventDefault());
        return { route, button, value: button.querySelector(".ccv-rail-reading") };
      });
      root.replaceChildren(...controls.map(item => item.button));
    }
    root.setAttribute("aria-label", word(prefs.locale, "shortcuts"));
    const readings = readingModel(snapshot, prefs);
    for (const { route, button, value } of controls) {
      const reading = readings[route];
      const binding = route === "context" ? snapshot?.identity?.status : null;
      const mode = binding === "pinned" ? "pinned" : binding === "bound" ? "following" : null;
      if (route === "context") button.dataset.binding = binding ?? "unknown";
      const title = word(prefs.locale, route);
      describe(button, mode ? `${title} · ${word(prefs.locale, mode)}` : title, value ? reading : null);
      if (value) {
        text(value, reading.value);
        paintRing(button, reading);
      }
    }
  }

  update();
  return { update, closeTransient: () => false };
}

export function createOrb(root, api) {
  const document = root.ownerDocument;
  root.classList.add("ccv-orbit");
  root.setAttribute("role", "group");
  const center = actionButton(document, "ccv-orbit-center", `${ring("ccv-center-ring")}<span class="ccv-center-reading"></span><span class="ccv-center-close">${icon("close")}</span>`);
  center.setAttribute("aria-controls", "ccv-orbit-petals");
  const centralValue = center.querySelector(".ccv-center-reading");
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
  let preview = "context";
  let previewUntil = 0;
  let pointer = null;
  let ignoreClick = false;

  const entries = orbitalRoutes.map(route => {
    const button = actionButton(document, "ccv-orbit-petal", icon(route));
    button.dataset.route = route;
    button.addEventListener("pointerenter", () => updateLabel(route));
    button.addEventListener("pointerleave", () => updateLabel(button === document.activeElement ? route : null));
    button.addEventListener("focus", () => updateLabel(route));
    button.addEventListener("blur", () => updateLabel(button.matches(":hover") ? route : null));
    button.addEventListener("click", () => run(async () => {
      preview = route;
      previewUntil = Date.now() + 3000;
      await change(false);
      await api.navigate(route);
    }));
    if (route === "cli") button.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
      run(async () => { await change(false); await api.navigate("settings"); });
    });
    return button;
  });
  petals.append(...entries);
  root.replaceChildren(center, petals, tag);

  function updateLabel(route) {
    activePetal = route;
    tag.hidden = !route || !expanded;
    if (route) text(tag, word(api.locale?.(), route));
  }

  function paint() {
    const prefs = localPrefs(api);
    const model = readingModel(lastSnapshot, prefs);
    const route = expanded && activePetal ? activePetal : Date.now() < previewUntil ? preview : "context";
    const dynamic = !expanded ? orbRunModel(lastSnapshot,prefs.locale) : null;
    const reading = dynamic || model[route] || model.context;
    root.setAttribute("aria-label", word(prefs.locale, "orb"));
    petals.setAttribute("aria-label", word(prefs.locale, "orbit"));
    center.setAttribute("aria-expanded", String(expanded));
    describe(center, word(prefs.locale, expanded ? "collapse" : "expand"), reading);
    if (!expanded) center.title += ` · ${word(prefs.locale, "dragHint")}`;
    root.dataset.expanded = String(expanded);
    petals.hidden = !expanded;
    updateLabel(activePetal);
    text(centralValue, route === "cli" && !dynamic ? "CLI" : reading.value);
    paintRing(center, reading);
    entries.forEach((button, index) => {
      const key = orbitalRoutes[index];
      describe(button, word(prefs.locale, key), model[key]);
    });
  }

  async function change(next) {
    if (next === expanded || inFlight) return;
    expanded = next;
    if (!next) updateLabel(null);
    inFlight = true;
    paint();
    try { await api.action("toggle-orb"); } finally { inFlight = false; }
  }

  function closeTransient() {
    if (!expanded) return false;
    run(() => change(false));
    center.focus({ preventScroll: true });
    return true;
  }

  center.addEventListener("click", event => {
    if (ignoreClick) { event.preventDefault(); return; }
    run(async () => {
      if (lastSnapshot?.orbNarrow) {
        await api.navigate("more");
        return;
      }
      const willOpen = !expanded;
      await change(willOpen);
      if (willOpen && event.detail === 0) entries[0].focus({ preventScroll: true });
    });
  });
  center.addEventListener("contextmenu", event => {
    event.preventDefault();
    run(async () => { await change(false); await api.navigate("orb-menu"); });
  });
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

  center.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer) return;
    pointer = { id: event.pointerId, x: event.screenX, y: event.screenY, moved: false,
      task: run(() => api.action("drag-start", event)) };
    center.setPointerCapture?.(event.pointerId);
  });
  center.addEventListener("pointermove", event => {
    const drag = pointer;
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.screenX - drag.x, event.screenY - drag.y) > 5) {
      drag.moved = true;
      expanded = false;
      updateLabel(null);
      paint();
    }
  });
  function finishDrag(event) {
    const drag = pointer;
    if (!drag || drag.id !== event.pointerId) return;
    pointer = null;
    if (drag.moved) {
      ignoreClick = true;
      setTimeout(() => { ignoreClick = false; }, 0);
    }
    drag.task.then(() => run(() => api.action("drag-end", event)));
  }
  center.addEventListener("pointerup", finishDrag);
  center.addEventListener("pointercancel", finishDrag);
  center.addEventListener("lostpointercapture", finishDrag);

  function update(snapshot) {
    lastSnapshot = snapshot;
    if (typeof snapshot?.expanded === "boolean" && !inFlight && !pointer?.moved) expanded = snapshot.expanded;
    root.hidden = localPrefs(api).orbVisible === false;
    paint();
  }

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
