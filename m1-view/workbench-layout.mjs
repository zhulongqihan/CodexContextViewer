export const modules = [
  ["overview",3],["usage",1],["efficiency",2],["trend",3],["anatomy",3],["trace",3],
  ["changes",1],["files",2],["commands",3],["agents",2],["technical",1],["request-cost",3],
];

const definitions = {
  overview: modules.slice(0,11).map(([id]) => id),
  compact: ["overview","usage","efficiency","changes"],
  debug: ["changes","trend","trace","anatomy","files","commands","technical","overview"],
  "speed-cost": ["efficiency","usage","request-cost","trend","overview"],
  collaboration: ["agents","trace","files","commands","changes","overview"],
};

export const builtins = Object.keys(definitions);
const spans = new Map(modules);
const idPattern = /^p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cloneRows = rows => rows.map(row => ({...row}));

export function builtinLayout(id = "overview") {
  const enabled = definitions[id] ?? definitions.overview;
  return [...enabled, ...modules.map(([id]) => id).filter(id => !enabled.includes(id))].map(id => ({
    id, visible: enabled.includes(id), span: spans.get(id),
  }));
}

export function normalizeLayout(payload) {
  const order = rows => {
    if (!Array.isArray(rows) || rows.length !== modules.length) return null;
    const seen = new Set();
    const safe = rows.filter(row => row && spans.has(row.id) && !seen.has(row.id) && seen.add(row.id)
      && typeof row.visible === "boolean" && [1,2,3].includes(row.span));
    return safe.length === modules.length ? safe.map(({id,visible,span}) => ({id,visible,span})) : null;
  };
  const personal = Array.isArray(payload?.personal) ? payload.personal.slice(0,16).flatMap(preset => {
    const valid = order(preset?.order);
    return valid && idPattern.test(preset.id) && typeof preset.name === "string" && preset.name.trim() ? [{id:preset.id,name:[...preset.name.trim()].slice(0,36).join(""),order:valid}] : [];
  }).filter((item,index,list) => list.findIndex(value => value.id === item.id) === index) : [];
  const active = builtins.includes(payload?.active) || personal.some(item => item.id === payload?.active) ? payload.active : "overview";
  return { active, order: order(payload?.order) ?? cloneRows(personal.find(item => item.id === active)?.order ?? builtinLayout(active)), personal };
}

export function selectLayout(layout, id) {
  if (builtins.includes(id)) return {...layout, active:id, order:builtinLayout(id)};
  const preset = layout.personal.find(item => item.id === id);
  return preset ? {...layout,active:id,order:cloneRows(preset.order)} : layout;
}

export function moveItem(rows, source, target) {
  const from = rows.findIndex(row => row.id === source);
  const to = rows.findIndex(row => row.id === target);
  if (from < 0 || to < 0 || from === to) return rows;
  const updated = [...rows];
  updated.splice(to, 0, updated.splice(from,1)[0]);
  return updated;
}

export function withPreset(layout, { action, id, name, target }) {
  const existing = layout.personal.find(item => item.id === id);
  if (action === "create") {
    if (!idPattern.test(id) || existing || layout.personal.length >= 16 || !name?.trim()) return layout;
    return {...layout,active:id,personal:[...layout.personal,{id,name:name.trim(),order:cloneRows(layout.order)}]};
  }
  if (!existing) return layout;
  if (action === "move") return {...layout,personal:moveItem(layout.personal,id,target)};
  if (action === "delete") {
    const next = {...layout,personal:layout.personal.filter(item => item.id !== id)};
    return layout.active === id ? selectLayout(next,"overview") : next;
  }
  if (action === "rename" && name?.trim()) return {...layout,personal:layout.personal.map(item => item.id === id ? {...item,name:name.trim()} : item)};
  if (action === "overwrite") return {...layout,active:id,personal:layout.personal.map(item => item.id === id ? {...item,order:cloneRows(layout.order)} : item)};
  return layout;
}
