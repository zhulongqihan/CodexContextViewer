"use strict";

const iconPaths = {
  brand: '<path d="M3 7V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4"/><path d="M5 12h4l2-4 3 8 2-4h3"/>',
  context: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 9h8m-8 4h8m-8 4h4"/>',
  quota: '<path d="M5 17a8 8 0 1 1 14 0M12 13l4-4"/><circle cx="12" cy="13" r="1"/>',
  usage: '<path d="M4 19h16M7 15v-4m5 4V5m5 10V8"/>',
  speed: '<path d="m13 3-8 11h6l-1 7 9-11h-6l1-7Z"/>',
  requests: '<path d="M4 7h12m-3-3 3 3-3 3M20 17H8m3-3-3 3 3 3"/>',
  cli: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="m7.5 9 3 3-3 3m5 0h4"/>',
  settings: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="2" fill="var(--icon-fill, currentColor)" stroke="none"/><circle cx="15" cy="12" r="2" fill="var(--icon-fill, currentColor)" stroke="none"/><circle cx="10" cy="17" r="2" fill="var(--icon-fill, currentColor)" stroke="none"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2m15 0h2M5.3 5.3l1.4 1.4m10.6 10.6 1.4 1.4m0-13.4-1.4 1.4M6.7 17.3l-1.4 1.4"/>',
  window: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M4 9h16m-6 1v8"/>',
  expand: '<path d="M13 4h7v7m0-7-8 8m-1-8H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  tray: '<path d="M4 15h5l1 2h4l1-2h5M4 15l2-8h12l2 8v3a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3Zm8-12v8m-3-3 3 3 3-3"/>',
  pin: '<path d="m15 3 6 6-3 1-3 3v3l-2 2-7-7 2-2h3l3-3 1-3Zm-5 12-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5m0-8h.01"/>',
  restore: '<path d="M4 6v5h5M4 11a8 8 0 1 1 2 6"/>'
};

function icon(name) {
  return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(iconPaths[name] || iconPaths.context)+'</svg>';
}
window.CCVIcon = icon;

const destinations = [
  { id: "context", title: "当前会话", orb: "会话" },
  { id: "quota", title: "额度看板", orb: "额度" },
  { id: "usage", title: "用量统计", orb: "用量" },
  { id: "speed", title: "速度对比", orb: "速度" },
  { id: "requests", title: "实时请求", orb: "请求" },
  { id: "cli", title: "命令行", orb: "命令行" }
];
const samples = {
  A: { label: "采集器边界", percent: "42.1", tokens: "33.2k", speed: "82.0", id: "11111111-1111-4111-8111-111111111111" },
  B: { label: "索引增量读取", percent: "18.5", tokens: "14.1k", speed: "103.0", id: "22222222-2222-4222-8222-222222222222" }
};
const statusWords = { ready: "跟随宿主", unknown: "会话未知", pinned: "已固定会话", empty: "暂无用量", stale: "数据已过期", error: "读取失败", restart: "待重启", "quota-partial": "跟随宿主" };
const periods = [
  { id: "auto", title: "自动" },
  { id: "short", title: "短周期" },
  { id: "week", title: "周" },
  { id: "both", title: "双显" }
];
const state = {
  windowId: "A", page: "context", presentation: "page", toolbar: "auto", theme: "system",
  ballVisible: true, period: "auto", speedRange: "7", requestFilter: "all", toastTimer: 0,
  windows: {
    A: { thread: "A", pin: null, scenario: "ready", position: null },
    B: { thread: "B", pin: null, scenario: "ready", position: null }
  }
};

const el = id => document.getElementById(id);
const activeWindow = () => state.windows[state.windowId];
const displayedThread = () => activeWindow().pin || activeWindow().thread;
const visibleStatus = () => activeWindow().pin && activeWindow().scenario === "ready" ? "pinned" : activeWindow().scenario;
const metadataMissing = () => ["unknown", "empty", "error"].includes(visibleStatus());
const formatCount = new Intl.NumberFormat("zh-CN");

function announce(message) {
  const toast = el("toast");
  clearTimeout(state.toastTimer);
  toast.textContent = message;
  toast.classList.add("visible");
  state.toastTimer = setTimeout(() => toast.classList.remove("visible"), 3000);
}

function icons(root = document) {
  root.querySelectorAll("[data-icon]").forEach(node => {
    if (node.childElementCount === 0) node.innerHTML = icon(node.dataset.icon);
  });
}

function navRow(destination, menu = false) {
  return '<button class="'+(menu ? "menu-item" : "nav-link")+'" type="button" data-nav="'+destination.id+'"'+(state.page === destination.id && !menu ? ' aria-current="page"' : '')+'>'+icon(destination.id)+'<span>'+destination.title+'</span></button>';
}

function focusTitle() {
  el("content-title").focus({ preventScroll: true });
}

function navigate(page, module) {
  const valid = destinations.some(destination => destination.id === page) || page === "settings";
  if (!valid) return;
  if (state.presentation === "host") state.presentation = "float";
  state.page = page;
  closeMenus();
  closeOrb(false);
  render(module);
  if (!module) focusTitle();
}

function setToolbar(value) {
  const chosen = { system: "auto", automatic: "auto", 完整: "full", 精简: "compact", 隐藏: "hidden" }[value] || value;
  if (!["auto", "full", "compact", "hidden"].includes(chosen)) return;
  state.toolbar = chosen;
  el("demo-toolbar").value = chosen;
  document.body.dataset.toolbar = chosen;
  renderMenu();
}

function setTheme(value) {
  const chosen = { auto: "system", 跟随系统: "system", 浅色: "light", 深色: "dark" }[value] || value;
  if (!["system", "light", "dark"].includes(chosen)) return;
  state.theme = chosen;
  document.documentElement.dataset.theme = chosen;
}

function setBallVisible(visible) {
  state.ballVisible = visible;
  el("radial").hidden = !visible;
  if (!visible) closeOrb(false);
  renderMenu();
}

function setPresentation(presentation) {
  state.presentation = presentation;
  closeMenus();
  closeOrb(false);
  render();
  if (presentation !== "host") focusTitle();
  else document.querySelector("[data-action=show-viewer]").focus();
}

function renderMenu() {
  const common = destinations.map(item => navRow(item, true)).join("");
  const ballAction = state.ballVisible ? '隐藏悬浮球' : '恢复悬浮球';
  const ballButton = '<button type="button" class="menu-item" data-action="toggle-ball">'+icon("brand")+ballAction+'</button>';
  el("more-menu").innerHTML = common+'<hr>'+navRow({ id: "settings", title: "设置" }, true)+ballButton+
    '<button type="button" class="menu-item" data-action="toggle-toolbar">'+icon("window")+(state.toolbar === "hidden" ? "恢复跟随顶栏" : "隐藏跟随顶栏")+'</button>';
  el("tray-menu").innerHTML = '<button type="button" class="menu-item" data-action="open-page">'+icon("expand")+'打开独立全页</button>'+
    ballButton+'<button type="button" class="menu-item" data-action="restore-toolbar">'+icon("window")+'恢复跟随顶栏</button>'+
    navRow({ id: "settings", title: "设置" }, true);
}

function renderTop() {
  const snapshot = samples[displayedThread()];
  const missing = metadataMissing();
  const items = [
    { id: "context", label: "上下文", value: missing ? "—" : snapshot.percent+"%" },
    { id: "quota", label: "额度", value: visibleStatus() === "error" ? "—" : state.period === "short" ? (visibleStatus() === "quota-partial" ? "—" : "76%") : state.period === "both" ? (visibleStatus() === "quota-partial" ? "— / 48%" : "76% / 48%") : "48%" },
    { id: "speed", label: "速度", value: missing ? "—" : snapshot.speed+" t/s" },
    { id: "usage", label: "用量", value: missing ? "—" : snapshot.tokens }
  ];
  el("top-indicators").innerHTML = items.map(item =>
    '<button type="button" class="stat-button" data-nav="'+item.id+'" aria-label="'+item.label+' '+item.value+'">'+
        icon(item.id)+'<span class="stat-label">'+item.label+'</span><strong>'+item.value+'</strong></button>').join("")+
    [{ id: "requests", title: "实时请求" }, { id: "cli", title: "命令行" }, { id: "settings", title: "设置" }].map(item =>
      '<button type="button" class="icon-button extra-top" data-nav="'+item.id+'" title="'+item.title+'" aria-label="'+item.title+'">'+icon(item.id)+'</button>').join("");
  const surfaceControl = el("surface-control");
  const showingPage = state.presentation === "page";
  const label = showingPage ? "查看跟随浮层" : "打开独立全页";
  surfaceControl.innerHTML = icon(showingPage ? "window" : "expand");
  surfaceControl.setAttribute("aria-label", label);
  surfaceControl.title = label;
}

function renderScope() {
  const status = visibleStatus();
  const unknown = status === "unknown";
  el("scope-summary").innerHTML = '<div class="scope-caption"><span class="scope-dot '+(unknown ? "uncertain" : "")+'"></span>窗口 '+state.windowId+'<span class="scope-mode">'+(activeWindow().pin ? "已固定" : unknown ? "未知" : "自动跟随")+'</span></div>'+
    '<div class="scope-thread">'+(unknown ? "尚未确认当前会话" : samples[displayedThread()].label)+'</div>'+
    '<button class="text-action" type="button" data-action="'+(activeWindow().pin ? "unpin" : "pin")+'">'+(activeWindow().pin ? "恢复自动跟随" : "粘贴深链固定")+'</button>';
}

function renderNotice() {
  const status = visibleStatus();
  const copy = {
    unknown: ["会话身份未知", "身份未确认。会话读数已隐藏。", "粘贴深链固定", "pin"],
    pinned: ["已固定会话", "正在展示「"+samples[displayedThread()].label+"」。切换宿主聊天后仍保持固定。", "恢复自动跟随", "unpin"],
    empty: ["尚无此会话的用量", "收到第一条可归属的用量记录后，这里会出现会话读数。", "", ""],
    stale: ["数据已过期", "保留最后一次有效快照。刷新后会重新核对来源和时间。", "重试刷新", "refresh"],
    error: ["无法读取本地数据", "上一次会话读数已撤下。重试时会重新确认会话和文件来源。", "重试读取", "refresh"],
    restart: ["更改已保存，待重启 Viewer", "当前仍使用上次生效的 Viewer 设置。", "预览重启", "restart"]
  }[status];
  el("notice").innerHTML = !copy ? "" : '<div class="notice notice-'+status+'">'+icon(status === "pinned" ? "pin" : "info")+
    '<div><strong>'+copy[0]+'</strong><p>'+copy[1]+'</p></div>'+
    (copy[2] ? '<button class="subtle-button" type="button" data-action="'+copy[3]+'">'+copy[2]+'</button>' : '')+'</div>';
}

function renderQuota() {
  const failed = visibleStatus() === "error";
  const displayed = state.period === "both" ? ["short", "week"] : [state.period === "short" ? "short" : "week"];
  const values = {
    short: { name: "5 小时额度", remaining: 76, reset: "今天 19:40" },
    week: { name: "周额度", remaining: 48, reset: "12 月 2 日 13:41" }
  };
  const windowCards = displayed.map(id => {
    const item = values[id];
    const unavailable = failed || (visibleStatus() === "quota-partial" && id === "short");
    return '<section class="quota-window"><div><h2>'+item.name+'</h2><p>当前账号</p></div>'+
      '<div class="quota-reading"><strong>'+(unavailable ? "—" : item.remaining+"%")+'</strong><span>剩余</span></div>'+
      '<div class="quota-track" role="progressbar" aria-label="'+item.name+'剩余" '+(unavailable ? "" : 'aria-valuenow="'+item.remaining+'"')+'><span style="--value:'+(unavailable ? 0 : item.remaining)+'%"></span></div>'+
      '<div class="quota-meta"><span>'+(unavailable ? "重置时间未知" : item.reset+" 重置")+'</span><span>'+(unavailable ? "未取得账号快照" : "5 分钟前的合成快照")+'</span></div></section>';
  }).join("");
  return '<div class="section-line"><div class="segmented" role="group" aria-label="额度窗口">'+
    periods.map(period => '<button type="button" class="seg-button" data-period="'+period.id+'" aria-pressed="'+(state.period === period.id)+'">'+period.title+'</button>').join("")+
    '</div><span class="muted">账号维度</span></div><div class="quota-grid">'+windowCards+'</div>'+
    '<p class="section-note">'+(state.period === "auto" ? "自动显示余量较紧的可用窗口。" : "所选周期保留到下次打开看板。")+' 数据来自已归属的本地额度快照。</p>';
}

function emptyPanel(title, description) {
  return '<div class="empty-panel">'+icon("info")+'<h2>'+title+'</h2><p>'+description+'</p></div>';
}

function renderSpeed() {
  if (metadataMissing()) return emptyPanel("暂无可比较的速度样本", "会话身份与计时样本可用后，速度对比会在这里显示。");
  const rows = state.speedRange === "7"
    ? [["GPT-6.2 Sol", 72.4, "1.18 秒", 16], ["GPT-6.1 Sol", 54.8, "1.67 秒", 13], ["GPT-6 Luna", 38.2, "2.30 秒", 7]]
    : [["GPT-6.2 Sol", 68.2, "1.31 秒", 62], ["GPT-6.1 Sol", 57.1, "1.58 秒", 44], ["GPT-6 Luna", 37.4, "2.28 秒", 25]];
  return '<div class="section-line"><div class="segmented" role="group" aria-label="速度统计时间">'+
    '<button class="seg-button" data-range="7" aria-pressed="'+(state.speedRange === "7")+'">近 7 天</button>'+
    '<button class="seg-button" data-range="30" aria-pressed="'+(state.speedRange === "30")+'">近 30 天</button>'+
    '</div><span class="muted">桌面 · 客户端观测</span></div><section class="data-panel"><h2>按模型的生成速度</h2>'+
    '<div class="speed-table">'+rows.map(([label, speed, ttft, count]) => '<div class="speed-row"><div><strong>'+label+'</strong><small>首字 '+ttft+' · '+count+' 个请求</small></div>'+
    '<span class="inline-track"><span style="--value:'+speed+'%"></span></span><strong>'+speed.toFixed(1)+' <small>Token/s</small></strong></div>').join("")+
    '</div></section>';
}

function renderUsage() {
  if (metadataMissing()) return emptyPanel("暂无可归属的用量", "Viewer 会等到找到有明确来源的请求明细再累计。");
  const rows = displayedThread() === "A" ? [29800, 17600, 3440] : [12700, 5400, 1380];
  return '<div class="plain-metrics">'+[["输入 Token", rows[0]], ["其中缓存输入", rows[1]], ["输出 Token", rows[2]]].map(([label,value]) =>
    '<div><span>'+label+'</span><strong>'+formatCount.format(value)+'</strong></div>').join("")+'</div>'+
    '<section class="data-panel"><h2>按来源</h2><div class="table-scroll"><table class="small-table"><thead><tr><th>来源</th><th>请求</th><th>样本范围</th></tr></thead>'+
    '<tbody><tr><td>Codex 桌面</td><td>'+ "3"+'</td><td>当前会话</td></tr><tr><td>CLI</td><td>—</td><td>暂无采集</td></tr></tbody></table></div>'+
    '<p class="section-note">真实账本会同时标注最近上报与线程累计。</p></section>';
}

function renderRequests() {
  const values = displayedThread() === "A" ? [11000, 13500, 8740] : [5340, 5780, 2960];
  const rows = [
    { time: "16:42:18", title: "模型回复", tokens: formatCount.format(values[0]), state: "ok" },
    { time: "16:39:21", title: "模型回复", tokens: formatCount.format(values[1]), state: "ok" },
    { time: "16:34:04", title: "模型请求", tokens: formatCount.format(values[2]), state: "error" }
  ].filter(row => state.requestFilter === "all" || state.requestFilter === row.state);
  return '<div class="section-line"><div class="segmented" role="group" aria-label="请求状态">'+
    [["all", "全部"], ["ok", "成功"], ["error", "异常"]].map(([id, label]) => '<button class="seg-button" data-request="'+id+'" aria-pressed="'+(state.requestFilter === id)+'">'+label+'</button>').join("")+
    '</div><span class="muted">当前会话</span></div>'+
    (metadataMissing() ? emptyPanel("暂无请求记录", "接到已归属的请求后会在这里追加显示。") :
    '<div class="data-panel table-scroll"><table class="small-table"><thead><tr><th>时间</th><th>事件</th><th>Token</th><th>状态</th></tr></thead><tbody>'+
    rows.map(row => '<tr><td>'+row.time+'</td><td>'+row.title+'</td><td>'+row.tokens+'</td><td>'+ (row.state === "error" ? "请求失败" : "已完成") +'</td></tr>').join("")+
    '</tbody></table></div>');
}

function renderCli() {
  return '<section class="data-panel cli-panel"><h2>在当前工作目录启动</h2>'+
    '<p class="muted">此处预览命令行入口。正式 Viewer 仅在你主动确认后启动 CLI。</p>'+
    '<div class="cli-form"><label>工作目录<input type="text" value="C:\\Examples\\ViewerDemo" readonly></label>'+
    '<label>模型<select id="cli-model"><option value="">使用 CLI 默认值</option><option value="gpt-6.2-sol">GPT-6.2 Sol</option></select></label></div>'+
    '<button class="action-button" type="button" data-action="cli-command">预览启动命令</button><output id="cli-command"></output></section>';
}

function renderPane(module) {
  const current = destinations.find(destination => destination.id === state.page);
  const names = { quota: "账户周期、剩余比例和重置时间", usage: "当前线程的输入、缓存和输出", speed: "按模型比较速度和首字等待", requests: "带来源与状态的请求明细", cli: "选择目录和模型", settings: "管理 Viewer 的显示、数据和本地偏好" };
  el("content-title").textContent = current ? current.title : "设置";
  el("content-subtitle").textContent = state.page === "context" ?
    (visibleStatus() === "unknown" ? "会话身份未确认" : samples[displayedThread()].label+" · "+statusWords[visibleStatus()]) : names[state.page];
  el("page-actions").innerHTML = state.presentation === "float" ?
    '<button class="subtle-button" type="button" data-action="open-page">'+icon("expand")+'独立全页</button><button type="button" class="icon-button" data-action="return-host" aria-label="关闭浮层，返回宿主" title="返回宿主">'+icon("close")+'</button>' :
    '<button class="subtle-button" type="button" data-action="surface">'+icon("window")+'浮层预览</button><button type="button" class="icon-button" data-action="return-host" aria-label="返回宿主" title="返回宿主">'+icon("close")+'</button>';
  if (state.page === "context") {
    window.CCVContent.renderWorkbench(el("content"), { scenario: visibleStatus(), windowId: state.windowId, threadId: displayedThread(), announce, navigate, focusModule: module });
  } else if (state.page === "settings") {
    window.CCVContent.renderSettings(el("content"), { scenario: visibleStatus(), theme: state.theme, toolbar: state.toolbar, ballVisible: state.ballVisible, announce, setTheme, setToolbar, setBallVisible, allowOpenPage: () => setPresentation("page") });
  } else {
    const pages = { quota: renderQuota, speed: renderSpeed, usage: renderUsage, requests: renderRequests, cli: renderCli };
    el("content").innerHTML = pages[state.page]();
  }
}

function updateOrb() {
  const orb = el("orb");
  const expanded = orb.getAttribute("aria-expanded") === "true";
  const number = metadataMissing() ? (visibleStatus() === "empty" ? "暂无" : "未知") : samples[displayedThread()].percent+"%";
  orb.innerHTML = expanded ? icon("close") : icon("brand")+'<span class="orb-number">'+number+'</span>';
  orb.title = expanded ? "收起六瓣" : "展开六瓣 · 拖动可移位";
  orb.setAttribute("aria-label", expanded ? "收起悬浮圆球" : "展开悬浮圆球，当前上下文 "+number+"，可拖动移位");
}

function closeOrb(restore = true) {
  const wasOpen = !el("petals").hidden;
  el("petals").hidden = true;
  el("orb").setAttribute("aria-expanded", "false");
  updateOrb();
  if (restore && wasOpen) el("orb").focus();
}

function toggleOrb(event) {
  if (!el("petals").hidden) { closeOrb(); return; }
  closeMenus();
  el("petals").hidden = false;
  el("orb").setAttribute("aria-expanded", "true");
  updateOrb();
  if (event.detail === 0) el("petals").querySelector("button").focus();
}

function placeOrb() {
  const radial = el("radial");
  const saved = activeWindow().position;
  if (!saved) { radial.style.left = ""; radial.style.top = ""; radial.style.right = ""; radial.style.bottom = ""; return; }
  const margin = Math.min(104, innerWidth / 3, innerHeight / 3);
  const x = Math.max(margin, Math.min(innerWidth - margin, saved.x));
  const y = Math.max(margin, Math.min(innerHeight - margin, saved.y));
  radial.style.left = x-24+"px";
  radial.style.top = y-24+"px";
  radial.style.right = "auto";
  radial.style.bottom = "auto";
}

function render(module) {
  const mode = state.presentation;
  document.body.dataset.presentation = mode;
  document.body.dataset.toolbar = state.toolbar;
  el("host").hidden = mode === "page";
  el("viewer").hidden = mode === "host";
  el("host-thread-label").textContent = samples[activeWindow().thread].label+" · 窗口 "+state.windowId;
  el("demo-window").value = state.windowId;
  el("demo-thread").value = activeWindow().thread;
  el("demo-scenario").value = visibleStatus();
  el("side-nav").innerHTML = destinations.map(item => navRow(item)).join("");
  const settingsNav = document.querySelector(".rail-footer [data-nav=settings]");
  if (state.page === "settings") settingsNav.setAttribute("aria-current", "page");
  else settingsNav.removeAttribute("aria-current");
  renderTop();
  renderMenu();
  renderScope();
  renderNotice();
  renderPane(module);
  setBallVisible(state.ballVisible);
  placeOrb();
  updateOrb();
}

function closeMenus() {
  for (const [menu, button] of [["more-menu", "more-button"], ["tray-menu", "tray-button"]]) {
    el(menu).hidden = true;
    el(button).setAttribute("aria-expanded", "false");
  }
}

function toggleMenu(kind, keyboard = false) {
  const menu = el(kind+"-menu");
  const willOpen = menu.hidden;
  closeMenus();
  closeOrb(false);
  menu.hidden = !willOpen;
  el(kind+"-button").setAttribute("aria-expanded", String(willOpen));
  if (keyboard && willOpen) menu.querySelector("button")?.focus();
}

function openPin() {
  closeMenus();
  closeOrb(false);
  el("pin-form").reset();
  el("pin-link").removeAttribute("aria-invalid");
  el("pin-error").textContent = "";
  el("pin-dialog").showModal();
  el("pin-link").focus();
}

const actions = {
  surface: () => setPresentation(state.presentation === "page" ? "float" : "page"),
  "open-page": () => setPresentation("page"),
  "show-viewer": () => setPresentation("float"),
  "return-host": () => setPresentation("host"),
  theme: () => {
    const names = { system: "跟随系统", light: "浅色", dark: "深色" };
    setTheme({ system: "light", light: "dark", dark: "system" }[state.theme]);
    announce("Viewer 主题："+names[state.theme]);
  },
  more: (_, event) => toggleMenu("more", event.detail === 0),
  tray: (_, event) => toggleMenu("tray", event.detail === 0),
  "toggle-ball": button => {
    const trigger = button.closest("#tray-menu") ? "tray-button" : "more-button";
    setBallVisible(!state.ballVisible);
    closeMenus();
    (state.ballVisible ? el("orb") : el(trigger)).focus();
    announce(state.ballVisible ? "悬浮球已恢复" : "悬浮球已隐藏。可从更多或托盘入口恢复。");
  },
  "toggle-toolbar": () => { setToolbar(state.toolbar === "hidden" ? "auto" : "hidden"); closeMenus(); el("tray-button").focus(); },
  "restore-toolbar": () => { setToolbar("auto"); closeMenus(); el("more-button").focus(); announce("跟随顶栏已恢复"); },
  pin: openPin,
  unpin: () => { activeWindow().pin = null; activeWindow().scenario = "ready"; render(); announce("已恢复自动跟随"); focusTitle(); },
  "pin-close": () => el("pin-dialog").close(),
  "example-link": () => { el("pin-link").value = "codex://threads/"+samples[activeWindow().thread].id; el("pin-link").focus(); },
  refresh: () => { activeWindow().scenario = "ready"; render(); announce("已恢复演示快照"); focusTitle(); },
  restart: () => { activeWindow().scenario = "ready"; render(); announce("演示设置已生效"); focusTitle(); },
  "cli-command": () => {
    const model = el("cli-model").value;
    el("cli-command").textContent = model ? "codex --model "+model : "codex";
  }
};

function handleClick(event) {
  const button = event.target.closest("button");
  if (button?.dataset.nav) {
    navigate(button.dataset.nav);
  } else if (button?.dataset.action && actions[button.dataset.action]) {
    actions[button.dataset.action](button, event);
  } else if (button?.dataset.period || button?.dataset.range || button?.dataset.request) {
    const key = button.dataset.period ? "period" : button.dataset.range ? "range" : "request";
    const field = { period: "period", range: "speedRange", request: "requestFilter" }[key];
    state[field] = button.dataset[key];
    renderTop();
    renderPane();
    document.querySelector("[data-"+key+'="'+state[field]+'"]')?.focus();
  } else if (!event.target.closest(".menu-anchor, .tray, .radial")) {
    closeMenus();
    closeOrb(false);
  }
}

function installOrbDrag() {
  const orb = el("orb");
  let hold = null;
  let suppress = false;
  orb.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const rect = orb.getBoundingClientRect();
    hold = { id: event.pointerId, initialX: event.clientX, initialY: event.clientY, x: rect.x+24, y: rect.y+24, moved: false };
    orb.setPointerCapture(event.pointerId);
  });
  orb.addEventListener("pointermove", event => {
    if (!hold || event.pointerId !== hold.id) return;
    const dx = event.clientX-hold.initialX;
    const dy = event.clientY-hold.initialY;
    if (!hold.moved && Math.hypot(dx, dy) < 5) return;
    if (!hold.moved) closeOrb(false);
    hold.moved = true;
    activeWindow().position = { x: hold.x+dx, y: hold.y+dy };
    placeOrb();
  });
  function finishDrag() {
    if (hold?.moved) { suppress = true; setTimeout(() => { suppress = false; }, 180); }
    hold = null;
  }
  orb.addEventListener("pointerup", finishDrag);
  orb.addEventListener("pointercancel", finishDrag);
  orb.addEventListener("click", event => {
    if (!suppress) toggleOrb(event);
    event.stopPropagation();
  });
  orb.addEventListener("contextmenu", event => {
    event.preventDefault();
    toggleMenu("tray");
  });
}

document.addEventListener("DOMContentLoaded", () => {
  setTheme("system");
  icons();
  el("petals").innerHTML = destinations.map((item, index) =>
    '<button type="button" class="petal petal-'+index+'" data-nav="'+item.id+'" aria-label="'+item.title+'">'+icon(item.id)+'<span>'+item.orb+'</span></button>').join("");
  el("demo-window").addEventListener("change", event => { state.windowId = event.target.value; closeOrb(false); render(); });
  el("demo-thread").addEventListener("change", event => { activeWindow().thread = event.target.value; render(); });
  el("demo-toolbar").addEventListener("change", event => setToolbar(event.target.value));
  el("demo-scenario").addEventListener("change", event => {
    const scenario = event.target.value;
    if (scenario === "pinned") {
      activeWindow().pin = activeWindow().thread;
      activeWindow().scenario = "ready";
    } else {
      activeWindow().pin = null;
      activeWindow().scenario = scenario;
    }
    render();
  });
  el("pin-form").addEventListener("submit", event => {
    event.preventDefault();
    const field = el("pin-link");
    const match = /^codex:\/\/threads\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(field.value.trim());
    const sampleId = match && Object.keys(samples).find(key => samples[key].id === match[1].toLowerCase());
    if (!sampleId) {
      el("pin-error").textContent = match ? "此演示仅能解析两条合成会话。可填入演示深链。" : "请使用从 Codex 复制的本地会话深链。";
      field.setAttribute("aria-invalid", "true");
      field.focus();
      return;
    }
    activeWindow().pin = sampleId;
    activeWindow().scenario = "ready";
    el("pin-dialog").close();
    render();
    focusTitle();
    announce("已固定会话");
  });
  document.addEventListener("click", handleClick);
  document.addEventListener("keydown", event => {
    if (el("pin-dialog").open) return;
    if (event.key === "Escape") {
      if (!el("petals").hidden) { closeOrb(); event.preventDefault(); return; }
      if (!el("more-menu").hidden || !el("tray-menu").hidden) {
        const trigger = el("more-menu").hidden ? "tray-button" : "more-button";
        closeMenus(); el(trigger).focus(); event.preventDefault(); return;
      }
      if (state.presentation === "float") { setPresentation("host"); event.preventDefault(); }
    }
    const activeGroup = event.target.closest("#petals, #more-menu, #tray-menu");
    if (event.key.startsWith("Arrow") && activeGroup) {
      const buttons = Array.from(activeGroup.querySelectorAll("button"));
      const index = buttons.indexOf(document.activeElement);
      const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1;
      buttons[(index+step+buttons.length)%buttons.length].focus();
      event.preventDefault();
    }
  });
  addEventListener("resize", placeOrb);
  installOrbDrag();
  updateOrb();
  render();
});
