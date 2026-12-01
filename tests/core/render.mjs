import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const [output, modulePath, edge] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const { chromium } = require(modulePath);
const assets = fileURLToPath(new URL("../../m1-view/", import.meta.url));
const served = new Set(["daily.html", "daily.mjs", "daily.css", "panel.mjs", "panel.css", "surfaces.mjs", "surfaces.css", "m4-settings.mjs", "m4-labels.mjs", "m4-settings.css"]);
const mime = { html:"text/html; charset=utf-8", mjs:"text/javascript; charset=utf-8", css:"text/css; charset=utf-8" };
const host = http.createServer(async (request, response) => {
  const file = new URL(request.url, "http://127.0.0.1").pathname.slice(1) || "daily.html";
  if (!served.has(file)) { response.writeHead(404).end(); return; }
  try { response.writeHead(200, { "Content-Type":mime[file.split(".").pop()] }).end(await fs.readFile(path.join(assets,file))); }
  catch { response.end(); }
});
await new Promise(resolve => host.listen(0,"127.0.0.1",resolve));
const url = `http://127.0.0.1:${host.address().port}/daily.html`;
const browser = await chromium.launch({ executablePath:edge, args:["--disable-crash-reporter", "--no-first-run", "--disable-background-networking"] });
const errors = [];
const checks = [];
const now = Date.now();
const sample = new Date(now - 1000).toISOString();
const week = 7 * 86400000;
const short = 5 * 3600000;
const target = "11111111-1111-4111-8111-111111111111";
const requests = Array.from({length:15}, (_, i) => ({ id:`fixture-${i+1}`, turnId:`sample-${i+1}`, at:new Date(now - (i+1)*600000).toISOString(), source:i%4 ? "desktop":"cli", accountId:i%4 ? "local-account":null, model:"gpt-6.2-sol", status:i===1 ? "failed":"succeeded", inputTokens:22400-i*300, cachedInputTokens:11200-i*150, outputTokens:1900-i*50, totalTokens:24300-i*350, estimatedUsd:.028435 - i*.001, cacheSavingsUsd:.02315, timeToFirstTokenMs:790, latencyMs:9180, tokensPerSecond:128.2 }));
const windows = [
  {cycle:"short", pool:"Codex", windowMinutes:300, usedPercent:36, resetsAt:Math.round((now+short*.46)/1000), sampledAt:sample},
  {cycle:"week", pool:"Codex", windowMinutes:10080, usedPercent:24, resetsAt:Math.round((now+week*.6)/1000), sampledAt:sample, paceDeltaPercent:15.6}
];
const pricing = {source:"OpenAI",version:"2026-12-01-standard",estimated:true,currency:"USD",inputUsdPerMillion:2,cachedInputUsdPerMillion:.1,outputUsdPerMillion:10};
const fixture = {
  mode:"daily", status:"visible", surfaceVisible:true, dpi:96, barMode:"complete", route:"context", expanded:false, hostTheme:"light",
  preferences:{theme:"system",locale:"zh-CN",barMode:"complete",orbVisible:true,orbPosition:null,quotaPeriod:"auto",usageView:"tokens"},
  recent:[{id:target,label:"Viewer 演示对话",preview:"查看 … 中的结果",sampledAt:sample}],
  ledger:{source:"rollout",coverage:"complete",accounts:[{id:"local-account",label:"本机账号 1"}],requests,sampledAt:sample,inflight:[],pricing},
  identity:{status:"bound",bindingGeneration:1, usage:{contextTokens:119550,contextWindow:475000,inputTokens:22800,cachedInputTokens:12400,outputTokens:1650,totalTokens:185210,sampledAt:sample},
    quota:{source:"rollout-account-snapshot",sampledAt:sample,windows,accountScope:"account",schedule:null},
    activity:{source:"rollout",model:"gpt-6.2-sol",cwd:"C:\\Examples\\ViewerDemo",requestCount:requests.length,requests,
      changes:[{kind:"compaction",at:sample,description:"fixture"}], totals:{requests:requests.length,inputTokens:148000,cachedInputTokens:79500,outputTokens:4810,totalTokens:152810,estimatedUsd:.462,cacheSavingsUsd:.205,pricedRequests:15,unpricedRequests:0},
      speed:{latencyMs:9180,timeToFirstTokenMs:790,tokensPerSecond:128.2,model:"gpt-6.2-sol",scope:"turn",basis:"client-observed-turn"},pricing}}
};

async function open(surface, width, height, route="context", overrides={}) {
  const context = await browser.newContext({viewport:{width,height},colorScheme:"light"});
  await context.route("**/*", entry => entry.request().url().startsWith(`http://127.0.0.1:${host.address().port}/`) ? entry.continue() : entry.abort());
  await context.addInitScript(({surface, fixture, route, overrides, target}) => {
    window.CCV_GATE = {surface, windowAlias:overrides.windowAlias ?? "A"};
    const state = structuredClone(fixture);
    window.fixtureState = state;
    state.route = route;
    Object.assign(state,overrides);
    window.calls = [];
    window.CCV_PREVIEW = {invoke: async (command, payload) => {
      window.calls.push([command,payload]);
      if (command === "gate_snapshot") return structuredClone(state);
      if (command === "gate_navigate") {state.route = payload.route;state.expanded=false;}
      if (command === "gate_preferences") { Object.assign(state.preferences,payload.patch); return structuredClone(state.preferences); }
      if (command === "gate_action" && payload.action === "toggle-orb") state.expanded = !state.expanded;
      if (command === "gate_action" && payload.action === "orb-show") state.preferences.orbVisible = true;
      if (command === "gate_action" && payload.action === "orb-hide") state.preferences.orbVisible = false;
      if (command === "gate_paste_link") return `codex://threads/${target}`;
      if (command === "gate_pin" || command === "gate_pin_recent") state.identity.status="pinned";
      if (command === "gate_unpin") state.identity.status="bound";
      if (command === "gate_cli_info") return {available:true,directory:state.identity.activity.cwd,model:"gpt-6.2-sol",version:"synthetic",isolated:true};
      if (command === "gate_cli_launch") return {launched:true,pid:1};
      return null;
    }};
  },{surface,fixture,route,overrides,target});
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => window.calls.some(([command]) => command === "gate_snapshot"));
  return page;
}

const pass = (id, detail) => checks.push({id,detail});
const shot = (page, file) => page.screenshot({path:path.join(output,file),omitBackground:true,animations:"disabled"});
const called = (page, name, route) => page.waitForFunction(([name,route]) => window.calls.some(([command,arg]) => command === name && (route == null || arg?.route === route)),[name,route]);

try {
  const bar = await open("bar",338,36);
  const quota = bar.locator('button[data-route="quota"]');
  await quota.click();
  assert.equal(await bar.locator('button[data-route="tokens"] .ccv-rail-reading').textContent(),"185K");
  assert.ok(await bar.locator(".ccv-rail-reading").evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1)));
  await called(bar,"gate_navigate","quota");
  await quota.focus();
  await quota.press("Enter");
  await quota.press("Space");
  const quotaActivations = await bar.evaluate(() => window.calls.filter(([cmd,data]) => cmd === "gate_navigate" && data.route === "quota").length);
  assert.equal(quotaActivations,3);
  for (const route of ["context","tokens","speed"]) await bar.locator(`button[data-route="${route}"]`).click({button:"right"});
  assert.equal(await bar.evaluate(() => window.calls.filter(([name]) => name === "gate_preferences").length),0);
  await bar.locator('button[data-route="speed"]').click();
  await called(bar,"gate_navigate","speed");
  pass("top-actions","额度同一路由的鼠标、Enter、Space。速度直达及三指标右键不换主题");
  await shot(bar,"01-顶栏.png");
  for (const [mode,width] of [["compact",218],["entry",42],["hidden",338]]) {
    const narrow = await open("bar",width,36,"context",{barMode:mode});
    await narrow.locator(`[data-variant="${mode}"]`).waitFor({ state:mode === "hidden" ? "attached":"visible" });
    if (mode === "hidden") assert.equal(await narrow.locator("#surface").isVisible(),false);
    else assert.equal(await narrow.locator('button[data-route="more"]').isVisible(),true);
    await narrow.context().close();
  }
  pass("top-modes","完整、精简、隐藏与保留窄窗入口");

  const orb = await open("orb",144,144);
  await orb.locator(".ccv-orbit-center").click();
  await orb.locator('.ccv-orbit-center[aria-expanded="true"]').waitFor();
  assert.equal(await orb.locator(".ccv-orbit-petal").count(),6);
  const first = orb.locator(".ccv-orbit-petal").first();
  await first.focus();
  await shot(orb,"02-六瓣圆球.png");
  await orb.keyboard.press("Escape");
  await orb.locator('.ccv-orbit-center[aria-expanded="false"]').waitFor();
  await orb.mouse.move(72,72);
  await orb.mouse.down();
  await orb.mouse.move(96,72,{steps:4});
  await orb.mouse.up();
  await orb.waitForFunction(() => ["drag-start","drag-end"].every(action => window.calls.some(([command,payload]) => command === "gate_action" && payload.action === action)));
  assert.equal(await orb.evaluate(() => window.calls.filter(([command,payload]) => command === "gate_action" && payload.action === "drag-move").length),0);
  await orb.locator(".ccv-orbit-center").click({button:"right"});
  await called(orb,"gate_navigate","orb-menu");
  pass("orb-interactions","六瓣、键盘收起、拖动动作链与圆球右键菜单");

  const panel = await open("panel",484,648);
  await panel.locator(".m2-session").waitFor();
  assert.equal(await panel.getByRole("tab").count(),4);
  assert.equal(await panel.locator("aside,.sidebar").count(),0);
  await shot(panel,"03-紧凑浮层.png");
  await panel.locator('[data-action="paste-pin"]').click();
  await called(panel,"gate_pin");
  await panel.locator('[data-action="unpin"]').click();
  await called(panel,"gate_unpin");
  const recent = panel.locator('[data-control="recent"]');
  assert.match(await recent.locator('option').last().textContent(), /^Viewer 演示对话 · 查看 … 中的结果 · .+/);
  await recent.selectOption(target);
  await called(panel,"gate_pin_recent");
  pass("context-ui","四标签单列、脱敏近期会话摘要、深链和近期会话固定与解除");
  const speedPanel = await open("panel",484,648,"speed");
  const speedBasis = speedPanel.locator('[data-speed-basis="client-observed-turn"]');
  assert.match(await speedBasis.textContent(), /日志开始和完成的时间差/);
  assert.match(await speedPanel.locator('[role="tabpanel"]').textContent(), /128\.2 Token\/s/);
  await speedPanel.context().close();
  pass("speed-from-rollout-timing","显示真实轮次均速并标明客户端时间差口径");
  await panel.evaluate(() => {
    window.fixtureState.identity = {status:"unknown",bindingGeneration:2};
    window.dispatchEvent(new CustomEvent("ccv-binding-invalidated",{detail:2}));
  });
  await panel.waitForFunction(() => !document.querySelector(".m2-context-reading") && !!document.querySelector('[data-action="paste-pin"]'));
  pass("unknown-clears","识别失效即撤下旧读数，保留手动固定入口");
  const peer = await open("panel",484,648,"context",{windowAlias:"B",identity:{...fixture.identity,usage:{...fixture.identity.usage,contextTokens:60000}}});
  await peer.locator(".m2-context-reading").waitFor();
  assert.match(await peer.locator(".m2-context-reading").textContent(), /60,000/);
  await panel.locator('.m2-session [data-action="refresh"]').click();
  await called(panel,"gate_refresh");
  assert.match(await peer.locator(".m2-context-reading").textContent(), /60,000/);
  assert.equal(await peer.locator('.m2-state.live').count(),1);
  pass("separate-frames","两个渲染窗口各自刷新和失效，彼此的会话读数保持独立");

  const quotaPanel = await open("panel",484,648,"quota");
  await quotaPanel.locator('[data-pref="quotaPeriod"]').selectOption("both");
  await quotaPanel.waitForFunction(() => window.fixtureState.preferences.quotaPeriod === "both");
  await quotaPanel.getByRole("tab").first().click();
  await quotaPanel.getByRole("tab").last().click();
  assert.equal(await quotaPanel.locator('[data-pref="quotaPeriod"]').inputValue(),"both");
  assert.equal(await quotaPanel.locator(".m2-quota-window").count(),2);
  await shot(quotaPanel,"04-额度看板.png");
  await quotaPanel.evaluate(() => { window.fixtureState.identity.quota.windows = window.fixtureState.identity.quota.windows.slice(1); });
  await quotaPanel.locator(".m2-quota-window").first().locator(".m2-state.unknown").waitFor();
  assert.equal(await quotaPanel.locator(".m2-quota-window").last().locator("progress").count(),1);
  pass("quota-ui","额度周期显式选取、重开保留、单周期缺失保留另一档");
  const tokenPanel = await open("panel",484,648,"tokens");
  await tokenPanel.locator('div[role="tabpanel"]').waitFor();
  await shot(tokenPanel,"05-用量.png");
  await tokenPanel.locator('[data-control="usage-view"]').selectOption("reference");
  await tokenPanel.locator('[data-control="cost-mode"]').selectOption("mixedMode");
  await tokenPanel.locator('[data-action="save-usage"]').click();
  await tokenPanel.waitForFunction(() => window.fixtureState.preferences.usageView === "cost");
  const requestsPanel = await open("panel",484,648,"requests");
  await requestsPanel.locator('div[role="tabpanel"]').waitFor();
  await shot(requestsPanel,"06-实时请求.png");
  await requestsPanel.locator('[data-filter="status"]').selectOption("errors");
  assert.equal(await requestsPanel.locator(".m2-records > li").count(),1);
  await requestsPanel.locator('[data-filter="source"]').selectOption("cli");
  await requestsPanel.locator(".m2-empty-note").waitFor();
  await requestsPanel.locator('[data-filter="source"]').selectOption("all");
  await requestsPanel.locator('[data-filter="status"]').selectOption("all");
  await requestsPanel.locator('[data-filter="account"]').selectOption("local-account");
  await requestsPanel.locator('[data-filter="sort"]').selectOption("cost");
  assert.ok(await requestsPanel.locator(".m2-records > li").count() > 1);
  pass("usage-and-requests","费用口径与默认视图、账本来源/账号、实时请求筛选和排序");
  const cli = await open("panel",484,648,"cli");
  await cli.locator('[data-action="confirm-cli"]').click();
  await cli.getByText("沿用本机 CLI 登录态，以只读工作区模式启动。",{exact:true}).waitFor();
  assert.equal(await cli.evaluate(() => window.calls.some(([command]) => command === "gate_cli_launch")),false);
  await cli.locator('[data-action="launch-cli"]').click();
  await called(cli,"gate_cli_launch");
  pass("cli-confirmation","确认之前不发原生启动指令");
  await panel.locator('[data-pref="locale"]').selectOption("zh-TW");
  await panel.waitForFunction(() => document.documentElement.lang === "zh-TW");
  await panel.locator('[data-pref="locale"]').selectOption("en");
  await panel.waitForFunction(() => document.documentElement.lang === "en");
  await panel.locator('[data-action="cycle-theme"]').click();
  await panel.locator('[data-action="cycle-theme"]').click();
  await panel.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await shot(panel,"07-深色英文.png");
  pass("appearance","三语即时刷新与显式深色主题");

  const menu = await open("panel",282,402,"more",{preferences:{...fixture.preferences,orbVisible:false}});
  await menu.getByRole("button",{name:"显示悬浮圆球"}).click();
  await menu.waitForFunction(()=>window.fixtureState.preferences.orbVisible===true);
  const settings = await open("panel",484,648,"settings",{preferences:{...fixture.preferences,orbVisible:false}});
  await settings.locator('[data-pref="orbVisible"]').selectOption("true");
  await settings.waitForFunction(() => window.fixtureState.preferences.orbVisible === true);
  pass("orb-recovery","更多菜单和设置恢复圆球，原生托盘由生命周期阶段核对");
  await settings.locator('[data-axis="0"]').fill("-116");
  await settings.locator('[data-axis="1"]').fill("3");
  await settings.getByRole("button",{name:"保存位置"}).click();
  await settings.waitForFunction(() => window.fixtureState.preferences.barOffset?.join(",") === "-116,3");
  await settings.getByRole("button",{name:"重置默认位置"}).click();
  await settings.waitForFunction(() => window.fixtureState.preferences.barOffset?.join(",") === "0,0");
  const pinnedBar = await open("bar",338,24,"context",{identity:{...fixture.identity,status:"pinned"}});
  await pinnedBar.locator('[data-route="context"][data-binding="pinned"]').waitFor();
  assert.match(await pinnedBar.locator('[data-route="context"]').getAttribute("aria-label"), /已人工固定/);
  assert.equal(await pinnedBar.locator(".ccv-context-symbol > svg + svg").isVisible(),true);
  assert.equal(await pinnedBar.locator(".ccv-topbar").boundingBox().then(box=>box.height),24);
  await shot(pinnedBar,"08-标题区完整控制条.png");
  pass("caption-settings","24 DIP 标题区控制条、人工固定图标、X/Y 偏移保存和重置");

  for (const width of [440,480,520,355]) {
    const responsive = await open("panel",width,648);
    await responsive.locator(".m2-session").waitFor();
    assert.ok(await responsive.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await responsive.context().close();
  }
  pass("panel-widths","440、480、520 及窄宿主 355px，无横向页面滚动");
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({scope:"production-renderer-with-synthetic-data",passed:true,checks,errors},null,2));
} finally {
  await browser.close();
  await new Promise(resolve=>host.close(resolve));
}
