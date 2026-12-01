"use strict";

const config = window.CCV_GATE || {};
const surface = document.getElementById("surface");
const kind = config.surface || "panel";
const native = window.__TAURI__?.core?.invoke;
const number = new Intl.NumberFormat("zh-CN");
let polling = false;
let frameReporter = true;
let lastFrame = "";
let lastFrameTime = 0;
let expanded = false;
let minimumGeneration = 0;
let clientEpoch = 0;

function action(name, event) {
  return native?.("gate_action", {
    action: name,
    x: event ? event.clientX : null,
    y: event ? event.clientY : null
  });
}

function useAction(name, event) {
  return Promise.resolve(action(name, event)).catch(() => {});
}

function text(id, value) {
  const element = document.getElementById(id);
  if (element && element.textContent !== value) element.textContent = value;
}

function wireButton(id, handler) {
  document.getElementById(id)?.addEventListener("click", handler);
}

function mount() {
  surface.className = kind;
  if (kind === "bar") {
    surface.innerHTML = '<button id="open" type="button" aria-label="打开门禁面板"><span id="short">会话未知</span></button><button id="stop" type="button" aria-label="退出 Viewer">×</button>';
    wireButton("open", () => useAction("open-panel"));
    wireButton("stop", () => useAction("exit"));
  } else if (kind === "orb") {
    surface.innerHTML = '<button class="center" id="orb" type="button" aria-controls="petals" aria-expanded="false" aria-label="展开圆球">◌</button><div id="petals" hidden></div>';
    const petals = document.getElementById("petals");
    const names = ["当前会话", "额度看板", "Token 用量", "速度对比", "实时请求", "命令行"];
    names.forEach((name, index) => {
      const angle = (index * 60 - 90) * Math.PI / 180;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "petal";
      button.style.setProperty("--x", (39 * Math.cos(angle)).toFixed(2) + "px");
      button.style.setProperty("--y", (39 * Math.sin(angle)).toFixed(2) + "px");
      button.title = name;
      button.setAttribute("aria-label", name);
      button.textContent = String(index + 1);
      button.addEventListener("click", async () => { await toggleOrb(); await useAction("open-panel"); });
      petals.append(button);
    });
    installDrag();
  } else {
    surface.innerHTML = '<header><h1 id="panel-title" tabindex="-1">HostGate</h1><button id="close" type="button" aria-label="关闭面板">×</button></header>'+
      '<p id="label">会话未知</p><dl><dt>线程范围</dt><dd id="alias">—</dd><dt>最近上下文</dt><dd id="context">—</dd><dt>输入／缓存／输出</dt><dd id="tokens">—</dd><dt>采样</dt><dd id="sample">—</dd><dt>原生定位</dt><dd id="geometry">—</dd></dl>'+
      '<form id="pin"><label for="deep-link">粘贴会话深链</label><input id="deep-link" type="text" autocomplete="off" spellcheck="false" placeholder="codex://threads/…"><div class="buttons"><button type="submit">固定会话</button><button id="unpin" type="button">恢复自动</button></div></form>'+
      '<p id="feedback" role="status"></p>';
    wireButton("close", () => useAction("close-panel"));
    wireButton("unpin", async () => {
      clientEpoch++;
      clear();
      try { await native("gate_unpin"); text("feedback", "已恢复自动跟随"); }
      catch { text("feedback", "暂时无法解除固定"); }
    });
    document.getElementById("pin").addEventListener("submit", async event => {
      event.preventDefault();
      const field = document.getElementById("deep-link");
      clientEpoch++;
      clear();
      try {
        await native("gate_pin", { link: field.value.trim() });
        field.value = "";
        text("feedback", "正在核对已授权记录");
        clear();
      } catch {
        text("feedback", "深链无效或当前数据来源不可用");
        field.focus();
      }
    });
  }
}

async function toggleOrb() {
  await useAction("toggle-orb");
  expanded = !expanded;
  const orb = document.getElementById("orb");
  orb.setAttribute("aria-expanded", String(expanded));
  orb.textContent = expanded ? "×" : "◌";
  document.getElementById("petals").hidden = !expanded;
}

function installDrag() {
  const orb = document.getElementById("orb");
  let start = null;
  let dragged = false;
  let suppressClick = false;
  orb.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    start = { x: event.clientX, y: event.clientY, id: event.pointerId };
    dragged = false;
    orb.setPointerCapture(event.pointerId);
  });
  orb.addEventListener("pointermove", event => {
    if (!start || event.pointerId !== start.id) return;
    if (!dragged && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) {
      dragged = true;
      useAction("drag-start", event);
    } else if (dragged) {
      useAction("drag-move", event);
    }
  });
  function finish(event) {
    if (start && dragged) {
      useAction("drag-end", event);
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 180);
    }
    start = null;
  }
  orb.addEventListener("pointerup", finish);
  orb.addEventListener("pointercancel", finish);
  orb.addEventListener("click", () => { if (!suppressClick) toggleOrb(); });
}

function usageValue(value) {
  return Number.isSafeInteger(value) && value >= 0 ? number.format(value) : "—";
}

function clear() {
  text("short", "会话未知");
  text("label", "会话未知");
  text("alias", "—");
  text("context", "—");
  text("tokens", "—");
  text("sample", "—");
}

function commit(snapshot) {
  const identity = snapshot.identity || {};
  const generation = identity.bindingGeneration || snapshot.generation || 0;
  if (generation < minimumGeneration) return;
  minimumGeneration = generation;
  const acknowledged = ["bound", "pinned"].includes(identity.status);
  const usage = acknowledged ? identity.usage : null;
  const completion = acknowledged && snapshot.evidenceMode ? identity.completionEvidence : null;
  const context = usageValue(usage?.contextTokens);
  const limit = usageValue(usage?.contextWindow);
  const textStatus = identity.status === "pinned" ? "已固定会话" : acknowledged ? "会话已确认" : "会话未知";

  text("short", usage ? context+" / "+limit : textStatus);
  text("label", textStatus);
  text("alias", acknowledged ? (identity.evidenceAlias || "当前授权会话") : "—");
  text("context", usage ? context+" / "+limit+" Token" : "—");
  text("tokens", usage ? [usage.inputTokens, usage.cachedInputTokens, usage.outputTokens].map(usageValue).join(" / ") : "—");
  text("sample", usage?.sampledAt || "—");
  text("geometry", Number.isFinite(snapshot.dpi) ? snapshot.dpi+" DPI · "+Number(snapshot.maxAnchorErrorDip || 0).toFixed(2)+" DIP" : "—");

  reportFrame({
    status: acknowledged ? identity.status : "unknown",
    bindingGeneration: generation,
    evidenceAlias: acknowledged ? (identity.evidenceAlias || null) : null,
    reason: acknowledged ? null : (identity.reason || "identity-unconfirmed"),
    hasUsage: kind !== "orb" && usage != null && Number.isSafeInteger(usage.contextTokens),
    assistantCompletedAt: completion?.assistantCompletedAt ?? null,
    assistantLineObservedUnixMs: completion?.assistantLineObservedUnixMs ?? null,
    assistantCompletionCount: completion?.assistantCompletionCount ?? null,
    liveCheckReply: completion?.liveCheckReply === true,
    usageSampledAt: snapshot.evidenceMode ? usage?.sampledAt ?? null : null,
    visibleContextTokens: snapshot.evidenceMode && kind !== "orb" ? usage?.contextTokens ?? null : null,
    visibleContextWindow: snapshot.evidenceMode && kind !== "orb" ? usage?.contextWindow ?? null : null
  }, [usage?.contextTokens, usage?.contextWindow, usage?.sampledAt, snapshot.surfaceVisible],
  snapshot.evidenceMode && snapshot.surfaceVisible);
}

function reportFrame(frame, reading = [], visibleEvidence = false) {
  const signature = JSON.stringify([frame, ...reading]);
  const heartbeat = signature === lastFrame;
  const now = Date.now();
  if (frameReporter && (!heartbeat || visibleEvidence && now - lastFrameTime >= 250)) {
    lastFrame = signature;
    lastFrameTime = now;
    requestAnimationFrame(() => {
      if (lastFrame === signature) {
        native("gate_rendered", { ...frame, heartbeat }).catch(() => { frameReporter = false; });
      }
    });
  }
}

async function poll() {
  if (polling) return;
  polling = true;
  const epoch = clientEpoch;
  try {
    const snapshot = await native("gate_snapshot");
    if (clientEpoch === epoch) commit(snapshot);
  }
  catch { clear(); }
  finally { polling = false; }
}

mount();
if (native) {
  window.addEventListener("ccv-panel-opened", () => {
    if (kind !== "panel") return;
    const title = document.getElementById("panel-title");
    title?.focus({ preventScroll: true });
    if (document.activeElement === title) useAction("panel-focused");
  });
  window.addEventListener("ccv-binding-invalidated", event => {
    if (!Number.isSafeInteger(event.detail) || event.detail < minimumGeneration) return;
    minimumGeneration = event.detail;
    clientEpoch++;
    clear();
    reportFrame({ status: "unknown", bindingGeneration: minimumGeneration, evidenceAlias: null, reason: "binding-invalidated", hasUsage: false });
  });
  document.addEventListener("keydown", event => {
    if (kind === "panel" && event.key === "Tab" && !event.shiftKey &&
        [document.body, document.getElementById("panel-title")].includes(document.activeElement)) {
      event.preventDefault();
      document.getElementById("close")?.focus();
      return;
    }
    if (event.key !== "Escape") return;
    if (kind === "panel") useAction("close-panel");
    if (kind === "orb" && expanded) toggleOrb();
  });
  useAction("ready").then(poll);
  setInterval(poll, 130);
}
