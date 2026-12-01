import {rolloutKey, rolloutLabel, tr} from "./workbench-labels.mjs";
import {icon} from "./surfaces.mjs";
import {requestSelection} from "./panel.mjs";

export const pills = [
  ["user","countsUser","anatomy"], ["files","countsFiles","files"], ["tools","countsTools","anatomy"],
  ["commands","countsCommands","commands"], ["changes","countsChanges","changes"], ["agents","countsAgents","agents"],
];
export const escape = value => String(value ?? "").replace(/[&<>"']/g, part => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[part]);
const array = value => Array.isArray(value) ? value : [];
const number = value => typeof value === "number" && Number.isFinite(value);
const total = (rows, prop) => {
  const known = rows.map(row => row?.[prop]).filter(number);
  return known.length ? known.reduce((a,b) => a + b,0) : null;
};
const uuid = /^[a-zA-Z0-9_-]{1,90}$/;
const turnOf = event => event?.turn ?? event?.turnId;
const itemKey = event => String(event?.sequence ?? event?.id ?? "");
export function formatters(locale) {
  const quantities = new Intl.NumberFormat(locale,{maximumFractionDigits:1});
  const decimals = new Intl.NumberFormat(locale,{maximumFractionDigits:2});
  const rates = new Intl.NumberFormat(locale,{style:"currency",currency:"USD",maximumFractionDigits:6});
  const date = new Intl.DateTimeFormat(locale,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"});
  return {
    num: value => number(value) ? quantities.format(value) : "—",
    money: value => number(value) ? rates.format(value) : "—",
    pct: value => number(value) ? "" + decimals.format(value) + "%" : "—",
    ms: value => number(value) ? decimals.format(value >= 1000 ? value / 1000 : value) + (value >= 1000 ? " s" : " ms") : "—",
    rate: value => number(value) ? decimals.format(value) + " Token/s" : "—",
    time: value => {
      const at = number(value) ? new Date(value * (value < 1e11 ? 1000 : 1)) : new Date(value ?? "invalid");
      return Number.isFinite(+at) ? date.format(at) : "—";
    },
  };
}
const usageFor = snapshot => snapshot.identity?.usage ?? snapshot.usage ?? {};
const activityFor = snapshot => snapshot.identity?.activity ?? snapshot.activity ?? {};
const diagFor = snapshot => snapshot.diagnostics ?? snapshot.identity?.diagnostics ?? {};

const categoryName = rolloutLabel;
const eventLabel = (row,t) => row.tool && row.label === row.tool ? row.tool : rolloutLabel(row.label ?? row.category,t);
function outputRows(rows, names, render, t) {
  if (!rows.length) return `<p class="wb-empty">${escape(t("noMatch"))}</p>`;
  return `<div class="wb-table-wrap"><table><thead><tr>${names.map(name => `<th scope="col">${escape(t(name))}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${render(row).map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function select(t,key,filter,choices,chosen) {
  return `<label><span>${escape(t(key))}</span><select data-filter="${escape(filter)}">${choices.map(([id,label]) => `<option value="${escape(id)}"${String(id) === String(chosen) ? " selected" : ""}>${escape(label)}</option>`).join("")}</select></label>`;
}
function search(t,key,filter,value) {
  return `<label><span>${escape(t(key))}</span><input type="search" data-filter="${escape(filter)}" value="${escape(value)}"></label>`;
}
function choice(t, filter, values, selected) {
  return `<div class="wb-segments" role="group" aria-label="${escape(t("grouping"))}">${values.map(([id,label]) =>
    `<button type="button" data-action="choice" data-filter-key="${escape(filter)}" data-value="${escape(id)}" aria-pressed="${selected === id}">${escape(t(label))}</button>`).join("")}</div>`;
}
function eventButton(t,row) {
  const key = itemKey(row);
  return key && uuid.test(key) ? `<button class="wb-inline" type="button" data-action="open-event" data-value="${escape(key)}">${escape(t("showDetails"))}</button>` : "—";
}
function qmatch(query, ...parts) {
  const needle = String(query ?? "").trim().toLocaleLowerCase();
  return !needle || parts.some(part => String(part ?? "").toLocaleLowerCase().includes(needle));
}
function definition(t, entries) {
  return `<dl class="wb-definitions">${entries.map(([key,value]) => `<div><dt>${escape(t(key))}</dt><dd>${escape(value ?? "—")}</dd></div>`).join("")}</dl>`;
}
function metrics(t, entries) {
  return `<dl class="wb-metrics">${entries.map(([key,value]) => `<div><dt>${escape(t(key))}</dt><dd>${escape(value ?? "—")}</dd></div>`).join("")}</dl>`;
}
function pagination(t,name,size,length,chosen=0) {
  const max = Math.max(0,Math.ceil(length / size) - 1);
  const page = Math.min(max,Math.max(0,Number.isInteger(chosen) ? chosen : 0));
  return {from:page * size, controls:max ? `<nav class="wb-pager" aria-label="${escape(t("page"))}"><button type="button" data-action="page" data-filter-key="${name}" data-value="${page-1}" ${page === 0 ? "disabled" : ""}>${escape(t("previous"))}</button><span>${page+1} / ${max+1}</span><button type="button" data-action="page" data-filter-key="${name}" data-value="${page+1}" ${page === max ? "disabled" : ""}>${escape(t("next"))}</button></nav>` : ""};
}

function overview(snapshot, d, u, t, f) {
  const consumed = u.contextTokens;
  const limit = u.contextWindow;
  const hasRatio = number(consumed) && number(limit) && limit > 0;
  return `<div class="wb-overview-summary"><div class="wb-headline-metric"><span>${escape(t("consumed"))}</span><strong>${f.num(consumed)}</strong><span> / ${f.num(limit)} Token${hasRatio ? " · " + f.pct(consumed / limit * 100) : ""}</span>
    ${hasRatio ? `<progress value="${Math.min(consumed,limit)}" max="${limit}" aria-label="${escape(t("consumed"))}"></progress>` : ""}</div>
    ${metrics(t,[["available",hasRatio ? f.num(Math.max(0,limit-consumed)) : "—"],["total",f.num(u.totalTokens)],["sampling",f.time(u.sampledAt ?? snapshot.sampledAt)]])}</div>
    <div class="wb-pills">${pills.map(([key,label,target]) =>
      `<button class="wb-pill" data-action="jump" data-value="${key}" data-target="${target}" type="button"><span>${escape(t(label))}</span><strong>${f.num(d.counts?.[key])}</strong></button>`).join("")}</div>`;
}

function efficiency(a,t,f) {
  const s = a.speed ?? {};
  const names = {"client-observed-turn":"observedRate","logged-turn-duration":"reportedTiming","reported-rate":"reportedRate"};
  const latest = s.basis && names[s.basis] ? t(names[s.basis]) : t("unknown");
  return metrics(t,[["duration",f.ms(s.latencyMs)],["ttft",f.ms(s.timeToFirstTokenMs)],["throughput",f.rate(s.tokensPerSecond)]])
    + definition(t,[["basis",latest],["sampleCount",Array.isArray(a.speedSamples) ? f.num(a.speedSamples.length) : "—"]]);
}

function pointsMarkup(values, {t,f, timeOverlay}) {
  if (values.length < 2) return `<p class="wb-empty">${escape(t("noRows"))}</p>`;
  const upper = Math.max(1,...values.map(row => row.value));
  const lower = Math.min(0,...values.map(row => row.value));
  const width = 560, height = 140, left = 64, right = 15, top = 13, bottom = 25;
  const x = index => left + index / (values.length - 1) * (width - left - right);
  const y = value => top + (1 - (value-lower)/(upper-lower)) * (height-top-bottom);
  const maxTime = Math.max(1,...values.map(row => row.duration ?? 0));
  const points = values.map((row,index) => `${x(index)},${y(row.value)}`).join(" ");
  const yLabels = [upper,lower+(upper-lower)/2,lower];
  return `<figure class="wb-trend"><svg role="img" viewBox="0 0 ${width} ${height}" aria-label="${escape(t("trend"))}">${yLabels.map(v =>
    `<line class="wb-gridline" x1="${left}" x2="${width-right}" y1="${y(v)}" y2="${y(v)}"></line><text x="${left-7}" y="${y(v)+4}" text-anchor="end">${f.num(v)}</text>`).join("")}
    ${timeOverlay ? values.map((row,i) => number(row.duration) ? `<line class="wb-duration-line" x1="${x(i)}" x2="${x(i)}" y1="${height-bottom}" y2="${height-bottom-(height-top-bottom)*row.duration/maxTime}"><title>${escape(t("duration"))} ${f.ms(row.duration)}</title></line>` : "").join("") : ""}
    ${values.map((row,i) => row.compaction ? `<line class="wb-compaction-line" x1="${x(i)}" x2="${x(i)}" y1="${top}" y2="${height-bottom}"><title>${escape(t("compaction"))}</title></line>` : "").join("")}
    <polyline class="wb-trend-line" points="${points}"></polyline>
    ${values.map((row,i) => `<circle class="wb-trend-point" cx="${x(i)}" cy="${y(row.value)}" r="3"><title>${escape(f.time(row.at))} · ${f.num(row.value)} Token</title></circle>`).join("")}
    <text x="${left}" y="${height-5}">${escape(f.time(values[0].at))}</text><text text-anchor="end" x="${width-right}" y="${height-5}">${escape(f.time(values.at(-1).at))}</text></svg>
    ${timeOverlay || values.some(row => row.compaction) ? `<figcaption>${timeOverlay ? escape(t("durationOverlay")) : ""}${timeOverlay && values.some(row => row.compaction) ? " · " : ""}${values.some(row => row.compaction) ? escape(t("compaction")) : ""}</figcaption>` : ""}</figure>`;
}

function trend(d,a,filters,t,f) {
  const grouped = filters.trendGroup === "turn";
  const trail = array(d.trend);
  const turnData = new Map(array(d.turns).map(row => [String(turnOf(row)),row]));
  const distinct = new Map();
  for (const point of trail) {
    const key = String(turnOf(point));
    distinct.set(key,{...point,compaction:Boolean(point.compaction || distinct.get(key)?.compaction)});
  }
  const rows = (grouped ? [...distinct.values()] : trail).slice(-72);
  const speed = new Map(array(a.speedSamples).map(row => [String(turnOf(row)),row]));
  const showDelta = filters.trendMetric === "delta";
  const values = rows.flatMap((row,index) => {
    const value = showDelta ? row.deltaTokens ?? (number(row.contextTokens) && number(rows[index-1]?.contextTokens) ? row.contextTokens-rows[index-1].contextTokens : null) : row.contextTokens;
    return number(value) ? [{...row,value,duration:row.latencyMs ?? turnData.get(String(turnOf(row)))?.durationMs ?? speed.get(String(turnOf(row)))?.latencyMs}] : [];
  });
  return `<div class="wb-filters">${choice(t,"trendMetric",[["total","absolute"],["delta","change"]],showDelta ? "delta" : "total")}
    ${choice(t,"trendGroup",[["step","step"],["turn","turn"]],grouped ? "turn" : "step")}
    <label class="wb-check"><input type="checkbox" data-filter="trendTiming" ${filters.trendTiming ? "checked" : ""}>${escape(t("durationOverlay"))}</label></div>
    ${pointsMarkup(values,{t,f,timeOverlay:filters.trendTiming})}`;
}

function anatomy(d,filters,t,f) {
  const context = d.context ?? {};
  const catalog = array(context.categories);
  const allEntries = array(context.entries);
  const selected = filters.anatomyCategory ?? "";
  const matchesCategory = category => !selected || rolloutKey(category) === rolloutKey(selected);
  const filtered = allEntries.filter(row => matchesCategory(row.category)
    && qmatch(filters.anatomySearch,eventLabel(row,t),categoryName(row.category,t),row.sequence,turnOf(row)));
  if (filters.anatomySort === "size") filtered.sort((left,right) => (right.estimatedTokens ?? -1) - (left.estimatedTokens ?? -1));
  else filtered.sort((left,right) => (left.sequence ?? 0) - (right.sequence ?? 0));
  const tree = filters.anatomyView !== "slices";
  const byCategory = filtered.reduce((result,row) => result.set(row.category,[...(result.get(row.category) ?? []),row]),new Map());
  const entries = rows => outputRows(rows,["row","turn","estimated","details"],row =>
    [escape(eventLabel(row,t)),f.num(turnOf(row)),f.num(row.estimatedTokens),eventButton(t,row)],t);
  const page = pagination(t,"anatomyPage",12,filtered.length,filters.anatomyPage);
  const categoryRows = catalog.filter(row => byCategory.has(row.category) || (!filters.anatomySearch && !filters.anatomyCategory));
  const options = [...new Set(catalog.map(row => rolloutKey(row.category)))];
  if (selected && !options.includes(rolloutKey(selected))) options.push(rolloutKey(selected));
  const treeBody = categoryRows.length ? categoryRows.map((cat,index) => `<details class="wb-tree-node" data-tree-key="${escape(cat.category)}" ${selected && matchesCategory(cat.category) || (filters.anatomyCategory === undefined && index === 0) ? "open" : ""}>
    <summary><strong>${escape(categoryName(cat.category,t))}</strong><span>${f.num(cat.count)} · ${f.num(cat.estimatedTokens)} Token</span></summary>${entries((byCategory.get(cat.category) ?? []).slice(0,8))}</details>`).join("") : entries(filtered.slice(0,12));
  return `<div class="wb-filters">${choice(t,"anatomyView",[["tree","tree"],["slices","slices"]],tree ? "tree" : "slices")}
    ${select(t,"category","anatomyCategory",[["",t("all")],...options.map(key => [key,categoryName(key,t)])],selected && rolloutKey(selected))}
    ${select(t,"sort","anatomySort",[["sequence",t("sequence")],["size",t("estimated")]],filters.anatomySort ?? "sequence")}</div>
    <div class="wb-filters wb-search-line">${search(t,"search","anatomySearch",filters.anatomySearch)}</div>
    ${tree ? treeBody : entries(filtered.slice(page.from,page.from+12)) + page.controls}
    <p class="wb-hint">${escape(t("estimatedNote"))} ${escape(t("uncovered"))} ${f.num(context.unattributedTokens)}</p>`;
}

function trace(d,filters,t,f) {
  const events = array(d.trace);
  const cats = [...new Set(events.map(row => row.category).filter(Boolean))];
  const rows = events.filter(row => (!filters.traceCategory || filters.traceCategory === row.category)
    && qmatch(filters.traceSearch,eventLabel(row,t),categoryName(row.category,t),turnOf(row),row.sequence));
  const mode = filters.traceGroup ?? "turn";
  if (mode === "duration") rows.sort((a,b) => (b.durationMs ?? -1)-(a.durationMs ?? -1));
  else if (mode === "call") rows.sort((a,b) => String(a.callId ?? a.tool ?? a.category).localeCompare(String(b.callId ?? b.tool ?? b.category)));
  else rows.sort((a,b) => (turnOf(a) ?? 0)-(turnOf(b) ?? 0) || (a.sequence ?? 0)-(b.sequence ?? 0));
  const page = pagination(t,"tracePage",10,rows.length,filters.tracePage);
  const shown = rows.slice(page.from,page.from+10);
  const groups = shown.reduce((result,row) => {
    const key = mode === "turn" ? String(turnOf(row) ?? "—") : mode === "call" ? String(row.callId ?? row.tool ?? row.category ?? "unknown") : "";
    return result.set(key,[...(result.get(key) ?? []),row]);
  },new Map());
  const table = entries => outputRows(entries,["time","category","event","duration","details"],row =>
    [escape(f.time(row.at)),escape(categoryName(row.category,t)),escape(eventLabel(row,t)),f.ms(row.durationMs),eventButton(t,row)],t);
  return `<div class="wb-filters">${select(t,"eventGroup","traceGroup",[["turn",t("groupsByTurn")],["duration",t("groupsByDuration")],["call",t("groupsByCall")]],mode)}
  ${select(t,"category","traceCategory",[["",t("all")],...cats.map(id => [id,categoryName(id,t)])],filters.traceCategory ?? "")}${search(t,"search","traceSearch",filters.traceSearch)}</div>
  ${groups.size ? [...groups].map(([key,entries]) => {
    const label = mode === "turn" ? t("turn") + " " + key : entries[0]?.callId ? (entries.find(row => row.tool)?.tool ?? t("call")) + " · " + key : categoryName(key,t);
    return `${key ? `<h3 class="wb-group">${escape(label)}</h3>` : ""}${table(entries)}`;
  }).join("") : table([])}
  ${page.controls}`;
}

function requestCost(a,filters,t,f) {
  const rows = array(a.requests);
  const totals = a.totals ?? {};
  const cost = totals.estimatedUsd ?? total(rows,"estimatedUsd");
  const saved = totals.cacheSavingsUsd ?? total(rows,"cacheSavingsUsd");
  const share = number(cost) && number(saved) && cost+saved > 0 ? saved/(cost+saved)*100 : null;
  const priced = totals.pricedRequests ?? (rows.length ? rows.filter(item => number(item.estimatedUsd)).length : null);
  const unpriced = totals.unpricedRequests ?? (rows.length ? rows.filter(item => !number(item.estimatedUsd)).length : null);
  const page = pagination(t,"costPage",6,rows.length,filters.costPage);
  return metrics(t,[["apiCost",f.money(cost)],["savings",f.money(saved)],["share",f.pct(share)],["unpriced",f.num(unpriced)]])
    + `<p class="wb-hint">${escape(t("costNote"))} ${escape(t("billed"))} ${f.num(priced)} / ${f.num(totals.requests ?? (rows.length || null))}${a.pricing?.version ? " · " + escape(a.pricing.version) : ""}</p>`
    + (a.requestsTruncated ? `<p class="wb-hint">${escape(t("costCoverage"))}</p>` : "")
    + outputRows(rows.slice(page.from,page.from+6),["request","tokenDetail","total","apiCost","savings"],row => [
      `<strong>${escape(row.model ?? t("unknown"))}</strong><small>${escape(f.time(row.at))}${turnOf(row) != null ? ` · ${escape(t("turn"))} ${escape(turnOf(row))}` : ""}</small>`,
      `<span class="wb-token-columns">${["inputTokens","cachedInputTokens","outputTokens"].map(key=>f.num(row[key])).join(" / ")}</span>`,
      f.num(row.totalTokens), number(row.estimatedUsd) ? f.money(row.estimatedUsd) : `<span class="wb-tag is-muted" title="${escape(t("noPrice"))}">${escape(t("unpriced"))}</span>`,
      f.money(row.cacheSavingsUsd),
    ],t) + page.controls;
}

function requestLedger(a, filters, t, f) {
  const input = array(a.requests);
  const sources = [...new Set(input.map(row => row.source).filter(Boolean))];
  const accounts = [...new Set(input.map(row => row.accountId).filter(Boolean))];
  const options = {...filters,priceRange:"all"};
  const rows = requestSelection(input,options);
  const page = pagination(t,"handoffRequestPage",10,rows.length,filters.handoffRequestPage);
  return `<div class="wb-filters">${select(t,"endpoint","source",[["all",t("all")],...sources.map(item=>[item,item])],options.source??"all")}
    ${select(t,"account","account",[["all",t("all")],["unassigned",t("unknown")],...accounts.map((item,index)=>[item,t("account")+" "+(index+1)])],options.account??"all")}
    ${select(t,"status","status",[["all",t("all")],["success",t("statusSuccess")],["error",t("statusError")]],options.status??"all")}
    ${select(t,"sort","sort",[["time",t("time")],["tokens",t("total")],["cost",t("apiCost")],["duration",t("duration")],["speed",t("throughput")]],options.sort??"time")}</div>`
    + outputRows(rows.slice(page.from,page.from+10),["time","model","status","total","apiCost"],row =>
      [f.time(row.at),escape(row.model??t("unknown")),escape(row.status?categoryName(row.status,t):"—"),f.num(row.totalTokens),f.money(row.estimatedUsd)],t)
    + page.controls;
}

const isBadCommand = row => ["failed","error","timeout","cancelled","aborted"].includes(row.status) || (number(row.exitCode) && row.exitCode !== 0);
const isSuccessfulCommand = row => ["succeeded","success","complete","completed","ok"].includes(row.status) || row.exitCode === 0;
const commandFilter = (row,mode) => mode === "failed" ? isBadCommand(row) : mode === "succeeded" ? isSuccessfulCommand(row) :
  mode === "background" ? row.background === true : mode === "slow" ? number(row.durationMs) && row.durationMs >= 2_000 : true;

export function renderCard(id,{snapshot,filters,t,f}) {
  const a = activityFor(snapshot), u = usageFor(snapshot), d = diagFor(snapshot);
  switch (id) {
    case "overview": return overview(snapshot,d,u,t,f);
    case "usage": return metrics(t,[["input",f.num(u.inputTokens ?? a.totals?.inputTokens)],["cached",f.num(u.cachedInputTokens ?? a.totals?.cachedInputTokens)],["output",f.num(u.outputTokens ?? a.totals?.outputTokens)]])
      + definition(t,[["apiCost",f.money(a.totals?.estimatedUsd)],["endpoint",a.pricing?.version ?? t("unknown")],["unpriced",f.num(a.totals?.unpricedRequests)]]);
    case "efficiency": return efficiency(a,t,f);
    case "trend": return trend(d,a,filters,t,f);
    case "anatomy": return anatomy(d,filters,t,f);
    case "trace": return trace(d,filters,t,f);
    case "changes": return outputRows(array(d.changes ?? a.changes).slice(-12).reverse(),["time","event","change"],row =>
      [f.time(row.at),escape(categoryName(row.kind,t)),f.num(row.deltaTokens ?? row.delta)],t);
    case "files": {
      const files = array(d.files);
      const kinds = [...new Set(files.map(row => row.kind).filter(Boolean))];
      const selected = files.filter(row => (!filters.fileKind || row.kind === filters.fileKind) && qmatch(filters.fileSearch,row.name,row.kind,row.tool)).reverse();
      const page = pagination(t,"filePage",10,selected.length,filters.filePage);
      return `<div class="wb-filters">${select(t,"category","fileKind",[["",t("all")],...kinds.map(id => [id,categoryName(id,t)])],filters.fileKind ?? "")}${search(t,"searchFiles","fileSearch",filters.fileSearch)}</div>`
        + outputRows(selected.slice(page.from,page.from+10),["files","event","turn"],row => [escape(row.name ?? "—"),escape(categoryName(row.kind,t)),f.num(turnOf(row))],t) + page.controls;
    }
    case "commands": {
      const commands = array(d.commands);
      const mode = filters.commandStatus ?? "";
      const shown = commands.filter(row => commandFilter(row,mode) && qmatch(filters.commandSearch,row.name,row.label,row.status,turnOf(row))).reverse();
      const page = pagination(t,"commandPage",10,shown.length,filters.commandPage);
      return `<div class="wb-filters">${select(t,"commandStatus","commandStatus",[["",t("allCommands")],["failed",t("statusError")],["slow",t("longCommand")],["background",t("statusBackground")],["succeeded",t("statusSuccess")]],mode)}
        ${search(t,"commandSearch","commandSearch",filters.commandSearch)}
        <button class="wb-inline" type="button" data-action="clear-commands"${mode || filters.commandSearch ? "" : " disabled"}>${escape(t("clearFilters"))}</button></div>`
        + outputRows(shown.slice(page.from,page.from+10),["command","status","duration"],row => [
          escape(row.label ?? row.name ?? t("unknown")),escape(isBadCommand(row) ? t("statusError") : isSuccessfulCommand(row) ? t("statusSuccess") : row.status ? categoryName(row.status,t) : "—") + (row.exitCode != null ? `<small>${escape(t("exitCode"))} ${f.num(row.exitCode)}</small>` : ""),f.ms(row.durationMs)],t) + page.controls;
    }
    case "agents": return outputRows(array(d.agents).slice(-14).reverse(),["agents","status","parent"],row =>
      [escape(row.label === "agent" ? t("agent") : row.label ?? row.id ?? t("unknown")),escape(categoryName(row.status ?? row.kind,t)),escape(row.parentId ?? row.parent ?? (row.relationship ? categoryName(row.relationship === "tool-call" ? "tool_call_relationship" : row.relationship,t) : "—"))],t);
    case "technical": {
      const tech = d.technical ?? {};
      const coverage = d.truncated ? "partial" : tech.coverage ?? d.coverage ?? "unknown";
      return definition(t,[["model",tech.model ?? a.model],["contextMode",tech.mode],["reasoningEffort",tech.reasoningEffort],["endpoint",tech.source],
        ["shellVersion",tech.hostVersion ?? snapshot.hostVersion],["cliVersion",tech.cliVersion],["coverage",t(coverage)],
        ["attachmentCoverage",tech.attachmentCoverage ? t(tech.attachmentCoverage) : null],["sampling",f.time(u.sampledAt)]])
        + `<h3 class="wb-group">${escape(t("attachment"))}</h3>`
        + outputRows(array(d.attachments).slice(-10).reverse(),["category","bytes","estimated"],row => [escape(row.mime ?? row.kind ?? "—"),f.num(row.bytes ?? row.encodedBytes),f.num(row.estimatedTokens)],t)
        + `<p class="wb-hint">${escape(t("localAttach"))}</p>`;
    }
    case "request-cost": return requestCost(a,filters,t,f);
    case "requests": return requestLedger(a,filters,t,f);
    default: return "";
  }
}

export function historyDrawer(snapshot,state,t,f) {
  const d = diagFor(snapshot);
  const a = activityFor(snapshot);
  const trend = array(d.trend).filter(row => turnOf(row) != null);
  const distinct = new Map(trend.map(row => [String(turnOf(row)),row]));
  const rows = (array(d.turns).length ? array(d.turns) : [...distinct.values()]).map(turn => ({...distinct.get(String(turnOf(turn))),...turn}))
    .sort((left,right) => (Number(turnOf(right)) || 0) - (Number(turnOf(left)) || 0));
  const page = pagination(t,"historyPage",8,rows.length,state.filters.historyPage);
  const selected = rows.find(row => String(turnOf(row)) === String(state.selectedTurn));
  const timing = selected && array(a.speedSamples).find(row => String(turnOf(row)) === String(turnOf(selected)));
  const detail = selected ? definition(t,[["turn",turnOf(selected)],["time",f.time(selected.at)],["consumed",f.num(selected.contextTokens)],
    ["input",f.num(selected.inputTokens)],["output",f.num(selected.outputTokens)],["duration",f.ms(selected.durationMs ?? selected.latencyMs ?? timing?.latencyMs)],
    ["ttft",f.ms(selected.timeToFirstTokenMs ?? timing?.timeToFirstTokenMs)],["throughput",f.rate(selected.tokensPerSecond ?? timing?.tokensPerSecond)]]) : "";
  return `<div class="wb-drawer-content">${detail}<div class="wb-toolbar wb-history-toolbar"><button type="button" data-action="latest">${escape(t("latest"))}</button></div>
    ${outputRows(rows.slice(page.from,page.from+8),["turn","time","consumed","output"],row => [
      `<button class="wb-inline" type="button" data-action="select-turn" aria-pressed="${String(state.selectedTurn) === String(turnOf(row))}" data-value="${escape(turnOf(row))}">${escape(turnOf(row))}</button>`,
      f.time(row.at),f.num(row.contextTokens),f.num(row.outputTokens),
    ],t)}${page.controls}</div>`;
}

export function eventDrawer(snapshot,key,t,f) {
  const d=diagFor(snapshot);
  const item=[...array(d.trace),...array(d.context?.entries)].find(row => itemKey(row) === String(key));
  if(!item) return `<p class="wb-empty">${escape(t("noRows"))}</p>`;
  return definition(t,[["event",eventLabel(item,t)],["category",categoryName(item.category,t)],["turn",turnOf(item)],["time",f.time(item.at)],
    ["bytes",f.num(item.bytes)],["estimated",f.num(item.estimatedTokens)],["duration",f.ms(item.durationMs)],["status",item.status && rolloutLabel(item.status,t)]]);
}

