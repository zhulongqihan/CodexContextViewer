import { icon } from "./surfaces.mjs";
import { connectionStatus } from "./connection.mjs";
import { patchChildren, pollVisibleSurface, rememberSurfaceView, surfaceVisible } from "./live-dom.mjs";
import { tr } from "./workbench-labels.mjs";
import { builtins, builtinLayout, moveItem, normalizeLayout, selectLayout, withPreset } from "./workbench-layout.mjs";
import { escape, eventDrawer, formatters, historyDrawer, renderCard } from "./workbench-cards.mjs";
import { mountAnalytics } from "./analytics.mjs";
import { createReleaseSettings } from "./m4-settings.mjs";
import { releaseLabel } from "./m4-labels.mjs";

const app = document.getElementById("workbench-root");
const settings = window.CCV_GATE ?? {};
const native = window.__TAURI__?.core?.invoke ?? window.CCV_PREVIEW?.invoke;
const media = matchMedia("(prefers-color-scheme: dark)");
const routeIds = ["context","analytics","speed","quota","insights","settings"];
const dedicated = new Set(["analytics","speed","quota","insights"]);
const routeMap = {workbench:"context", overview:"context", diagnostics:"context", history:"context", turns:"context","turn-detail":"context", tokens:"analytics", usage:"analytics", requests:"analytics", cache:"analytics", models:"quota"};
const iconNames = {context:"context",analytics:"tokens",speed:"speed",quota:"quota",insights:"history",returnHost:"chevron",companion:"context",workspace:"maximize",copy:"pin",collapse:"minimize",expand:"maximize",compactView:"context",more:"more",layout:"settings",settings:"settings",close:"close",browser:"external",refresh:"refresh",history:"history"};
const workspaceCopy = {
  dailyMode:["日常","日常","Daily"], debugMode:["排障","排障","Debug"], customMode:["自定义","自訂","Custom"],
  returnOverview:["返回总览","返回總覽","Back to overview"], temporaryModule:["临时查看","暫時檢視","Temporary view"],
  layoutMode:["工作台布局","工作台配置","Workbench layout"], sideChat:["会话","對話","Chat"],
  sideTrend:["趋势","趨勢","Trend"], sideRequests:["请求","請求","Requests"], sideMore:["更多页面","更多頁面","More pages"],
  archivePreview:["会话预览","對話預覽","Chat preview"], archiveInfo:["这份预览与当前窗口的会话跟随独立。","這份預覽與目前視窗的對話跟隨獨立。","This preview is separate from the chat followed by the current window."],
  archiveLoading:["正在打开预览","正在開啟預覽","Opening preview"], archiveMissing:["这条会话暂时无法预览","這則對話暫時無法預覽","This chat cannot be previewed right now"],
  archivePin:["固定到当前窗口","固定到目前視窗","Pin to current window"], localTokens:["本会话累计 Token","本對話累計 Token","Session tokens"],
  lastActive:["最近活动","最近活動","Last active"], cacheIncluded:["缓存（输入的一部分）","快取（輸入的一部分）","Cached input"],
  archiveEstimate:["API 参考估算","API 參考估算","API estimate"],
};
const template = document.createElement("template");
const knownThread = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let snapshot = {};
let view = { filters:{}, analytics:{}, selectedTurn:null, scroll:{} };
let route = "context";
let nativeRoute = "context";
let layout = normalizeLayout();
let draft = null;
let prompt = null;
let temporaryModule = null;
let jumpOrigin;
let layoutOrigin;
let drawerTrail = [];
let archivePreview = null;
let archiveToRestore = null;
let archiveSequence = 0;
let banner = "";
let companionBlocked = false;
let dragId = "";
let pending = false;
let requestAgain = false;
let loading = Boolean(native);
let initialized = false;
let signature = "";
let localChangeUntil = 0;
let notifyTimeout;
let snapshotEpoch = 0;
let analyticsController;
let analyticsMount;
let restoreRequest;
let opened = false;
let restoreScroll = null;
let disclosureState = {};
let settingsMode = settings.surface === "companion" ? "companion" : "workspace";
const mode = () => snapshot.mode === "companion" || settingsMode === "companion" ? "companion" : "workspace";
const routeId = value => routeIds.includes(value) ? value : (routeMap[value] ?? "context");
const locale = () => ["zh-CN","zh-TW","en"].includes(snapshot.preferences?.locale) ? snapshot.preferences.locale : "zh-CN";
const t = key => workspaceCopy[key]?.[locale() === "en" ? 2 : locale() === "zh-TW" ? 1 : 0]
  ?? (key === 'settings' ? releaseLabel(locale(),key) : tr(locale(),key));
const r = key => escape(releaseLabel(locale(),key));
const scope = () => snapshot.scope ?? {};
const identity = () => snapshot.identity ?? {};
const realScope = () => ["bound","pinned"].includes(identity().status) && scope().bound !== false;
const releaseSettings = createReleaseSettings({
  invoke:native,
  setPrefs:async patch => {
    const saved = await native('gate_preferences',{patch});
    snapshot = {...snapshot,preferences:saved};
    draw(true);
    return saved;
  },
  onNavigate:destination => navigate(destination === 'accounts' ? 'quota' : destination),
  onDock:async action => invokeAction(action,{route:nativeRoute,state:transferable()}).catch(() => inform('unavailable')),
});
const viewMemory = native && rememberSurfaceView(native, () => {
  if (!initialized || !Number.isInteger(snapshot.hostGeneration)) return null;
  return {
    route:nativeRoute,
    hostGeneration:snapshot.hostGeneration,
    state:{...transferable(),surface:{
      details:Object.fromEntries(Object.entries(disclosureState).slice(-32)),
      drawerScroll:app.querySelector(".wb-drawer-inner")?.scrollTop ?? 0,
      temporaryModule,
      jumpTarget:jumpOrigin?.target,
      settingsSection:releaseSettings.section,
      layoutOpen:Boolean(draft),
      archiveId:archivePreview?.id ?? archiveToRestore,
    }},
  };
});

function setTheme() {
  const theme = snapshot.preferences?.theme;
  document.documentElement.dataset.theme = theme === "light" || theme === "dark" ? theme : snapshot.hostTheme || (media.matches ? "dark" : "light");
  document.documentElement.lang = locale();
  document.documentElement.dataset.reducedMotion = String(snapshot.reducedMotion === true);
}
function actionButton(action,label,options={}) {
  const {icon:visual = iconNames[label], state, klass = "", disabled = false, value, target, aria, type = "button"} = options;
  return `<button type="${type}" class="${klass}" data-action="${action}"${value == null ? "" : ` data-value="${escape(value)}"`}${target == null ? "" : ` data-target="${escape(target)}"`}${disabled ? " disabled" : ""}${aria ? ` aria-label="${escape(aria)}"` : ""}${state == null ? "" : ` aria-pressed="${state}"`}>${visual ? icon(visual) : ""}<span>${escape(t(label))}</span></button>`;
}
function scopeMarkup() {
  const status = connectionStatus(snapshot, locale());
  const dot = status.key === "bound" ? "live" : status.key;
  return `<button type="button" class="wb-scope wb-scope-action" data-action="connection" aria-label="${r('status')} · ${escape(status.label)}"><span class="wb-scope-dot ${dot}"></span><span><strong>${escape(status.label)}</strong></span></button>`;
}
function navigation() {
  const link = id => `<button type="button" data-action="navigate" data-value="${id}" ${route === id ? 'aria-current="page"' : ""}>${icon(iconNames[id])}<span>${escape(t(id))}</span></button>`;
  const short = mode() === "companion";
  return `<nav class="wb-nav" aria-label="${escape(t("context"))}">${short
    ? `${actionButton("side-chat","sideChat",{icon:"context",state:nativeRoute === "context"})}${actionButton("side-requests","sideRequests",{icon:"requests",state:nativeRoute === "requests"})}${actionButton("side-trend","sideTrend",{icon:"history"})}<details class="wb-side-routes"><summary>${icon("more")}<span>${escape(t("sideMore"))}</span></summary><div class="wb-menu-pop">${routeIds.slice(1).map(link).join("")}</div></details>`
    : routeIds.map(link).join("")}</nav>`;
}
function header() {
  const companion = mode() === "companion";
  const version = snapshot.viewerVersion;
  const brand = `<div class="wb-brand">${icon("context")}<span>Context Viewer</span>${version ? `<button type="button" class="m4-version" data-action="about" aria-label="${r('version')} ${escape(version)}">${escape(version)}</button>` : ''}</div>`;
  if (companion && snapshot.companionNeedsSpace) return `<header class="wb-chrome wb-companion-summary"><strong>${escape(t("companionShort"))}</strong><div class="wb-actions">${actionButton("workspace","workspace")}${actionButton("close-companion","closeCompanion",{klass:"wb-icon-only",icon:"close",aria:t("closeCompanion")})}</div></header>`;
  if (snapshot.expanded === false) return `<header class="wb-chrome">${brand}<div class="wb-actions">${actionButton("expand","expand")}${companion ? actionButton("close-companion","closeCompanion",{icon:"close"}) : ""}</div></header>`;
  return `<header class="wb-chrome">${brand}<div class="wb-actions">
    ${actionButton("return-host","returnHost")}
    ${actionButton("compact","compactView",{klass:"wb-dock-control",aria:t("compactView")})}
    ${actionButton(companion ? "workspace" : "companion",companion ? "workspace" : "companion",{klass:"wb-dock-control",aria:t(companion ? "workspace" : "companion")})}
    ${companion ? actionButton("close-companion","closeCompanion",{klass:"wb-icon-only",icon:"close",aria:t("closeCompanion")}) : ""}
    <details class="wb-menu"><summary>${icon("more")}<span>${escape(t("more"))}</span></summary><div class="wb-menu-pop">
      ${actionButton("collapse","collapse")}
      ${actionButton("toggle-summary",snapshot.summaryPinned ? "unpinSummary" : "pinSummary",{icon:"pin",state:Boolean(snapshot.summaryPinned),disabled:!realScope() && !snapshot.summaryPinned})}
      ${actionButton("copy-link","copy",{disabled:!realScope()})}
      ${actionButton("open-browser","browser")}
    </div></details></div></header>`;
}
function title() {
  return `<div class="wb-title" data-key="workbench-title"><div><h1 tabindex="-1">${escape(t(route))}</h1>${scopeMarkup()}</div><div class="wb-actions wb-page-actions">
    ${route === "context" ? `<div class="wb-layout-modes" role="group" aria-label="${escape(t("layoutMode"))}">
      ${actionButton("quick-layout","dailyMode",{value:"overview",state:layout.active === "overview"})}
      ${actionButton("quick-layout","debugMode",{value:"debug",state:layout.active === "debug"})}
      ${actionButton("layout","customMode",{aria:t("layout")})}</div>${actionButton("history","history")}` : ""}
    ${actionButton("refresh","refresh",{klass:"wb-icon-only",aria:t("refresh")})}
  </div></div>`;
}
function tiles() {
  if (!realScope()) {
    const status = connectionStatus(snapshot, locale());
    return `<section class="wb-missing"><h2>${escape(loading ? t("loading") : status.label)}</h2>${status.action ? `<button type="button" class="wb-primary" data-action="recover-${status.action}">${escape(status.actionLabel)}</button>` : ""}</section>`;
  }
  const f = formatters(locale());
  const content = layout.order.filter(item => item.visible || item.id === temporaryModule).map(item => `<article class="wb-card wb-span-${item.visible ? item.span : 3}" data-module="${item.id}" id="wb-module-${item.id}" tabindex="-1">
    <header><div><h2>${escape(t(item.id))}</h2>${!item.visible ? `<small class="wb-temporary">${escape(t("temporaryModule"))}</small>` : ""}</div>
    <div class="wb-card-actions">${jumpOrigin?.target === item.id && item.id !== "overview" ? actionButton("return-overview","returnOverview") : ""}
    ${["overview","trend"].includes(item.id) ? actionButton("history","history",{klass:"wb-icon-only",aria:t("history")}) : item.id === "technical" ? actionButton("connection","settings",{klass:"wb-icon-only",aria:r("status")}) : ""}</div></header>
    <div data-key="card-body">${renderCard(item.id,{snapshot,filters:view.filters,t,f})}</div>
  </article>`).join("");
  return `<div class="wb-grid">${content || `<p class="wb-empty">${escape(t("noRows"))}</p>`}</div>`;
}

function detailHandoff() {
  const detail = {requests:"requests",tokens:"usage",cache:"request-cost"}[nativeRoute];
  if(!detail || !realScope()) return "";
  return `<article class="wb-card wb-handoff"><header><h2>${escape(t(detail))}</h2></header>${renderCard(detail,{snapshot,filters:view.filters,t,f:formatters(locale())})}</article>`;
}
function editor(item,index,list) {
  const active = dragId === item.id;
  return `<div class="wb-edit-row${active ? " is-dragged" : ""}" data-layout-item="${item.id}" draggable="true">
    <label class="wb-check"><input type="checkbox" data-layout-visible="${item.id}" ${item.visible ? "checked" : ""}><span>${escape(t(item.id))}</span></label>
    <label class="wb-size"><span class="wb-sr">${escape(t("width"))} · ${escape(t(item.id))}</span><select data-layout-span="${item.id}">
    ${[[1,"narrow"],[2,"medium"],[3,"wide"]].map(([id,name]) => `<option value="${id}" ${item.span === id ? "selected" : ""}>${escape(t(name))}</option>`).join("")}</select></label>
    <div class="wb-reorder">
      ${actionButton("move-module","up",{icon:null,value:item.id,target:list[index-1]?.id,disabled:index === 0,aria:t("up")+" · "+t(item.id)})}
      ${actionButton("move-module","down",{icon:null,value:item.id,target:list[index+1]?.id,disabled:index === list.length-1,aria:t("down")+" · "+t(item.id)})}
    </div></div>`;
}
function presetEditor(item,index,list) {
  return `<div class="wb-preset-personal"><button data-action="preset" aria-pressed="${draft.active === item.id}" data-value="${item.id}" type="button">${escape(item.name)}</button>
    <div class="wb-actions">
      ${actionButton("ask-rename","rename",{value:item.id})}${actionButton("ask-overwrite","overwrite",{value:item.id})}${actionButton("ask-delete","remove",{value:item.id})}
      ${actionButton("move-personal","up",{icon:null,value:item.id,target:list[index-1]?.id,disabled:index === 0,aria:t("up")+" · "+item.name})}
      ${actionButton("move-personal","down",{icon:null,value:item.id,target:list[index+1]?.id,disabled:index === list.length-1,aria:t("down")+" · "+item.name})}
    </div></div>`;
}
function layoutDrawer() {
  const preview = draft.order.filter(item => item.visible).map(item => `<span class="wb-span-${item.span}">${escape(t(item.id))}</span>`).join("");
  return `<h3>${escape(t("builtins"))}</h3><div class="wb-presets">${builtins.map(id => `<button type="button" data-action="preset" data-value="${id}" aria-pressed="${draft.active === id}">${escape(t(id))}</button>`).join("")}</div>
    <h3>${escape(t("personal"))}</h3>${draft.personal.map(presetEditor).join("")}${actionButton("ask-create","addPreset",{disabled:draft.personal.length>=16})}
    <h3>${escape(t("layoutPreview"))}</h3><div class="wb-layout-preview">${preview || "—"}</div>
    <div class="wb-edit-list">${draft.order.map(editor).join("")}</div>`;
}
function archiveDrawer(f) {
  const entry = archivePreview?.data;
  if (!entry) return `<p class="wb-empty" role="status">${escape(t(archivePreview?.failed ? "archiveMissing" : "archiveLoading"))}</p>`;
  const totals = entry.totals ?? {};
  const archivedMetrics = [
    ["localTokens",f.num(totals.totalTokens)], ["input",f.num(totals.inputTokens)], ["cacheIncluded",f.num(totals.cachedInputTokens)],
    ["output",f.num(totals.outputTokens)], ["archiveEstimate",f.money(totals.estimatedUsd)],
  ].filter(([,value]) => value !== "—");
  return `<section class="wb-archive"><h3>${escape(entry.project ?? entry.label ?? t("archivePreview"))}</h3>
    ${entry.preview ? `<p>${escape(entry.preview)}</p>` : ""}
    <p class="wb-empty">${escape(t("archiveInfo"))}</p>
    <dl class="wb-definitions"><div><dt>${escape(t("model"))}</dt><dd>${escape(entry.model ?? t("unknown"))}</dd></div>
    <div><dt>${escape(t("lastActive"))}</dt><dd>${escape(f.time(entry.sampledAt))}</dd></div>
    ${archivedMetrics.map(([label,value]) => `<div><dt>${escape(t(label))}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>
    ${actionButton("pin-archive","archivePin",{icon:"pin",value:archivePreview.id})}</section>`;
}
function drawer() {
  const name = draft ? "layout" : archivePreview ? "archivePreview"
    : view.filters.drawer === "history" ? "history" : view.filters.drawer === "event" ? "details" : null;
  if (!name) return "";
  const f = formatters(locale());
  const detail = realScope() ? snapshot : {};
  const body = draft ? layoutDrawer() : archivePreview ? archiveDrawer(f)
    : name === "history" ? historyDrawer(detail,view,t,f) : eventDrawer(detail,view.filters.eventKey,t,f);
  return `<div class="wb-drawer-backdrop" data-action="close-drawer" data-key="drawer-backdrop"></div><aside class="wb-drawer" data-key="drawer-${name}" role="dialog" aria-modal="true" aria-labelledby="wb-drawer-title">
  <header><h2 tabindex="-1" id="wb-drawer-title">${escape(t(name))}</h2>${actionButton("close-drawer","close",{klass:"wb-icon-only",aria:t("close")})}</header><div class="wb-drawer-inner">${body}</div>
  ${draft ? `<footer class="wb-drawer-actions">${actionButton("reset","reset")}${actionButton("apply-layout","apply",{klass:"wb-primary"})}</footer>` : ""}</aside>`;
}
function renderPrompt() {
  if (!prompt) return "";
  const preset = draft?.personal.find(item => item.id === prompt.id);
  const labeled = ["create","rename"].includes(prompt.kind);
  const names = {create:"addPreset",rename:"rename",overwrite:"confirmOverwrite",delete:"confirmDelete"};
  return `<dialog class="wb-dialog"><form data-form="preset">
    <h2>${escape(t(names[prompt.kind]))}</h2>
    ${labeled ? `<label><span>${escape(t("presetName"))}</span><input name="presetName" type="text" maxlength="36" required value="${escape(preset?.name ?? "")}"></label>` : `<p>${escape(preset?.name)}</p>`}
    <div class="wb-actions">${actionButton("cancel-prompt","cancel")}${actionButton("submit-prompt",prompt.kind === "delete" ? "remove" : "save",{type:"submit",klass:"wb-primary"})}</div>
  </form></dialog>`;
}

function draw(force=false) {
  setTheme();
  const dedicatedPage = dedicated.has(route);
  const settingsOptions = {locale:locale(),preferences:snapshot.preferences,snapshot,
    docks:[['floating','compact'],[mode()==='companion'?'workspace':'companion',mode()==='companion'?'workspace':'companion'],['browser','open-browser']]};
  const stamp = JSON.stringify([mode(),route,nativeRoute,scope(),snapshot.expanded,snapshot.companionNeedsSpace,
    snapshot.summaryPinned,locale(),loading,connectionStatus(snapshot,locale()).key,identity(),snapshot.diagnostics,
    snapshot.analyticsSettings,snapshot.viewerVersion,snapshot.preferences,view.filters,view.selectedTurn,layout,draft,
    banner,companionBlocked,prompt,temporaryModule,jumpOrigin?.target,archivePreview]);
  if (!force && signature === stamp) {
    if (route === "settings") releaseSettings.update(settingsOptions);
    return;
  }
  signature = stamp;
  const collapsed = snapshot.expanded === false;
  const mountKey = `analytics-${route}-${locale()}-${mode()}`;
  app.className = "wb-root wb-" + mode() + (collapsed ? " wb-collapsed" : "");
  template.innerHTML = `${header()}<div class="wb-body" data-key="workbench-body" ${collapsed ? "hidden" : ""}><aside class="wb-sidebar">${navigation()}</aside>
    <main class="wb-scroll" data-key="workbench-scroll"><div class="wb-content">${title()}
    ${companionBlocked ? `<div class="wb-reveal" data-key="companion-banner" role="status"><span>${escape(t("companionFull"))}</span>${mode() === "companion" ? actionButton("workspace","workspace") : actionButton("dismiss-companion","close")}</div>` : ""}
    <div class="wb-content-body" data-key="route-${route}">${collapsed ? "" : dedicatedPage
      ? `${detailHandoff()}<div class="wb-analytics-mount" data-live-mount data-key="${mountKey}"></div>`
      : route === "settings" ? '<div class="wb-settings-mount" data-live-mount data-key="settings"></div>' : tiles()}</div></div></main>
    </div>${collapsed ? "" : `${drawer()}${renderPrompt()}`}<div class="wb-toast" data-key="workbench-toast" role="status" ${banner ? "" : "hidden"}>${escape(banner)}</div>`;
  patchChildren(app,template.content);
  const dialog = app.querySelector("dialog");
  if (dialog && !dialog.open) {
    dialog.showModal();
    dialog.addEventListener("cancel",event => { event.preventDefault(); prompt=null; draw(true); });
  }
  const mounted = app.querySelector(".wb-analytics-mount") ?? undefined;
  if (mounted !== analyticsMount) {
    analyticsController?.dispose?.();
    analyticsMount = mounted;
    const section = route;
    analyticsController = mounted && mountAnalytics(mounted,{
      route:section,data:snapshot.analytics,settings:snapshot.analyticsSettings,locale:locale(),state:view.analytics[section] ?? {},
      onRequest:query => native("gate_m3_analytics",{query}),
      onState:state => { view.analytics[section] = state; saveSoon(); },
      onPreviewThread:(threadId,origin) => previewThread(threadId,origin),
      onPinThread:threadId => pinThread(threadId),
      onSettings:value => invokeAction("analytics-settings",{state:value}).then(result => { void poll(); return result; }),
      onExport:csv => invokeAction("export-speed",{state:{csv}}),
      onRefresh:() => invokeAction("refresh").then(poll),
      onPaint:restoreDomState,
      onDataReady:() => {
        if (section !== "insights" || route !== section || mounted !== analyticsMount
            || !archiveToRestore || !document.hasFocus()) return;
        const origin = mounted.querySelector('[data-preview-thread="' + archiveToRestore + '"]');
        void previewThread(archiveToRestore,origin);
      },
    });
  } else if (mounted) {
    analyticsController?.update?.({data:snapshot.analytics,settings:snapshot.analyticsSettings});
  }
  const settingsMount = app.querySelector(".wb-settings-mount");
  if (settingsMount) {
    if (releaseSettings.node.parentNode !== settingsMount) settingsMount.append(releaseSettings.node);
    releaseSettings.update(settingsOptions);
  }
  restoreDomState();
}

function restoreDomState() {
  for (const detail of app.querySelectorAll("details[data-key]")) {
    if (Object.hasOwn(disclosureState,detail.dataset.key)) detail.open = disclosureState[detail.dataset.key];
  }
  if (!restoreScroll) return;
  const restore = (selector,key) => {
    const node = app.querySelector(selector);
    if (!node || !Number.isFinite(restoreScroll[key])) return;
    node.scrollTop = restoreScroll[key];
    if (node.scrollTop === restoreScroll[key]) delete restoreScroll[key];
  };
  restore(".wb-scroll","main");
  restore(".wb-drawer-inner","drawer");
  if (!Object.keys(restoreScroll).length) restoreScroll = null;
}

function activeScroll() {
  return {...(typeof view.scroll === "object" && view.scroll !== null ? view.scroll : {}),[route]:app.querySelector(".wb-scroll")?.scrollTop ?? 0};
}
function transferable() { return {...view,scroll:activeScroll()}; }
function invokeAction(action, options={}) {
  if (!native) return Promise.reject(new Error("viewer-workbench-not-connected"));
  return native("gate_m3_action",{action,...options});
}
function saveSoon() {
  localChangeUntil = Date.now()+1200;
  viewMemory?.changed();
}
function inform(key) {
  banner = t(key);
  clearTimeout(notifyTimeout);
  draw(false);
  notifyTimeout = setTimeout(() => { banner=""; draw(false); },2300);
}
async function saveLayout(next) {
  if (!native) return false;
  try {
    const result = await invokeAction("save-layout",{state:next});
    if (result?.ok === false) throw new Error("layout");
    layout = normalizeLayout(result?.layout ?? next);
    const wasEditing = Boolean(draft);
    draft = null;
    temporaryModule = null;
    jumpOrigin = null;
    draw(true);
    if (wasEditing) restoreFocus(layoutOrigin);
    return true;
  } catch { inform("unavailable"); return false; }
}
function routeChanged(next,raw=next) {
  nativeRoute = raw ?? next;
  if (next !== route) {
    restoreScroll = null;
    view.scroll = activeScroll();
    route = next;
    archivePreview = null;
    archiveToRestore = null;
    archiveSequence++;
    drawerTrail = [];
    delete view.filters.drawer;
    draw(true);
    app.querySelector(".wb-scroll").scrollTop = view.scroll[route] ?? 0;
  }
  if (["history","turns","turn-detail"].includes(raw)) view.filters.drawer = "history";
  if (["tokens","requests","cache"].includes(raw)) view.analytics.analytics ??= {view:raw};
  draw();
}
async function navigate(next) {
  const raw = next;
  if (routeId(next) !== "insights") archiveToRestore = null;
  localChangeUntil = Date.now()+1200;
  try {
    await invokeAction("navigate",{route:raw,state:transferable()});
    routeChanged(routeId(next),raw);
    saveSoon();
    return true;
  } catch {
    inform("unavailable");
    return false;
  }
}
function focusReference(element) {
  if (!element) return null;
  const container = element.closest(".wb-card,.wb-drawer,.wb-title,.wb-analytics-mount") ?? app;
  const keys = [...element.attributes].filter(({name}) => name === "id" || name.startsWith("data-") || name === "name");
  return {element,container,keys,tag:element.localName};
}
function restoreFocus(reference) {
  if (!reference) return false;
  let next = reference.element.isConnected ? reference.element : null;
  if (!next && reference.container.isConnected && reference.keys.length) {
    next = [...reference.container.querySelectorAll(reference.tag)].find(item =>
      reference.keys.every(({name,value}) => item.getAttribute(name) === value));
  }
  if (!next) return false;
  next.focus({preventScroll:true});
  return true;
}
function showDrawer(name,origin,eventKey) {
  const prior = view.filters.drawer;
  drawerTrail.push({origin:focusReference(origin),prior:prior === name ? null : prior,eventKey:view.filters.eventKey,
    scroll:app.querySelector(".wb-drawer-inner")?.scrollTop ?? 0});
  view.filters.drawer = name;
  if (eventKey !== undefined) view.filters.eventKey = eventKey;
  draw(true);
  const panel = app.querySelector(".wb-drawer-inner");
  if (panel) panel.scrollTop = 0;
  app.querySelector("#wb-drawer-title")?.focus();
  saveSoon();
}
async function previewThread(threadId,origin) {
  if (!knownThread.test(String(threadId))) return;
  archiveToRestore = null;
  const reference = focusReference(origin ?? document.activeElement);
  const request = ++archiveSequence;
  archivePreview = {id:threadId};
  drawerTrail.push({origin:reference,prior:view.filters.drawer,eventKey:view.filters.eventKey});
  draw(true);
  app.querySelector("#wb-drawer-title")?.focus();
  saveSoon();
  try {
    const data = await native("gate_m3_archive_preview",{threadId});
    if (request === archiveSequence) archivePreview = data ? {id:threadId,data} : {id:threadId,failed:true};
  } catch {
    if (request === archiveSequence) archivePreview = {id:threadId,failed:true};
  }
  if (request === archiveSequence) draw();
}
async function pinThread(threadId) {
  if (!knownThread.test(String(threadId))) return;
  try {
    await invokeAction("pin-archive",{route:"context",state:{threadId}});
    archivePreview = null;
    drawerTrail = [];
    routeChanged("context");
    await poll();
  } catch { inform("unavailable"); }
}
function focusModule(target) {
  const element = document.getElementById("wb-module-"+target);
  if (!element) return;
  const reduced = snapshot.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({behavior:reduced ? "instant" : "smooth",block:"start"});
  element.focus({preventScroll:true});
  if (!reduced) {
    element.classList.remove("is-highlighted");
    void element.offsetWidth;
    element.classList.add("is-highlighted");
    element.addEventListener("animationend",() => element.classList.remove("is-highlighted"),{once:true});
  }
}
function jump(key,target,origin) {
  const module = layout.order.find(row => row.id === target);
  if (!module) return;
  if (origin?.closest('.wb-drawer')) { delete view.filters.drawer; delete view.filters.eventKey; drawerTrail = []; }
  if (target !== "overview") {
    const overviewTrigger = origin?.closest("#wb-module-overview");
    jumpOrigin = {target,reference:overviewTrigger ? focusReference(origin) : jumpOrigin?.reference};
  }
  temporaryModule = module.visible ? null : target;
  if (key === "user" || key === "tools") {
    view.filters.anatomyCategory = key === "tools" ? "tool" : "user";
    view.filters.anatomyPage = 0;
    view.filters.anatomyView = "tree";
    view.filters.anatomySearch = "";
  }
  if (key === "files") { view.filters.fileKind = ""; view.filters.fileSearch = ""; view.filters.filePage = 0; }
  if (key === "commands") { view.filters.commandStatus = ""; view.filters.commandSearch = ""; view.filters.commandPage = 0; }
  if (target === "trend") view.filters.trendTurn = key?.startsWith("turn:") ? key.slice(5) : null;
  draw(true);
  if (["user","tools"].includes(key)) {
    const tree = app.querySelector(`#wb-module-anatomy details[data-tree-key="${view.filters.anatomyCategory}"]`);
    if (tree) tree.open = true;
  }
  focusModule(target);
  saveSoon();
}
function returnOverview() {
  const reference = jumpOrigin?.reference;
  temporaryModule = layout.order.some(row=>row.id === "overview" && row.visible) ? null : "overview";
  jumpOrigin = null;
  draw(true);
  focusModule("overview");
  restoreFocus(reference);
}
function closeDrawer() {
  if (prompt) { prompt=null; draw(true); return; }
  if (draft) { draft=null; draw(true); restoreFocus(layoutOrigin); return; }
  if (archivePreview) { archivePreview=null; archiveSequence++; }
  const trail = drawerTrail.pop();
  if (trail?.prior) { view.filters.drawer = trail.prior; view.filters.eventKey = trail.eventKey; }
  else { delete view.filters.drawer; delete view.filters.eventKey; }
  draw(true);
  const panel = app.querySelector(".wb-drawer-inner");
  if (panel) panel.scrollTop = trail?.scroll ?? 0;
  if (!restoreFocus(trail?.origin)) app.querySelector('.wb-page-actions [data-action="history"],.wb-title h1')?.focus();
  saveSoon();
}

app.addEventListener("click", async event => {
  const element = event.target.closest("[data-action]");
  if (!element || element.closest(".wb-analytics-mount")) return;
  const {action,value,target,filterKey} = element.dataset;
  switch(action) {
    case "navigate":
      if (element.closest(".wb-side-routes")) element.closest(".wb-side-routes").open = false;
      await navigate(value); break;
    case "side-chat": if (await navigate("context")) returnOverview(); break;
    case "side-requests": await navigate("requests"); break;
    case "side-trend": if (await navigate("context")) jump("", "trend",element); break;
    case "quick-layout":
      if (["overview","debug"].includes(value)) await saveLayout(selectLayout(layout,value));
      break;
    case "return-overview": returnOverview(); break;
    case "pin-archive": await pinThread(value); break;
    case 'about': case 'connection':
      try {
        if (snapshot.expanded === false) { await invokeAction('expand',{route:'settings',state:transferable()});await poll(); }
        await navigate('settings');
        releaseSettings.pick(action === "about" ? "updates" : "local");
      } catch {inform('unavailable');}
      break;
    case "layout":
      layoutOrigin=focusReference(element); draft=normalizeLayout(layout);
      draw(true); app.querySelector("#wb-drawer-title")?.focus(); break;
    case "history": showDrawer("history",element); break;
    case "open-event": showDrawer("event",element,value); break;
    case "open-turn":
      view.selectedTurn=value;
      showDrawer("history",element);
      break;
    case "select-turn": view.selectedTurn=value; draw(true); saveSoon(); break;
    case "latest": view.filters.historyPage=0; view.selectedTurn=null; draw(true); saveSoon(); break;
    case "close-drawer": closeDrawer(); break;
    case "choice": case "page": view.filters[filterKey]=action === "page" ? Number(value) : value; draw(true); saveSoon(); break;
    case "clear-commands": view.filters.commandStatus=""; view.filters.commandSearch=""; view.filters.commandPage=0; delete view.filters.commandSlow; draw(true); saveSoon(); break;
    case "preset": if(draft){draft=selectLayout(draft,value);draw(true);} break;
    case "reset": if(draft){draft={...draft,active:"overview",order:builtinLayout()};draw(true);} break;
    case "move-module": if(draft){ draft.order=moveItem(draft.order,value,target); draw(true); } break;
    case "move-personal": if(draft){ draft=withPreset(draft,{action:"move",id:value,target}); draw(true); } break;
    case "ask-create": case "ask-rename": case "ask-overwrite": case "ask-delete": prompt={kind:action.slice(4),id:value}; draw(true); break;
    case "cancel-prompt": prompt=null; draw(true); break;
    case "apply-layout": if(draft) await saveLayout(draft); break;
    case "jump":
      if (route === "context" || await navigate("context")) jump(value,target,element);
      break;
    case "dismiss-companion": companionBlocked=false; draw(); break;
    case "recover-choose": {
      try { await invokeAction("compact",{route:"context",state:{...transferable(),clickSource:"choose-chat"}}); }
      catch { inform("unavailable"); }
      break;
    }
    case "recover-resume": case "recover-retry": {
      try { await invokeAction(action === "recover-resume" ? "resume-collection" : "refresh"); await poll(); }
      catch { inform("unavailable"); }
      break;
    }
    case "copy-link": case "open-browser": case "toggle-summary": case "return-host": case "close-companion": case "workspace": case "companion": case "compact": case "collapse": case "expand": case "refresh": {
      try {
        if (action === "copy-link" && !realScope()) return;
        if (action === "collapse") view.scroll = activeScroll();
        viewMemory?.flush();
        await invokeAction(action,{route:nativeRoute,state:transferable()});
        if (companionBlocked) { companionBlocked=false; draw(); }
        if (action === "copy-link") inform("copied");
        if (["expand","collapse","toggle-summary","refresh"].includes(action)) await poll();
      } catch (error) {
        if (String(error?.message ?? error).includes("companion-space-unavailable")) { companionBlocked=true; draw(); }
        else inform("unavailable");
      }
      break;
    }
  }
});

function updateField(element) {
  const key = element.dataset.filter;
  if(key) {
    view.filters[key] = element.type === "checkbox" ? element.checked : element.value;
    if(key.startsWith("trace") && key !== "tracePage") view.filters.tracePage=0;
    if(key.startsWith("anatomy") && key !== "anatomyPage") view.filters.anatomyPage=0;
    if(key.startsWith("file") && key !== "filePage") view.filters.filePage=0;
    if(key.startsWith("command") && key !== "commandPage") view.filters.commandPage=0;
    if(key.startsWith("cost") && key !== "costPage") { view.filters.costPage=0; view.filters.requestCostPage=0; }
    if(key.startsWith("trend") && key !== "trendTurn") view.filters.trendTurn=null;
    if(nativeRoute === "requests" && ["source","account","status","sort"].includes(key)) view.filters.handoffRequestPage=0;
    draw(true); saveSoon(); return;
  }
  const module = draft?.order.find(item => item.id === (element.dataset.layoutSpan ?? element.dataset.layoutVisible));
  if(!module) return;
  if(element.dataset.layoutSpan) module.span = Number(element.value);
  else module.visible = element.checked;
  draw(true);
}
app.addEventListener("input",event => { if(event.target.matches("input[type=search][data-filter]")) updateField(event.target); });
app.addEventListener("change",event => { if(!event.target.matches("input[type=search]")) updateField(event.target); });
app.addEventListener("scroll", () => viewMemory?.changed(), true);
app.addEventListener("wheel", () => { restoreScroll=null; }, { passive:true });
app.addEventListener("toggle", event => {
  const detail = event.target;
  if (detail.localName !== "details" || !detail.dataset.key) return;
  const key = detail.dataset.key;
  delete disclosureState[key];
  disclosureState[key] = detail.open;
  viewMemory?.changed();
}, true);
app.addEventListener("submit",event => {
  if(event.target.dataset.form !== "preset" || !prompt || !draft) return;
  event.preventDefault();
  const name = new FormData(event.target).get("presetName");
  if(["create","rename"].includes(prompt.kind) && !String(name ?? "").trim()) return;
  const id = prompt.kind === "create" ? "p-"+crypto.randomUUID() : prompt.id;
  draft = withPreset(draft,{action:prompt.kind,id,name:typeof name === "string" ? [...name].slice(0,36).join("") : null});
  prompt = null;
  draw(true);
});
app.addEventListener("dragstart",event => {
  const row=event.target.closest("[data-layout-item]");
  if(!row || event.target.matches("input,select,button")) return;
  dragId=row.dataset.layoutItem;
  event.dataTransfer.setData("text/plain",dragId); event.dataTransfer.effectAllowed="move";
});
app.addEventListener("dragover",event => { if(dragId && event.target.closest("[data-layout-item]")) event.preventDefault(); });
app.addEventListener("drop",event => {
  const target=event.target.closest("[data-layout-item]")?.dataset.layoutItem;
  if(dragId && target && draft){ event.preventDefault(); draft.order=moveItem(draft.order,dragId,target); dragId="";draw(true); }
});
app.addEventListener("dragend",()=>{dragId="";});
document.addEventListener("keydown",event => {
  if (!prompt && ['Enter',' '].includes(event.key) && event.target instanceof SVGElement && event.target.dataset.action) {
    event.preventDefault();
    event.target.dispatchEvent(new MouseEvent("click",{bubbles:true}));
    return;
  }
  if(prompt || !(draft || view.filters.drawer || archivePreview)) return;
  if(event.key === "Escape"){event.preventDefault();closeDrawer();return;}
  if(event.key !== "Tab") return;
  const targets=[...app.querySelectorAll('.wb-drawer :is(button,input,select,summary):not(:disabled)')].filter(item => item.getClientRects().length);
  if(!targets.length) return;
  const index=targets.indexOf(document.activeElement);
  if(index < 0 || (event.shiftKey && index === 0) || (!event.shiftKey && index === targets.length - 1)) {
    event.preventDefault(); targets[event.shiftKey ? targets.length - 1 : 0].focus();
  }
});

function adoptedState(state) {
  const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const portable = {};
  for (const key of ["usageView","costMode","diagnosticTab"]) {
    if (typeof state?.[key] === "string" && state[key].length <= 80) portable[key] = state[key];
  }
  if (Number.isInteger(state?.page) && state.page >= 0) portable.page = state.page;
  return {...portable,filters:object(state?.filters),analytics:object(state?.analytics),selectedTurn:state?.selectedTurn ?? null,scroll:object(state?.scroll)};
}
async function poll() {
  if(!native || !surfaceVisible()) return;
  if(pending){requestAgain=true;return;}
  pending=true;
  const currentEpoch = snapshotEpoch;
  try {
    const current = identity();
    const knownDetails = route === "context" && snapshot.diagnostics && current.threadId && current.rolloutRevision != null
      ? {threadId:current.threadId,revision:current.rolloutRevision,generation:current.bindingGeneration} : null;
    const remembered = !initialized && viewMemory ? (restoreRequest ??= viewMemory.load()) : null;
    const [latest, stored] = await Promise.all([native("gate_m3_snapshot",{knownDetails}),remembered]);
    if(!surfaceVisible()) return;
    if(currentEpoch !== snapshotEpoch){requestAgain=true;return;}
    if(!latest || typeof latest !== "object") return;
    const oldGeneration = scope().bindingGeneration;
    const newGeneration = latest.scope?.bindingGeneration;
    const moved = oldGeneration != null && newGeneration != null && oldGeneration !== newGeneration;
    if (latest.diagnosticsUnchanged && knownDetails && !moved) latest.diagnostics = snapshot.diagnostics;
    snapshot=latest; loading=false;
    const handoff = latest.surfaceHandoff === true;
    const adopt = !initialized || (opened && handoff);
    opened = false;
    if(adopt) {
      const state = !handoff && stored?.route === latest.route ? stored.state : latest.viewState;
      view = adoptedState(state);
      layout = normalizeLayout(latest.workbenchLayout);
      route = routeId(latest.route);
      if (initialized) {
        analyticsController?.dispose?.();
        analyticsController = analyticsMount = undefined;
        signature = "";
        archivePreview = temporaryModule = jumpOrigin = draft = prompt = null;
        archiveSequence++;
        drawerTrail = [];
      }
      const options = state?.surface ?? {};
      disclosureState = {...options.details};
      restoreScroll = {main:view.scroll[route] ?? 0,drawer:options.drawerScroll ?? 0};
      if (layout.order.some(item => item.id === options.temporaryModule)) temporaryModule = options.temporaryModule;
      if (layout.order.some(item => item.id === options.jumpTarget)) jumpOrigin = {target:options.jumpTarget};
      if (options.layoutOpen) draft = normalizeLayout(layout);
      releaseSettings.restoreSection(options.settingsSection);
      archiveToRestore = route === "insights" && knownThread.test(String(options.archiveId)) ? options.archiveId : null;
      initialized = true;
      routeChanged(route,latest.route);
    } else if(Date.now() > localChangeUntil) {
      if(latest.workbenchLayout && !draft) layout=normalizeLayout(latest.workbenchLayout);
      if(latest.route && latest.route !== nativeRoute) {
        view=adoptedState(latest.viewState);
        routeChanged(routeId(latest.route),latest.route);
      }
    }
    if(moved && !realScope()) {
      view.selectedTurn=null;
      if(view.filters.drawer === "event") delete view.filters.drawer;
    }
    draw();
  } catch { if (surfaceVisible()) { loading=false;draw(); } }
  finally {
    pending=false;
    if(requestAgain){requestAgain=false;queueMicrotask(poll);}
  }
}
window.addEventListener("ccv-binding-invalidated", event => {
  if(typeof event.detail !== "number" || event.detail < (scope().bindingGeneration ?? 0)) return;
  snapshotEpoch++;
  snapshot = {...snapshot,scope:{...scope(),bound:false,status:"stale",bindingGeneration:event.detail},identity:{status:"unknown"},diagnostics:null};
  if (surfaceVisible()) { draw(false);void poll(); }
});
window.addEventListener("ccv-m3-opened",()=>{ opened=true; snapshotEpoch++; void poll(); });
media.addEventListener("change",setTheme);
draw();
if(native) pollVisibleSurface(poll,350,{onHide:()=>viewMemory?.flush()});

