import * as surfaces from "./surfaces.mjs";
import { pollVisibleSurface, surfaceVisible } from "./live-dom.mjs";

const root = document.querySelector("#surface");
const config = window.CCV_GATE || { surface: "panel" };
const { createPanel } = config.surface === "panel" ? await import("./panel.mjs") : {};
const external = window.__TAURI__?.core?.invoke;
const bridge = external || window.CCV_PREVIEW?.invoke;
const preference = matchMedia("(prefers-color-scheme: dark)");
let settings = { theme: "system", locale: "zh-CN", barMode: "complete", orbVisible: true, quotaPeriod: "auto", usageView: "tokens" };
let snapshot = {};
let minimum = 0;
let revision = 0;
let panelRoute;
let visibleMenu = false;
let controller;
let panelController;
let panelRoot;
let pending = false;
let repoll = false;
let restoredPanel;

const api = {
  t: key => surfaces.t?.(key, settings.locale) ?? surfaces.labels?.[settings.locale]?.[key] ?? key,
  locale: () => settings.locale,
  prefs: () => settings,
  icon: surfaces.icon,
  rememberView: Boolean(bridge && config.surface === "panel" && config.windowAlias !== "standalone"),
  invoke: async (name, args) => {
    if (!bridge) throw new Error("viewer-not-connected");
    return bridge(name, args);
  },
  action: (action, event) => api.invoke("gate_action", { action, x: event?.clientX ?? null, y: event?.clientY ?? null }),
  setPrefs: async patch => {
    settings = await api.invoke("gate_preferences", { patch });
    paint();
    return settings;
  },
  navigate: async route => {
    await api.invoke("gate_navigate", { route });
    if (config.surface === "panel") {
      revision++;
      snapshot = { ...snapshot, route };
      paint();
    }
  }
};

function theme() {
  document.documentElement.lang = settings.locale;
  document.documentElement.dataset.reducedMotion = String(snapshot.reducedMotion === true);
  document.documentElement.dataset.theme = settings.theme === "system"
    ? snapshot.hostTheme || (preference.matches ? "dark" : "light")
    : settings.theme;
}

function paint() {
  theme();
  if (config.surface === "panel") {
    const route = snapshot.route || "context";
    const nextMenu = route === "more" || route === "orb-menu";
    if (!controller || nextMenu !== visibleMenu || (nextMenu && panelRoute !== route)) {
      let controllerRoot;
      if (nextMenu) {
        controllerRoot = document.createElement("div");
        controller = surfaces.createQuickMenu(controllerRoot, api, route);
      } else {
        if (!panelController) {
          panelRoot = document.createElement("div");
          panelController = createPanel(panelRoot, api);
        }
        controllerRoot = panelRoot;
        controller = panelController;
      }
      controllerRoot.classList.add("daily-stage");
      root.replaceChildren(controllerRoot);
      visibleMenu = nextMenu;
      panelRoute = null;
    }
    if (panelRoute !== route) {
      panelRoute = route;
      controller.navigate?.(route);
    }
  }
  controller?.update(snapshot);
}

async function poll() {
  if (!surfaceVisible() || pending) return;
  pending = true;
  const at = revision;
  try {
    const view = api.rememberView ? (restoredPanel ??= api.invoke("gate_surface_state").catch(() => null)) : null;
    const [next, remembered] = await Promise.all([api.invoke("gate_snapshot"), view]);
    const generation = next.identity?.bindingGeneration ?? next.bindingGeneration ?? 0;
    if (!surfaceVisible() || at !== revision || generation < minimum) return;
    minimum = generation;
    snapshot = {...next, remembered};
    if (next.preferences) settings = next.preferences;
    paint();
  } catch { /* Retain native action controls when the bridge is still starting. */ }
  finally {
    pending = false;
    if (repoll) { repoll = false; queueMicrotask(poll); }
  }
}

root.dataset.surface = config.surface;
if (config.surface === "bar") controller = surfaces.createBar(root, api);
if (config.surface === "orb") controller = surfaces.createOrb(root, api);
preference.addEventListener("change", theme);
window.addEventListener("ccv-binding-invalidated", event => {
  // A verified snapshot can cross the native notification for the same generation.
  if (typeof event.detail !== "number" || event.detail <= minimum) return;
  minimum = event.detail;
  revision++;
  snapshot = { ...snapshot, identity: { status: "unknown", reason: "identity-verification-pending", bindingGeneration: minimum } };
  if (surfaceVisible()) paint();
  if (bridge && surfaceVisible()) {
    if (pending) repoll = true;
    else void poll();
  }
});
window.addEventListener("ccv-panel-opened", async () => {
  if (config.surface !== "panel") return;
  await poll();
  controller?.focus?.();
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (controller?.closeTransient?.()) return;
  if (config.surface === "panel") void api.action("close-panel").catch(() => {});
});
paint();
if (bridge) {
  const ready = api.action("ready").catch(() => {});
  pollVisibleSurface(async () => { await ready; await poll(); }, 200, {
    onHide: () => panelController?.suspend?.(),
  });
}
