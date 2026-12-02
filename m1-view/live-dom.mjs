function nodeKey(node) {
  if (node.nodeType !== 1) return null;
  const tree = node.getAttribute('data-tree-key');
  return node.getAttribute('data-key') ?? (node.id || null) ?? node.getAttribute('data-focus') ?? (tree ? `tree-${tree}` : null);
}

const compatible = (node, next) => node.nodeType === next.nodeType && node.nodeName === next.nodeName;

function patchNode(node, next) {
  if (node.nodeType !== 1) {
    if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue;
    return;
  }
  if (node.hasAttribute('data-release-settings') || node.hasAttribute('data-live-mount')) return;
  for (const { name } of [...node.attributes]) {
    if (name === 'open' && ['details','dialog'].includes(node.localName)) continue;
    if (!next.hasAttribute(name)) node.removeAttribute(name);
  }
  for (const {name, value} of next.attributes) {
    if (name === 'open' && ['details','dialog'].includes(node.localName)) continue;
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }
  // The Windows selection popup lives on this node until the user closes it.
  if (node.localName === 'select' && node === node.ownerDocument.activeElement) return;
  patchChildren(node, next);
  if (node.localName === 'select' && node.value !== next.value) node.value = next.value;
  if (node.localName === 'input' && node !== node.ownerDocument.activeElement) {
    if (['checkbox','radio'].includes(node.type) && node.checked !== next.checked) node.checked = next.checked;
    else if (next.hasAttribute('value') && node.value !== next.value) node.value = next.value;
  }
}

export function patchChildren(parent, staged) {
  const previous = [...parent.childNodes];
  const keyed = new Map(previous.flatMap(node => nodeKey(node) === null ? [] : [[nodeKey(node), node]]));
  const kept = new Set();
  let cursor = parent.firstChild;
  for (const wanted of staged.childNodes) {
    const key = nodeKey(wanted);
    const candidate = key === null ? (cursor && nodeKey(cursor) === null ? cursor : null) : keyed.get(key);
    let existing;
    if (candidate && !kept.has(candidate) && compatible(candidate, wanted)) {
      existing = candidate;
      if (existing !== cursor) parent.insertBefore(existing, cursor);
      patchNode(existing, wanted);
    } else {
      existing = wanted.cloneNode(true);
      parent.insertBefore(existing, cursor);
    }
    kept.add(existing);
    cursor = existing.nextSibling;
  }
  for (const node of previous) if (!kept.has(node)) node.remove();
}

export function surfaceVisible(document = window.document) {
  return !document.hidden && document.defaultView?.CCV_SURFACE_VISIBLE !== false;
}

export function pollVisibleSurface(work, milliseconds, { document = window.document, onHide } = {}) {
  const view = document.defaultView;
  let timer;
  const clear = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const visibilityChanged = () => {
    if (!surfaceVisible(document)) {
      if (timer !== undefined) {
        clear();
        onHide?.();
      }
      return;
    }
    if (timer !== undefined) return;
    timer = setInterval(() => { if (surfaceVisible(document)) void work(); }, milliseconds);
    void work();
  };
  document.addEventListener("visibilitychange", visibilityChanged);
  view.addEventListener("ccv-surface-visibility", visibilityChanged);
  visibilityChanged();
  return () => {
    clear();
    document.removeEventListener("visibilitychange", visibilityChanged);
    view.removeEventListener("ccv-surface-visibility", visibilityChanged);
  };
}

export function rememberSurfaceView(invoke, capture) {
  let last;
  let timer;
  const flush = () => {
    clearTimeout(timer);
    const record = capture();
    if (!record) return;
    const key = JSON.stringify(record);
    if (last === key) return;
    last = key;
    void invoke("gate_surface_state", record).catch(() => {
      if (last === key) last = undefined;
    });
  };
  return {
    flush,
    changed() {
      clearTimeout(timer);
      timer = setTimeout(flush, 125);
    },
    load: () => invoke("gate_surface_state").catch(() => null),
  };
}
