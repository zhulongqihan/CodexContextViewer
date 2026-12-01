import { icon } from "./surfaces.mjs";
import { connectionStatus } from "./connection.mjs";
import { quotaWindow } from "./quotas.mjs";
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

let snapshot = {};
let view = { filters:{}, analytics:{}, selectedTurn:null, scroll:{} };
let route = "context";
let nativeRoute = "context";
let layout = normalizeLayout();
let draft = null;
let prompt = null;
let reveal = null;
let banner = "";
let companionBlocked = false;
let dragId = "";
let pending = false;
let requestAgain = false;
let loading = Boolean(native);
let initialized = false;
let signature = "";
let localChangeUntil = 0;
let saveTimeout;
let notifyTimeout;
let snapshotEpoch = 0;
let abortAnalytics;
let settingsMode = settings.surface === "companion" ? "companion" : "workspace";
const mode = () => snapshot.mode === "companion" || settingsMode === "companion" ? "companion" : "workspace";
const routeId = value => routeIds.includes(value) ? value : (routeMap[value] ?? "context");
const locale = () => ["zh-CN","zh-TW","en"].includes(snapshot.preferences?.locale) ? snapshot.preferences.locale : "zh-CN";
const t = key => key === 'settings' ? releaseLabel(locale(),key) : tr(locale(),key);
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
  return `<nav class="wb-nav" aria-label="${escape(t("context"))}">${routeIds.map(id => `<button type="button" data-action="navigate" data-value="${id}" ${route === id ? 'aria-current="page"' : ""}>${icon(iconNames[id])}<span>${escape(t(id))}</span></button>`).join("")}</nav>`;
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
      <p>${escape(t("browserBoundary"))}</p>
    </div></details></div></header>`;
}
function title() {
  return `<div class="wb-title"><div><h1 tabindex="-1">${escape(t(route))}</h1>${scopeMarkup()}</div><div class="wb-actions wb-page-actions">
    ${route === "context" ? actionButton("layout","layout") + actionButton("history","history") : ""}
    ${actionButton("refresh","refresh",{klass:"wb-icon-only",aria:t("refresh")})}
  </div></div>`;
}
function tiles() {
  if (!realScope()) {
    const status = connectionStatus(snapshot, locale());
    return `<section class="wb-missing"><h2>${escape(loading ? t("loading") : status.label)}</h2>${status.action ? `<button type="button" class="wb-primary" data-action="recover-${status.action}">${escape(status.actionLabel)}</button>` : ""}</section>`;
  }
  const f = formatters(locale());
  const content = layout.order.filter(item => item.visible).map(item => `<article class="wb-card wb-span-${item.span}" data-module="${item.id}" id="wb-module-${item.id}" tabindex="-1">
    <header><h2>${escape(t(item.id))}</h2>${["overview","trend"].includes(item.id) ? actionButton("history","history",{klass:"wb-icon-only",aria:t("history")}) : item.id === "technical" ? actionButton("refresh","refresh",{klass:"wb-icon-only",aria:t("refresh")}) : ""}</header>
    ${renderCard(item.id,{snapshot,filters:view.filters,t,f})}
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
  const announced = reveal ? `<div role="status" class="wb-reveal"><strong>${escape(t("hiddenModule"))} · ${escape(t(reveal.target))}</strong>${actionButton("reveal","enable")}</div>` : "";
  return `${announced}<h3>${escape(t("builtins"))}</h3><div class="wb-presets">${builtins.map(id => `<button type="button" data-action="preset" data-value="${id}" aria-pressed="${draft.active === id}">${escape(t(id))}</button>`).join("")}</div>
    <h3>${escape(t("personal"))}</h3>${draft.personal.map(presetEditor).join("")}
    ${actionButton("ask-create","addPreset",{disabled:draft.personal.length>=16})}
    <h3>${escape(t("layoutPreview"))}</h3><div class="wb-layout-preview">${preview || "—"}</div>
    <div class="wb-edit-list">${draft.order.map(editor).join("")}</div>
    <div class="wb-drawer-actions">${actionButton("reset","reset")}${actionButton("apply-layout","apply",{klass:"wb-primary"})}</div>`;
}
function drawer() {
  const name = draft ? "layout" : view.filters.drawer === "history" ? "history" : view.filters.drawer === "event" ? "details" : null;
  if (!name) return "";
  const f = formatters(locale());
  const body = draft ? layoutDrawer() : name === "history" ? historyDrawer(realScope() ? snapshot : {},view,t,f) : eventDrawer(realScope() ? snapshot : {},view.filters.eventKey,t,f);
  return `<div class="wb-drawer-backdrop" data-action="close-drawer"></div><aside class="wb-drawer" role="dialog" aria-modal="true" aria-labelledby="wb-drawer-title">
  <header><h2 tabindex="-1" id="wb-drawer-title">${escape(t(name))}</h2>${actionButton("close-drawer","close",{klass:"wb-icon-only",aria:t("close")})}</header><div class="wb-drawer-inner">${body}</div></aside>`;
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
  const data = dedicated.has(route) ? snapshot.analytics : [identity(),snapshot.diagnostics];
  const settingsOptions = {locale:locale(),preferences:snapshot.preferences,snapshot,docks:[['floating','compact'],[mode()==='companion'?'workspace':'companion',mode()==='companion'?'workspace':'companion'],['browser','open-browser']]};
  const now = Date.now();
  const quotaStates = route === "quota" ? (data?.quotaAccounts ?? []).map(account =>
    (account.windows ?? []).map(window => quotaWindow(window,account.sampledAt,now).state)) : null;
  const stamp = JSON.stringify([mode(),route,nativeRoute,scope(),snapshot.expanded,snapshot.companionNeedsSpace,snapshot.summaryPinned,quotaStates,locale(),loading,realScope(),connectionStatus(snapshot,locale()).key,data,snapshot.analyticsSettings,snapshot.viewerVersion,snapshot.preferences,view,layout,draft,banner,companionBlocked,prompt]);
  if (!force && signature === stamp) { if(route==='settings') releaseSettings.update(settingsOptions); return; }
  signature = stamp;
  const position = app.querySelector(".wb-scroll")?.scrollTop ?? view.scroll?.[route] ?? 0;
  const drawerPosition = app.querySelector(".wb-drawer-inner")?.scrollTop ?? 0;
  const active = app.contains(document.activeElement) ? document.activeElement : null;
  const selection = active?.matches("input[type=search], input[type=text], textarea") ? [active.selectionStart,active.selectionEnd] : null;
  const focusShape = active ? Array.from(active.attributes).filter(attr => /^(data-|id$|name$)/.test(attr.name)) : [];
  const open = new Set([...app.querySelectorAll("details.wb-tree-node[open]")].map(node => node.dataset.treeKey));
  const menuOpen = app.querySelector(".wb-menu")?.open;
  abortAnalytics?.();
  const collapsed = snapshot.expanded === false;
  app.className = "wb-root wb-" + mode() + (collapsed ? " wb-collapsed" : "");
  app.innerHTML = `${header()}<div class="wb-body" ${collapsed ? "hidden" : ""}><aside class="wb-sidebar">${navigation()}</aside>
    <main class="wb-scroll"><div class="wb-content">${title()}${companionBlocked ? `<div class="wb-reveal" role="status"><span>${escape(t("companionFull"))}</span>${mode() === "companion" ? actionButton("workspace","workspace") : actionButton("dismiss-companion","close")}</div>` : ""}<div class="wb-content-body">${dedicated.has(route) ? `${detailHandoff()}<div class="wb-analytics-mount"></div>` : route === 'settings' ? '<div class="wb-settings-mount"></div>' : tiles()}</div></div></main>
    </div>${collapsed ? "" : `${drawer()}${renderPrompt()}`}<div class="wb-toast" role="status" ${banner ? "" : "hidden"}>${escape(banner)}</div>`;
  const menu = app.querySelector(".wb-menu");
  if (menuOpen && !force && menu) menu.open = true;
  for (const section of app.querySelectorAll("details.wb-tree-node")) { if (open.has(section.dataset.treeKey)) section.open = true; }
  const dialog = app.querySelector("dialog");
  if (dialog) {
    dialog.showModal();
    dialog.addEventListener("cancel",event => { event.preventDefault(); prompt=null; draw(true); });
  }
  if (dedicated.has(route) && !collapsed) {
    abortAnalytics = mountAnalytics(app.querySelector(".wb-analytics-mount"),{
      route,data:snapshot.analytics,settings:snapshot.analyticsSettings,locale:locale(),state:view.analytics[route] ?? {},
      onState:state => { view.analytics[route] = state; saveSoon(); },
      onOpenThread:threadId => { void openThread(threadId); },
      onSettings:value => invokeAction("analytics-settings",{state:value}).then(result => { void poll(); return result; }),
      onExport:csv => invokeAction("export-speed",{state:{csv}}),
      onRefresh:() => invokeAction("refresh").then(poll),
    });
    if (typeof abortAnalytics !== "function") abortAnalytics = null;
  }
  if (route === 'settings' && !collapsed) {
    app.querySelector('.wb-settings-mount').append(releaseSettings.node);
    releaseSettings.update(settingsOptions);
  }
  app.querySelector(".wb-scroll").scrollTop = position;
  const content = app.querySelector(".wb-drawer-inner");
  if (content) content.scrollTop = drawerPosition;
  if (focusShape.length) {
    const next = [...app.querySelectorAll("input,select,button,textarea,[tabindex]")].find(item =>
      focusShape.every(attr => item.getAttribute(attr.name) === attr.value));
    next?.focus({preventScroll:true});
    if (next && selection?.[0] != null && typeof next.setSelectionRange === "function") next.setSelectionRange(...selection);
  }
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
  if(!native) return;
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => { void invokeAction("save-state",{state:transferable()}).catch(() => {}); },150);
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
    draft = null;
    reveal = null;
    draw(true);
    return true;
  } catch { inform("unavailable"); return false; }
}
function routeChanged(next,raw=next) {
  nativeRoute = raw ?? next;
  if (next !== route) {
    view.scroll = activeScroll();
    route = next;
    draw(true);
    app.querySelector(".wb-scroll").scrollTop = view.scroll[route] ?? 0;
  }
  if (["history","turns","turn-detail"].includes(raw)) view.filters.drawer = "history";
  if (["tokens","requests","cache"].includes(raw)) view.analytics.analytics ??= {view:raw};
  draw();
}
async function navigate(next) {
  const raw = next;
  localChangeUntil = Date.now()+1200;
  await invokeAction("navigate",{route:raw,state:transferable()}).then(() => routeChanged(routeId(next),raw)).catch(() => inform("unavailable"));
}
async function openThread(threadId) {
  if (typeof threadId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(threadId)) return;
  try {
    await invokeAction("open-thread",{route:"context",state:{threadId}});
    routeChanged("context");
    await poll();
  } catch { inform("unavailable"); }
}
function focusModule(target) {
  const element = document.getElementById("wb-module-"+target);
  if (!element) return;
  element.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",block:"start"});
  element.focus({preventScroll:true});
  element.classList.remove("is-highlighted");
  void element.offsetWidth;
  element.classList.add("is-highlighted");
  element.addEventListener("animationend",() => element.classList.remove("is-highlighted"),{once:true});
}
function jump(key,target) {
  if (!layout.order.some(row => row.id === target && row.visible)) {
    draft = normalizeLayout(layout); reveal = {key,target}; draw(true); app.querySelector("#wb-drawer-title")?.focus(); return;
  }
  if (key === "user" || key === "tools") {
    view.filters.anatomyCategory = key === "tools" ? "tool" : "user"; view.filters.anatomyPage = 0;
    view.filters.anatomyView = "tree"; view.filters.anatomySearch = "";
  }
  if (key === "files") { view.filters.fileKind = ""; view.filters.fileSearch = ""; view.filters.filePage = 0; }
  if (key === "commands") { view.filters.commandStatus = ""; view.filters.commandSearch = ""; view.filters.commandPage = 0; }
  draw(true); focusModule(target); saveSoon();
}
function closeDrawer() {
  if (prompt) {prompt=null; draw(true); return;}
  if (draft) {draft=null; reveal=null; draw(true); app.querySelector('[data-action="layout"]')?.focus(); return;}
  delete view.filters.drawer;
  draw(true); saveSoon();
  app.querySelector('[data-action="history"]')?.focus();
}

app.addEventListener("click", async event => {
  const element = event.target.closest("[data-action]");
  if (!element || element.closest(".wb-analytics-mount")) return;
  const {action,value,target,filterKey} = element.dataset;
  switch(action) {
    case "navigate": await navigate(value); break;
    case 'about': case 'connection':
      try {
        if (snapshot.expanded === false) { await invokeAction('expand',{route:'settings',state:transferable()});await poll(); }
        await navigate('settings');
        releaseSettings.pick(action==='about'?'updates':'local');
      } catch {inform('unavailable');}
      break;
    case "layout": draft=normalizeLayout(layout); draw(true); app.querySelector("#wb-drawer-title")?.focus(); break;
    case "history": view.filters.drawer="history"; draw(true); app.querySelector("#wb-drawer-title")?.focus(); saveSoon(); break;
    case "open-event": view.filters.drawer="event"; view.filters.eventKey=value; draw(true); app.querySelector("#wb-drawer-title")?.focus(); saveSoon(); break;
    case "select-turn": view.selectedTurn=value; draw(true); saveSoon(); break;
    case "latest": view.filters.historyPage=0; view.selectedTurn=null; draw(true); saveSoon(); break;
    case "close-drawer": closeDrawer(); break;
    case "choice": case "page": view.filters[filterKey]=action === "page" ? Number(value) : value; draw(true); saveSoon(); break;
    case "clear-commands": view.filters.commandStatus=""; view.filters.commandSearch=""; view.filters.commandPage=0; draw(true); saveSoon(); break;
    case "preset": if(draft){draft=selectLayout(draft,value);draw(true);} break;
    case "reset": if(draft){draft={...draft,active:"overview",order:builtinLayout()};draw(true);} break;
    case "move-module": if(draft){ draft.order=moveItem(draft.order,value,target); draw(true); } break;
    case "move-personal": if(draft){ draft=withPreset(draft,{action:"move",id:value,target}); draw(true); } break;
    case "ask-create": case "ask-rename": case "ask-overwrite": case "ask-delete": prompt={kind:action.slice(4),id:value}; draw(true); break;
    case "cancel-prompt": prompt=null; draw(true); break;
    case "apply-layout": if(draft) await saveLayout(draft); break;
    case "reveal": {
      const requested = reveal;
      if (requested && await saveLayout({...layout,order:layout.order.map(item => item.id === requested.target ? {...item,visible:true} : item)})) jump(requested.key,requested.target);
      break;
    }
    case "jump": jump(value,target); break;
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
app.addEventListener("keydown",event => {
  if(prompt || !(draft || view.filters.drawer)) return;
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
  if(!native) return;
  if(pending){requestAgain=true;return;}
  pending=true;
  const currentEpoch = snapshotEpoch;
  try {
    const latest = await native("gate_m3_snapshot");
    if(currentEpoch !== snapshotEpoch){requestAgain=true;return;}
    if(!latest || typeof latest !== "object") return;
    const oldGeneration = scope().bindingGeneration;
    const newGeneration = latest.scope?.bindingGeneration;
    const moved = oldGeneration != null && newGeneration != null && oldGeneration !== newGeneration;
    snapshot=latest; loading=false;
    if(!initialized) {
      view = adoptedState(latest.viewState);
      layout = normalizeLayout(latest.workbenchLayout);
      route = routeId(latest.route);
      initialized = true;
      routeChanged(route,latest.route);
      app.querySelector(".wb-scroll").scrollTop = view.scroll[route] ?? 0;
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
  } catch { loading=false;draw(); }
  finally {
    pending=false;
    if(requestAgain){requestAgain=false;queueMicrotask(poll);}
  }
}
window.addEventListener("ccv-binding-invalidated", event => {
  if(typeof event.detail !== "number" || event.detail < (scope().bindingGeneration ?? 0)) return;
  snapshotEpoch++;
  snapshot = {...snapshot,scope:{...scope(),bound:false,status:"stale",bindingGeneration:event.detail},identity:{status:"unknown"},diagnostics:null};
  draw(false);void poll();
});
window.addEventListener("ccv-m3-opened",()=>{ initialized=false;void poll(); });
media.addEventListener("change",setTheme);
draw();
void poll();
if(native) setInterval(()=> { if(!document.hidden) void poll(); },350);

