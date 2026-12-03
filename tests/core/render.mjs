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
const served = new Set(["daily.html", "daily.mjs", "daily.css", "panel.mjs", "panel.css", "surfaces.mjs", "surfaces.css", "m4-settings.mjs", "m4-labels.mjs", "m4-settings.css", "quotas.mjs", "connection.mjs", "live-dom.mjs", "readings.mjs", "control.html", "control.mjs", "control.css"]);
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
const older = "22222222-2222-4222-8222-222222222222";
const requests = Array.from({length:15}, (_, i) => ({ id:`fixture-${i+1}`, turnId:`sample-${i+1}`, at:new Date(now - (i+1)*600000).toISOString(), source:i%4 ? "desktop":"cli", accountId:i%4 ? "local-account":null, model:"gpt-6.2-sol", status:i===1 ? "failed":"succeeded", inputTokens:22400-i*300, cachedInputTokens:11200-i*150, outputTokens:1900-i*50, totalTokens:24300-i*350, estimatedUsd:.028435 - i*.001, cacheSavingsUsd:.02315, timeToFirstTokenMs:790, latencyMs:9180, tokensPerSecond:128.2 }));
const windows = [
  {cycle:"short", pool:"Codex", windowMinutes:300, usedPercent:36, resetsAt:Math.round((now+short*.46)/1000), sampledAt:sample},
  {cycle:"week", pool:"Codex", windowMinutes:10080, usedPercent:24, resetsAt:Math.round((now+week*.6)/1000), sampledAt:sample, paceDeltaPercent:15.6}
];
const pricing = {source:"OpenAI",version:"2026-12-01-standard",estimated:true,currency:"USD",inputUsdPerMillion:2,cachedInputUsdPerMillion:.1,outputUsdPerMillion:10};
const fixture = {
  mode:"daily", status:"visible", surfaceVisible:true, dpi:96, barMode:"complete", route:"context", expanded:false, hostTheme:"light", hostGeneration:7, workbenchEnabled:true, scope:{bound:true},
  preferences:{theme:"system",locale:"zh-CN",barMode:"complete",orbVisible:true,orbPosition:null,quotaPeriod:"auto",usageView:"tokens"},
  recent:[{id:target,label:"Viewer 演示对话",preview:"查看 … 中的结果",sampledAt:sample}],
  ledger:{source:"rollout",coverage:"complete",accounts:[{id:"local-account",label:"本机账号 1"}],requests,sampledAt:sample,inflight:[],pricing},
  identity:{status:"bound",threadId:target,bindingGeneration:1, usage:{contextTokens:119550,contextWindow:275890,inputTokens:22800,cachedInputTokens:12400,outputTokens:1650,totalTokens:185210,sampledAt:sample},
    quota:{source:"rollout-account-snapshot",sampledAt:sample,windows,accountScope:"account",schedule:null},
    activity:{source:"rollout",model:"gpt-6.2-sol",cwd:"C:\\Examples\\ViewerDemo",requestCount:requests.length,requests,
      changes:[{kind:"compaction",at:sample,description:"fixture"}], totals:{requests:requests.length,inputTokens:148000,cachedInputTokens:79500,outputTokens:4810,totalTokens:152810,estimatedUsd:.5321,cacheSavingsUsd:.205,pricedRequests:15,unpricedRequests:0},
      speed:{latencyMs:9180,timeToFirstTokenMs:790,tokensPerSecond:128.2,model:"gpt-6.2-sol",scope:"turn",basis:"client-observed-turn"},pricing}}
};

async function open(surface, width, height, route="context", overrides={}, deviceScaleFactor=1) {
  const context = await browser.newContext({viewport:{width,height},colorScheme:"light",deviceScaleFactor});
  await context.route("**/*", entry => entry.request().url().startsWith(`http://127.0.0.1:${host.address().port}/`) ? entry.continue() : entry.abort());
  await context.addInitScript(({surface, fixture, route, overrides, target, older}) => {
    window.CCV_GATE = {surface, windowAlias:overrides.windowAlias ?? "A"};
    const state = structuredClone(fixture);
    window.fixtureState = state;
    window.savedSurface = overrides.savedSurface ?? null;
    state.route = route;
    Object.assign(state,overrides);
    window.calls = [];
    const historic = {id:older,label:"旧项目",preview:"用于查找的合成会话摘要",sampledAt:fixture.identity.usage.sampledAt};
    window.finishPin = item => {
      state.identity = {...fixture.identity,status:"pinned",bindingGeneration:state.identity.bindingGeneration + 1,threadId:item.id,pinTarget:{id:item.id,label:item.label}};
    };
    window.CCV_PREVIEW = {invoke: async (command, payload) => {
      window.calls.push([command,payload]);
      if (command === "gate_snapshot") {
        if (state.holdSnapshots) await new Promise(resolve => { window.releaseSnapshot = resolve; });
        return structuredClone(state);
      }
      if (command === "gate_quick_match") {
        if (payload.expectedGeneration !== state.identity.bindingGeneration) throw new Error("stale-window");
        if (state.quickError) throw new Error(state.quickError);
        const next = payload.expectedGeneration + 1;
        state.identity = {status:"unknown",reason:"identity-verification-pending",bindingGeneration:next};
        if (state.deferQuickReply) await new Promise(resolve => { window.releaseMatchReply = resolve; });
        return next;
      }
      if (command === "gate_surface_state") {
        if (payload?.state) window.savedSurface = structuredClone(payload);
        return structuredClone(window.savedSurface);
      }
      if (command === "gate_navigate") {state.route = payload.route;state.expanded=false;}
      if (command === "gate_preferences") { Object.assign(state.preferences,payload.patch); return structuredClone(state.preferences); }
      if (command === "gate_action" && payload.action === "toggle-orb") state.expanded = !state.expanded;
      if (command === "gate_action" && payload.action === "orb-show") state.preferences.orbVisible = true;
      if (command === "gate_action" && payload.action === "orb-hide") state.preferences.orbVisible = false;
      if (command === "gate_paste_link") return `codex://threads/${target}`;
      if (command === "gate_search_sessions") return {items: payload.query.includes('旧项目') ? [historic] : [], hasMore:false,nextOffset:0};
      if (command === "gate_pin") window.finishPin(state.recent[0]);
      if (command === "gate_pin_recent") {
        state.identity = {status:"unknown",reason:"pin-verification-pending",bindingGeneration:state.identity.bindingGeneration + 1,pinTarget:{id:historic.id,label:historic.label}};
        window.completeOlderPin = () => window.finishPin(historic);
      }
      if (command === "gate_unpin") { state.identity = {...fixture.identity,bindingGeneration:state.identity.bindingGeneration + 1}; }
      if (command === "gate_cli_info") return {available:true,directory:state.identity.activity.cwd,model:"gpt-6.2-sol",version:"synthetic",isolated:true};
      if (command === "gate_cli_launch") return {launched:true,pid:1};
      return null;
    }};
  },{surface,fixture,route,overrides,target,older});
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
const more = page => page.locator('[data-action="toggle-more"]');
async function chooseChat(page) {
  await more(page).click();
  await page.locator('[data-action="picker-open"]').click();
}

try {
  const unrecognized = {status:"unknown",reason:"no-match",bindingGeneration:11};
  const quickBar = await open("bar",338,24,"context",{identity:unrecognized});
  const match = quickBar.locator('button[data-route="context"]');
  const manual = quickBar.locator('[data-action="choose-chat"]');
  await quickBar.locator('[data-connection="unmatched"]').waitFor();
  assert.deepEqual(await quickBar.locator('button:visible').evaluateAll(items=>items.map(item=>item.dataset.action ?? item.dataset.route)),['context','choose-chat','more']);
  assert.doesNotMatch(await quickBar.locator('#surface').innerText(),/—/);
  assert.equal(await manual.innerText(),'选择会话');
  await shot(quickBar,'01a-顶栏等待确认.png');
  assert.equal(await match.locator('.ccv-rail-reading').innerText(),"快速匹配");
  assert.match(await match.getAttribute("aria-label"),/当前消息/);
  await match.focus();
  await match.evaluate(button=>{
    button.addEventListener('click',()=>{window.beganFeedback=performance.now();},{once:true,capture:true});
    const observer=new MutationObserver(()=>{
      if(button.getAttribute('aria-busy')!=='true') return;
      window.feedbackMs=performance.now()-window.beganFeedback;
      observer.disconnect();
    });
    observer.observe(button,{attributes:true,attributeFilter:['aria-busy']});
  });
  await match.press("Enter");
  await match.press("Space");
  await called(quickBar,"gate_quick_match");
  assert.equal(await quickBar.evaluate(()=>window.calls.filter(([key])=>key==='gate_quick_match').length),1);
  assert.equal(await match.getAttribute('aria-busy'),'true');
  const feedbackMs=await quickBar.evaluate(()=>Math.ceil(window.feedbackMs));
  assert.ok(feedbackMs<150,`click feedback took ${feedbackMs} ms`);
  assert.equal(await quickBar.evaluate(()=>window.calls.some(([key])=>['gate_refresh','gate_navigate','gate_paste_link','gate_pin'].includes(key))),false);
  await quickBar.evaluate(()=>{window.fixtureState.identity.reason="candidate-record-pending";});
  await quickBar.locator('[data-connection="reading"]').waitFor();
  assert.equal(await match.getAttribute('aria-busy'),'true');
  assert.equal(await manual.isVisible(),true);
  await quickBar.evaluate(()=>{window.fixtureState.identity.reason="uia-insufficient-visible-fragments";});
  await quickBar.locator('[data-match-action="choose"]').waitFor();
  assert.equal(await quickBar.getByRole('status').innerText(),'文字不足');
  await quickBar.evaluate(()=>{window.fixtureState.identity.reason='identity-verification-pending';});
  await quickBar.locator('[data-connection="identifying"]').waitFor();
  assert.equal(await quickBar.getByRole('status').innerText(),'文字不足');
  await shot(quickBar,'01d-顶栏文字不足.png');
  await manual.click();
  await called(quickBar,'gate_navigate','choose-chat');
  await quickBar.evaluate(()=>{window.fixtureState.identity={status:"unknown",reason:"no-match",bindingGeneration:19};});
  await quickBar.waitForFunction(()=>document.querySelector('[data-route="context"] .ccv-rail-reading').textContent==='快速匹配');
  await match.click();
  await quickBar.evaluate(value=>{window.fixtureState.identity={...value,bindingGeneration:20};},fixture.identity);
  await quickBar.locator('[data-connection="bound"]').waitFor();
  assert.equal(await match.locator('.ccv-rail-reading').innerText(),'43%');
  await match.click();
  await called(quickBar,'gate_navigate','context');
  await quickBar.evaluate(()=>{
    window.fixtureState.deferQuickReply=true;
    window.fixtureState.identity={status:"unknown",reason:"no-match",bindingGeneration:30};
  });
  await quickBar.locator('[data-match-action="start"]').click();
  await quickBar.waitForFunction(()=>typeof window.releaseMatchReply==='function');
  await quickBar.evaluate(()=>{
    window.fixtureState.hostGeneration++;
    window.fixtureState.identity={status:"unknown",reason:"no-match",bindingGeneration:32};
  });
  await quickBar.locator('[data-match-action="start"]').waitFor();
  await quickBar.evaluate(()=>{window.releaseMatchReply(); window.fixtureState.deferQuickReply=false;});
  await quickBar.evaluate(()=>{
    window.fixtureState.holdSnapshots=true;
    window.fixtureState.deferQuickReply=true;
    window.fixtureState.hostGeneration=8;
    window.matchStarted=performance.now();
  });
  await match.click();
  await quickBar.waitForFunction(()=>typeof window.releaseSnapshot==='function');
  await quickBar.evaluate(()=>{
    const state=window.fixtureState;
    for(let generation=35;generation<=39;generation++){
      state.identity={status:'unknown',reason:'identity-verification-pending',bindingGeneration:generation};
      window.dispatchEvent(new CustomEvent('ccv-binding-invalidated',{detail:generation}));
    }
  });
  assert.equal(await match.getAttribute('aria-busy'),'true','fresh binding generations must retain an outstanding foreground attempt');
  assert.equal(await manual.isVisible(),true,'manual selection must be usable while matching');
  await quickBar.locator('[data-match-action="choose"]').waitFor();
  const elapsed=await quickBar.evaluate(()=>Math.round(performance.now()-window.matchStarted));
  assert.ok(elapsed<4100,`manual fallback took ${elapsed} ms with no snapshots`);
  assert.match(await quickBar.locator('[role="status"]').innerText(),/未能确认/);
  await shot(quickBar,'01b-顶栏未能确认.png');
  assert.equal(await quickBar.evaluate(()=>window.calls.filter(([key,arg])=>key==='gate_navigate' && arg.route==='choose-chat').length),1);
  await quickBar.evaluate(()=>{window.releaseMatchReply();});
  await quickBar.locator('[data-match-action="choose"]').waitFor();
  await manual.click();
  assert.equal(await quickBar.evaluate(()=>window.calls.filter(([key,arg])=>key==='gate_navigate' && arg.route==='choose-chat').length),2);
  await quickBar.context().close();
  const narrowRecovery=await open('bar',218,24,'context',{identity:unrecognized,barMode:'compact',quickError:'viewer-not-active',
    preferences:{...fixture.preferences,locale:'en',theme:'dark'}},1.25);
  await narrowRecovery.getByRole('button',{name:/Match now/}).click();
  await narrowRecovery.getByRole('status').filter({hasText:'Return to chat'}).waitFor();
  await narrowRecovery.getByRole('button',{name:'Choose chat'}).click();
  await called(narrowRecovery,'gate_navigate','choose-chat');
  await narrowRecovery.context().close();
  const quickPanel = await open("panel",484,552,"context",{identity:unrecognized});
  await quickPanel.getByRole('button',{name:'快速匹配',exact:true}).click();
  await called(quickPanel,'gate_quick_match');
  await quickPanel.evaluate(()=>{window.fixtureState.identity.reason="no-match";});
  await quickPanel.waitForFunction(()=>!document.querySelector('[data-action="quick-match"]'));
  assert.equal(await quickPanel.evaluate(()=>document.activeElement?.dataset.action),'recover-choose');
  await quickPanel.keyboard.press('Enter');
  assert.equal(await quickPanel.locator('#m2-chat-search').evaluate(el=>document.activeElement===el),true);
  await quickPanel.locator('[data-action="show-link"]').click();
  assert.equal(await quickPanel.locator('#m2-deep-link').evaluate(el=>document.activeElement===el),true);
  assert.equal(await quickPanel.evaluate(()=>window.calls.some(([key])=>key==='gate_paste_link')),false);
  await quickPanel.context().close();
  pass("quick-match",`点击后 ${feedbackMs} ms 呈现核对状态。窗口连续五次变更、快照和回执同时停顿时，${elapsed} ms 后结束等待。全程可直接选会话`);
  const bar = await open("bar",338,24);
  const quota = bar.locator('button[data-route="quota"]');
  await quota.click();
  assert.equal(await bar.locator('button[data-route="tokens"] .ccv-rail-reading').textContent(),"185K");
  const clipped = surface => surface.locator('.ccv-rail-reading').evaluateAll(nodes => nodes.flatMap(node => {
    const button = node.parentElement.getBoundingClientRect();
    if (!button.height) return [];
    const range = document.createRange();
    range.selectNodeContents(node);
    const ink = range.getBoundingClientRect();
    return ink.right > button.right + 0.5 || ink.left < button.left - 0.5 || node.scrollWidth > node.clientWidth + 1
      ? [[node.parentElement.dataset.route, node.textContent, ink.right, button.right]] : [];
  }));
  for (const [locale, theme, scale] of [["zh-CN","light",1],["en","dark",1.25],["zh-TW","light",1.5]]) {
    const identity = {...fixture.identity,usage:{...fixture.identity.usage,totalTokens:18_579_001,contextTokens:275890},
      quota:{...fixture.identity.quota,windows:windows.map(item => ({...item,usedPercent:0}))},
      activity:{...fixture.identity.activity,speed:{...fixture.identity.activity.speed,tokensPerSecond:1234.5}}};
    const prefs = {...fixture.preferences,locale,theme};
    for (const [mode,width] of [["complete",338],["compact",218]]) {
      const rail = await open("bar",width,24,"context",{identity,preferences:prefs,barMode:mode},scale);
      const bounds = () => rail.locator(".ccv-topbar button[data-route]").evaluateAll(controls =>
        controls.map(button => {
          const icon = button.querySelector("svg");
          return [button.dataset.route,button.offsetLeft,button.offsetWidth,icon.getBoundingClientRect().x];
        }));
      const initial = await bounds();
      assert.deepEqual(await clipped(rail),[],`${locale} ${mode} clipped a full-length metric`);
      await rail.evaluate(() => {
        const bindingGeneration = window.fixtureState.identity.bindingGeneration + 1;
        window.fixtureState.identity = {status:"unknown",reason:"identity-verification-pending",bindingGeneration};
      });
      await rail.locator('[data-connection="identifying"]').waitFor();
      const identifying = await bounds();
      assert.deepEqual(identifying.at(-1),initial.at(-1),`${locale} ${mode} shifted More during identification`);
      const chooseBounds = await rail.locator('[data-action="choose-chat"]').boundingBox();
      assert.ok(chooseBounds?.width >= 44);
      const actionGap=await rail.locator('.ccv-topbar').evaluate(node=>{
        const ink=el=>{const range=document.createRange();range.selectNodeContents(el);return range.getBoundingClientRect();};
        return ink(node.querySelector('[data-action="choose-chat"]')).left - ink(node.querySelector('[data-route="context"] .ccv-rail-reading')).right;
      });
      assert.ok(actionGap >= 6,`${locale} ${mode} needs breathing room between actions (${actionGap}px)`);
      const statusFits=()=>rail.locator('.ccv-rail-status').evaluate(node=>{
        const ink=document.createRange();
        ink.selectNodeContents(node);
        return ink.getBoundingClientRect().right <= node.getBoundingClientRect().right + 0.5;
      });
      assert.deepEqual(await clipped(rail),[]);
      for (const [reason,state] of [["no-match","unmatched"],["ambiguous","ambiguous"],["uia-timeout","timeout"],["viewport-slice-unproven","insufficient"],["uia-chat-viewport-unproven","viewport"]]) {
        await rail.evaluate(value => { window.fixtureState.identity.reason = value; }, reason);
        await rail.locator(`[data-connection="${state}"]`).waitFor();
        assert.deepEqual(await bounds(),identifying,`${locale} ${mode} shifted controls when only the identification reason changed`);
        assert.deepEqual(await rail.locator('[data-action="choose-chat"]').boundingBox(),chooseBounds);
        assert.equal(await statusFits(),true,`${locale} ${mode} ${state} identification reason overflows`);
        assert.deepEqual(await clipped(rail),[],`${locale} ${mode} clipped the identification result`);
      }
      if(mode==='compact' && locale==='en') await shot(rail,'01c-紧凑顶栏深色英文.png');
      await rail.evaluate(value=>{window.fixtureState.identity={...value,bindingGeneration:window.fixtureState.identity.bindingGeneration};},identity);
      await rail.locator('[data-connection="bound"]').waitFor();
      assert.deepEqual(await bounds(),initial,`${locale} ${mode} displaced metrics after a chat switch`);
      await rail.evaluate(value => {
        window.fixtureState.identity = {...value,status:"pinned",bindingGeneration:window.fixtureState.identity.bindingGeneration};
      },identity);
      await rail.locator('.ccv-rail-unpin').waitFor();
      assert.deepEqual(await clipped(rail),[],`${locale} ${mode} clipped a pinned metric`);
      assert.deepEqual(await rail.locator('button[data-route]:visible').evaluateAll(items=>items.map(item=>item.dataset.route)),
        mode === 'complete' ? ['quota','context','speed','tokens','more'] : ['quota','context','more']);
      await rail.evaluate(() => {
        for (const period of window.fixtureState.identity.quota.windows) period.resetsAt = 1;
      });
      await rail.locator('[data-route="quota"][data-level="historical"]').waitFor();
      assert.deepEqual(await clipped(rail),[],`${locale} ${mode} clipped the expired quota label`);
      await rail.context().close();
    }
  }
  pass("steady-rail","完整与紧凑顶栏在识别、绑定及固定时完整显示长读数，状态切换保持按钮位置");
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
  await bar.evaluate(() => {
    const {identity} = window.fixtureState;
    Object.assign(identity.usage,{contextTokens:76_000,contextWindow:100_000,totalTokens:18_578_321});
    identity.activity.speed.tokensPerSecond = 13.5;
    identity.quota.windows[0].usedPercent = 40;
  });
  await bar.locator('[data-route="tokens"] .ccv-rail-reading').filter({hasText:"18.6M"}).waitFor();
  await bar.mouse.move(0,0);
  await shot(bar,"01-顶栏.png");
  for (const [mode,width] of [["compact",218],["entry",42],["hidden",338]]) {
    const narrow = await open("bar",width,36,"context",{barMode:mode});
    await narrow.locator(`[data-variant="${mode}"]`).waitFor({ state:mode === "hidden" ? "attached":"visible" });
    if (mode === "hidden") assert.equal(await narrow.locator("#surface").isVisible(),false);
    else assert.equal(await narrow.locator('button[data-route="more"]').isVisible(),true);
    await narrow.context().close();
  }
  pass("top-modes","完整、精简、隐藏与保留窄窗入口");

  const orb = await open("orb",208,208);
  await orb.locator(".ccv-orbit-center").click();
  await orb.locator('.ccv-orbit-center[aria-expanded="true"]').waitFor();
  assert.equal(await orb.locator(".ccv-orbit-petal").count(),6);
  const caption = orb.locator(".ccv-orbit-tag");
  const cliPetal = orb.locator('.ccv-orbit-petal[data-route="cli"]');
  await orb.mouse.move(1,1);
  await cliPetal.dispatchEvent("pointerenter");
  await caption.waitFor();
  await orb.evaluate(() => { window.fixtureState.expanded = false; });
  await orb.locator('.ccv-orbit-center[aria-expanded="false"]').waitFor();
  await caption.waitFor({state:"hidden"});
  assert.equal(await orb.evaluate(() => window.calls.findLast(([name]) => name === "gate_orb_label")?.[1].bounds), null);
  await orb.evaluate(() => { window.fixtureState.expanded = true; });
  await orb.locator('.ccv-orbit-center[aria-expanded="true"]').waitFor();
  assert.equal(await caption.isVisible(), false, "forced collapse must forget a previous petal");
  await cliPetal.hover();
  await caption.waitFor();
  assert.equal(await caption.getAttribute("data-route"), "cli");
  await orb.mouse.move(1,1);
  for (const dpi of [120,144]) {
    const scaled = await open("orb",208,208,"context",{expanded:true,dpi},dpi/96);
    await scaled.locator('.ccv-orbit-petal[data-route="cli"]').hover();
    assert.ok(await scaled.evaluate(() => {
      const tag = document.querySelector(".ccv-orbit-tag");
      const b = tag.getBoundingClientRect();
      const expected = [Math.floor(b.left),Math.floor(b.top),Math.ceil(b.right),Math.ceil(b.bottom)];
      const actual = window.calls.findLast(([name]) => name === "gate_orb_label")?.[1].bounds;
      return !tag.hidden && expected.every((edge,i) => edge === actual?.[i] && edge >= 0 && edge <= 208);
    }), `orb caption and native logical coordinates agree at ${dpi} DPI`);
    await scaled.context().close();
  }
  for (const [locale, theme] of [["en","light"],["zh-TW","dark"],["zh-CN","light"]]) {
    await orb.evaluate(({locale,theme}) => Object.assign(window.fixtureState.preferences,{locale,theme}), {locale,theme});
    await orb.waitForFunction(locale => document.documentElement.lang === locale,locale);
    for (let index = 0; index < 6; index++) {
      const button = orb.locator(".ccv-orbit-petal").nth(index);
      if (index % 2) await button.hover(); else await button.focus();
      const placement = await button.evaluate(button => {
        const tag = document.querySelector(".ccv-orbit-tag");
        const box = tag.getBoundingClientRect();
        const center = document.querySelector(".ccv-orbit-center").getBoundingClientRect();
        const petal = button.getBoundingClientRect();
        const mid = (rect,axis) => axis === "x" ? rect.x+rect.width/2 : rect.y+rect.height/2;
        const dx = mid(petal,"x")-mid(center,"x"), dy = mid(petal,"y")-mid(center,"y");
        const outward = (mid(box,"x")-mid(petal,"x"))*dx + (mid(box,"y")-mid(petal,"y"))*dy;
        const clear = [...document.querySelectorAll(".ccv-orbit button")].every(other => {
          const b = other.getBoundingClientRect();
          return box.right+3 <= b.left || b.right+3 <= box.left || box.bottom+3 <= b.top || b.bottom+3 <= box.top;
        });
        return !tag.hidden && box.width > 0 && box.left >= 0 && box.top >= 0 &&
          box.right <= innerWidth && box.bottom <= innerHeight && tag.scrollWidth <= tag.clientWidth &&
          outward > 0 && clear && button.getAttribute("aria-label").startsWith(tag.textContent);
      });
      assert.ok(placement,`orb label outside petal: ${locale} ${index}`);
    }
    await orb.mouse.move(1,1);
  }
  await orb.locator('.ccv-orbit-petal[data-route="cli"]').hover();
  await shot(orb,"02-六瓣圆球.png");
  await orb.keyboard.press("Escape");
  await orb.locator('.ccv-orbit-center[aria-expanded="false"]').waitFor();
  const grip = await orb.locator('.ccv-orbit-grip').boundingBox();
  await orb.mouse.move(grip.x + grip.width / 2,grip.y + grip.height / 2);
  await orb.mouse.down();
  await orb.mouse.move(96,72,{steps:4});
  await orb.mouse.up();
  await orb.waitForFunction(() => ["drag-start","drag-end"].every(action => window.calls.some(([command,payload]) => command === "gate_action" && payload.action === action)));
  assert.equal(await orb.evaluate(() => window.calls.filter(([command,payload]) => command === "gate_action" && payload.action === "drag-move").length),0);
  await orb.locator(".ccv-orbit-center").click({button:"right"});
  await called(orb,"gate_navigate","orb-menu");
  pass("orb-interactions","六瓣、键盘收起、拖动动作链与圆球右键菜单");

  const panel = await open("panel",484,552);
  await panel.locator(".m2-session").waitFor();
  assert.deepEqual(await panel.getByRole("tab").allTextContents(),["会话","额度","用量","速度"]);
  assert.equal(await panel.locator("aside,.sidebar").count(),0);
  assert.equal(await panel.locator('.m2-overview > div').count(),4);
  assert.equal(await panel.locator('.m2-overview-actions button').count(),2);
  assert.match(await panel.locator('.m2-overview').innerText(), /含等待/);
  assert.match(await panel.locator('.m2-overview').innerText(), /156K/);
  await shot(panel,"03-紧凑浮层.png");
  const precise = panel.locator('.m2-overview details').filter({hasText:'$0.53'});
  assert.equal(await precise.locator('summary').innerText(),'$0.53');
  await precise.locator('summary').press('Enter');
  assert.match(await precise.innerText(),/0\.5321/);
  await precise.locator('summary').press('Enter');
  pass("compact-readings","156K 紧凑读数，费用可由键盘展开到原始精度");
  await chooseChat(panel);
  assert.match(await panel.locator('[data-chat]').first().textContent(), /Viewer 演示对话[\s\S]*查看 … 中的结果/);
  await panel.locator('[data-action="paste-pin"]').click();
  await called(panel,"gate_pin");
  await panel.locator('[data-action="unpin"]').click();
  await called(panel,"gate_unpin");
  await chooseChat(panel);
  const search = panel.locator('#m2-chat-search');
  await search.fill('旧项目');
  await panel.evaluate(() => {
    window.savedSearchField = document.activeElement;
    window.fixtureState.identity.usage.contextTokens += 100;
  });
  await panel.locator(`[data-chat="${older}"]`).waitFor();
  assert.equal(await panel.evaluate(() => window.savedSearchField === document.activeElement),true);
  assert.equal(await search.inputValue(),'旧项目');
  await panel.locator(`[data-chat="${older}"]`).click();
  assert.equal(await panel.evaluate(() => window.calls.some(([command])=>command==='gate_pin_recent')),false);
  await panel.locator('[data-action="confirm-chat"]').click();
  await called(panel,"gate_pin_recent");
  await panel.getByText('正在核对会话…', {exact:true}).waitFor();
  assert.equal(await panel.locator('.m2-state.pinned').count(),0);
  await panel.evaluate(() => window.completeOlderPin());
  await panel.locator('.m2-state.pinned').filter({hasText:/旧项目/}).waitFor();
  pass("context-ui","四标签单列、四项指标、稳定搜索、深链与已确认的历史会话固定");
  const speedPanel = await open("panel",484,648,"speed");
  const speedBasis = speedPanel.locator('[data-speed-basis="client-observed-turn"]');
  assert.match(await speedBasis.textContent(), /按这轮开始到结束的时间计算，含等待/);
  assert.match(await speedPanel.locator('[role="tabpanel"]').textContent(), /128\.2 Token\/s/);
  await speedPanel.context().close();
  pass("speed-from-rollout-timing","显示真实轮次均速并标明客户端时间差口径");
  await panel.evaluate(() => {
    const generation = window.fixtureState.identity.bindingGeneration + 1;
    window.fixtureState.identity = {status:"unknown",reason:"ambiguous-fingerprint-match",bindingGeneration:generation};
    window.dispatchEvent(new CustomEvent("ccv-binding-invalidated",{detail:generation}));
  });
  await panel.waitForFunction(() => !document.querySelector(".m2-context-reading") && !!document.querySelector('[data-action="recover-choose"]'));
  await panel.locator('[data-action="recover-choose"]').click();
  await panel.locator('[data-action="paste-pin"]').waitFor();
  await panel.locator('[data-action="picker-close"]').click();
  pass("unknown-clears","识别失效即撤下旧读数，保留手动固定入口");
  await panel.evaluate(() => {
    window.fixtureState.collectionStatus = "indexing";
    window.fixtureState.identity.reason = "candidate-record-unavailable";
  });
  await panel.locator('.m2-chat-state [role="status"]').filter({hasText:"部分会话记录读不全"}).waitFor();
  await panel.getByRole("button",{name:"选择会话",exact:true}).filter({visible:true}).first().click();
  await panel.locator("#m2-chat-search").waitFor();
  await panel.locator('[data-action="picker-close"]').click();
  pass("partial-records-picker","后台整理期间显示当前窗口的记录问题，可直接打开会话选择");
  const peer = await open("panel",484,648,"context",{windowAlias:"B",identity:{...fixture.identity,usage:{...fixture.identity.usage,contextTokens:60000}}});
  await peer.locator(".m2-context-reading").waitFor();
  assert.match(await peer.locator(".m2-context-reading").textContent(), /60,000/);
  await more(panel).click();
  await panel.locator('.m2-session [data-action="refresh"]').click();
  await called(panel,"gate_refresh");
  assert.match(await peer.locator(".m2-context-reading").textContent(), /60,000/);
  assert.equal(await peer.locator('.m2-state.live').count(),1);
  pass("separate-frames","两个渲染窗口各自刷新和失效，彼此的会话读数保持独立");

  const deliveryOrder = await peer.evaluate(() => {
    const reading = () => document.querySelector(".m2-context-reading")?.textContent ?? "";
    const invalidate = generation => window.dispatchEvent(new CustomEvent("ccv-binding-invalidated", {detail:generation}));
    const current = window.fixtureState.identity.bindingGeneration;
    const before = reading();
    invalidate(current);
    const afterLateNotice = reading();
    invalidate(current + 1);
    return {before, afterLateNotice, afterSwitch:reading()};
  });
  assert.match(deliveryOrder.before, /60,000/);
  assert.equal(deliveryOrder.afterLateNotice, deliveryOrder.before);
  assert.doesNotMatch(deliveryOrder.afterSwitch, /60,000/);
  pass("binding-delivery-order","同一次识别的迟到通知保留已核对读数，切到新对话时立即撤下旧读数");

  const quotaPanel = await open("panel",484,648,"quota");
  await quotaPanel.evaluate(() => {
    window.fixtureState.identity.quota.windows[0].usedPercent = 99;
    window.fixtureState.identity.quota.windows[0].resetsAt = Date.now() - 1000;
  });
  await quotaPanel.locator('[data-key="quota-week"]').waitFor();
  assert.equal(await quotaPanel.locator('.m2-quota-reading strong').innerText(),'76%');
  await quotaPanel.locator('[data-period="short"]').click();
  await quotaPanel.locator('[data-key="quota-short"] .m2-state.stale').waitFor();
  assert.equal(await quotaPanel.locator('.m2-quota-window progress').count(),0);
  assert.equal(await quotaPanel.locator('.m2-state.stale').innerText(),'待更新');
  assert.match(await quotaPanel.locator('.m2-quota-window').innerText(),/上次采样/);
  await quotaPanel.evaluate(() => { window.fixtureState.identity.quota.windows[0].resetsAt = Date.now() + 3_600_000; window.fixtureState.identity.quota.windows[0].usedPercent = 36; });
  await quotaPanel.locator('[data-period="both"]').click();
  await quotaPanel.waitForFunction(() => window.fixtureState.preferences.quotaPeriod === "both");
  await quotaPanel.getByRole("tab").first().click();
  await quotaPanel.getByRole("tab",{name:"额度",exact:true}).click();
  assert.equal(await quotaPanel.locator('[data-period="both"]').getAttribute('aria-pressed'),"true");
  assert.equal(await quotaPanel.locator(".m2-quota-window").count(),2);
  await shot(quotaPanel,"04-额度看板.png");
  await quotaPanel.evaluate(() => { window.fixtureState.identity.quota.windows = window.fixtureState.identity.quota.windows.slice(1); });
  await quotaPanel.locator(".m2-quota-window").first().locator(".m2-state.unknown").waitFor();
  assert.equal(await quotaPanel.locator(".m2-quota-window").last().locator("progress").count(),1);
  pass("quota-ui","自动跳过过期短周期，过期明确标采样时间，显式周期切换并保留另一档");
  const tokenPanel = await open("panel",484,648,"tokens");
  await tokenPanel.locator('div[role="tabpanel"]').waitFor();
  await shot(tokenPanel,"05-用量.png");
  await tokenPanel.evaluate(() => Object.assign(window.fixtureState.ledger.totals ??= {...window.fixtureState.identity.activity.totals},{estimatedUsd:null,missingRateRequests:2}));
  await tokenPanel.getByText("缺费率",{exact:true}).waitFor();
  await tokenPanel.evaluate(() => Object.assign(window.fixtureState.ledger.totals,{estimatedUsd:0,missingRateRequests:0}));
  await tokenPanel.getByText("已记录为 0",{exact:true}).waitFor();
  await tokenPanel.locator('[data-control="usage-view"]').selectOption("reference");
  await tokenPanel.locator('[data-control="cost-mode"]').selectOption("mixedMode");
  await tokenPanel.locator('[data-action="save-usage"]').click();
  await tokenPanel.waitForFunction(() => window.fixtureState.preferences.usageView === "cost");
  const requestsPanel = await open("panel",484,648,"requests");
  await requestsPanel.locator('div[role="tabpanel"]').waitFor();
  await shot(requestsPanel,"06-实时请求.png");
  await requestsPanel.locator('[data-action="next-page"]').click();
  await requestsPanel.evaluate(() => {
    window.requestSelect = document.querySelector('[data-filter="account"]');
    window.requestSelect.focus({preventScroll:true});
    window.requestScroll = document.querySelector('.m2-panel-scroll');
    window.requestScroll.scrollTop = 280;
    window.fixtureState.ledger.accounts.push({id:'added',label:'合成账号 2'});
    window.fixtureState.ledger.requests[0].totalTokens = 54321;
  });
  await requestsPanel.locator('.m2-records strong').filter({hasText:/54,321/}).waitFor();
  assert.equal(await requestsPanel.locator('.m2-records > li').count(),15);
  assert.equal(await requestsPanel.evaluate(() => window.requestSelect === document.activeElement && window.requestScroll.scrollTop === 280),true);
  assert.equal(await requestsPanel.locator('option[value="added"]').count(),0);
  await requestsPanel.locator('[data-filter="status"]').focus({preventScroll:true});
  assert.equal(await requestsPanel.locator('option[value="added"]').count(),1);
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
  await cli.locator('[data-action="launch-cli"]').waitFor();
  assert.equal(await cli.evaluate(() => window.calls.some(([command]) => command === "gate_cli_launch")),false);
  await cli.locator('[data-action="launch-cli"]').click();
  await called(cli,"gate_cli_launch");
  assert.equal(await cli.evaluate(() => window.calls.find(([command]) => command === "gate_cli_launch")?.[1]?.sandbox),"read-only");
  pass("cli-confirmation","单次确认同时说明项目、模型和只读工作区，确认前不启动");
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
  for (const route of ['requests','cli','settings']) {
    await menu.locator(`.ccv-quick-menu button[data-route="${route}"]`).click();
    await called(menu,'gate_navigate',route);
    await menu.evaluate(()=>{window.fixtureState.route='more';});
  }
  const settings = await open("panel",484,648,"settings",{preferences:{...fixture.preferences,orbVisible:false}});
  await settings.locator('[data-m4-change="orbVisible"],input[name="orbVisible"]').check();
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
  assert.match(await pinnedBar.locator('[data-route="context"]').getAttribute("aria-label"), /已固定/);
  assert.equal(await pinnedBar.locator(".ccv-context-symbol > svg + svg").isVisible(),true);
  assert.equal(await pinnedBar.locator(".ccv-topbar").boundingBox().then(box=>box.height),24);
  assert.deepEqual(await clipped(pinnedBar),[]);
  await shot(pinnedBar,"08-标题区完整控制条.png");
  await pinnedBar.locator('.ccv-rail-unpin').click();
  await called(pinnedBar,'gate_unpin');
  pass("caption-settings","24 DIP 标题区控制条、人工固定图标、X/Y 偏移保存和重置");

  const sizes = [440,480,520,355].map(width => [width,'zh-CN','light']);
  const languageThemes = ['zh-CN','zh-TW','en'].flatMap(locale => ['light','dark'].map(theme => [484,locale,theme]));
  for (const [width,locale,theme] of [...sizes,...languageThemes]) {
    const responsive = await open("panel",width,648,"context",{preferences:{...fixture.preferences,locale,theme}});
    await responsive.locator(".m2-session").waitFor();
    assert.equal(await responsive.locator('html').getAttribute('data-theme'),theme);
    assert.ok(await responsive.locator('.m2-panel-scroll').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await responsive.locator('.m2-overview dd .ccv-precision summary').press('Space');
    assert.ok(await responsive.locator('.m2-panel-scroll').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await responsive.context().close();
  }
  pass("panel-widths","355、440、480、520px 与三语双主题 484px，展开精确金额后仍无横向滚动");

  const paused = await open("panel",484,520,"requests");
  await paused.locator('[data-filter="sort"]').selectOption('tokens');
  await paused.locator('[data-action="next-page"]').click();
  const pausedAt = await paused.evaluate(() => {
    document.querySelector('.m2-panel-scroll').scrollTop = 180;
    window.CCV_SURFACE_VISIBLE = false;
    window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:false}));
    return window.calls.filter(([command])=>command==='gate_snapshot').length;
  });
  await paused.waitForTimeout(650);
  assert.equal(await paused.evaluate(()=>window.calls.filter(([command])=>command==='gate_snapshot').length),pausedAt,
    'A natively hidden compact panel stops invoking its periodic snapshot.');
  const savedSurface = await paused.evaluate(()=>window.savedSurface);
  assert.equal(savedSurface?.hostGeneration,7);
  assert.equal(savedSurface?.state?.filters?.sort,'tokens');
  assert.equal(savedSurface?.state?.scroll?.requests,180);
  await paused.evaluate(() => {
    window.CCV_SURFACE_VISIBLE = true;
    window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:true}));
  });
  await paused.waitForFunction(count=>window.calls.filter(([command])=>command==='gate_snapshot').length>count,pausedAt);
  await paused.context().close();
  const rebuiltPanel = await open("panel",484,520,"requests",{savedSurface});
  await rebuiltPanel.waitForFunction(()=>document.querySelector('[data-filter="sort"]')?.value==='tokens'
    && document.querySelector('.m2-panel-scroll')?.scrollTop===180);
  assert.equal(await rebuiltPanel.locator('.m2-records > li').count(),requests.length);
  await rebuiltPanel.context().close();
  pass("compact-lifecycle","隐藏立即停止快照，恢复立即取数，重新挂载保留筛选、分页和滚动位置");

  const control = await browser.newPage({viewport:{width:366,height:336}});
  control.on('pageerror',error=>errors.push(error.message));
  await control.route('**/*', entry=>entry.request().url().startsWith(new URL(url).origin) ? entry.continue() : entry.abort());
  await control.addInitScript(() => {
    window.controlCalls = [];
    window.CCV_GATE = {surface:location.hash === '#notice' ? 'notice' : 'control'};
    let state = 'paused';
    window.CCV_PREVIEW = {invoke:async (name,args)=>{
      if (name === 'gate_control_snapshot') return {state,preferences:{locale:'zh-CN'}};
      if (name === 'gate_control_action') {
        window.controlCalls.push(args.action);
        if (args.action === 'resume') state = 'following';
      }
    }};
  });
  const controlUrl = new URL('control.html',url).toString();
  await control.goto(controlUrl);
  await control.getByText('已暂停会话采集',{exact:true}).waitFor();
  await shot(control,'P2-启停控制.png');
  await control.getByRole('button',{name:'恢复采集'}).click();
  await control.getByText('已跟随 Codex',{exact:true}).waitFor();
  await control.getByRole('button',{name:'打开工作台'}).click();
  assert.deepEqual(await control.evaluate(()=>window.controlCalls),['resume','workspace']);
  await control.goto(controlUrl+'#notice');
  await control.reload();
  await control.getByText('圆球已隐藏',{exact:true}).waitFor();
  await control.getByRole('button',{name:'撤销'}).click();
  assert.deepEqual(await control.evaluate(()=>window.controlCalls),['restore-orb']);
  await control.close();
  pass('control-render','控制面板状态、打开工作台、恢复采集与隐藏圆球撤销');
  assert.deepEqual(await clipped(bar),[]);
  const englishBar = await open('bar',338,24,'context',{preferences:{...fixture.preferences,locale:'en'}});
  assert.deepEqual(await clipped(englishBar),[]);
  const compactPin = await open('bar',218,24,'context',{barMode:'compact',identity:{...fixture.identity,status:'pinned'}});
  await compactPin.locator('.ccv-rail-unpin').waitFor();
  assert.deepEqual(await clipped(compactPin),[]);
  await englishBar.context().close();
  await compactPin.context().close();
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({scope:"production-renderer-with-synthetic-data",passed:true,checks,errors},null,2));
} finally {
  await browser.close();
  await new Promise(resolve=>host.close(resolve));
}
