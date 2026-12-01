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
