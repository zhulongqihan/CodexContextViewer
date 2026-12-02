import assert from "node:assert/strict";
import {rolloutLabel, tr} from "../../m1-view/workbench-labels.mjs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {builtins,builtinLayout,moveItem,normalizeLayout,withPreset} from "../../m1-view/workbench-layout.mjs";

const [output,modulePath,edge] = process.argv.slice(2);
assert(output && modulePath && edge,"Pass artifact folder, existing Playwright module and Edge path.");
await fs.mkdir(output,{recursive:true});

assert.equal(builtins.length,5);
assert.equal(builtinLayout().filter(item => item.visible).length,11);
assert.ok(builtinLayout("speed-cost").find(item => item.id === "request-cost").visible);
const pId="p-11111111-1111-4111-8111-111111111111";
const a=withPreset(normalizeLayout(),{action:"create",id:pId,name:"Fixture"});
assert.equal(a.active,pId);
assert.equal(withPreset(a,{action:"rename",id:pId,name:"Revision"}).personal[0].name,"Revision");
assert.equal(withPreset(a,{action:"delete",id:pId}).active,"overview");
assert.equal(moveItem(a.order,"trend","overview")[0].id,"trend");

const moduleLoader=createRequire(import.meta.url);
const {chromium}=moduleLoader(modulePath);
const assets=fileURLToPath(new URL("../../m1-view/",import.meta.url));
const allowed=new Set(["workbench.html","workbench.mjs","workbench.css","workbench-layout.mjs","workbench-cards.mjs","workbench-labels.mjs","analytics.mjs","analytics.css","daily.css","surfaces.mjs","connection.mjs","quotas.mjs","live-dom.mjs","readings.mjs","panel.mjs","m4-settings.mjs","m4-labels.mjs","m4-settings.css"]);
const mime={html:"text/html; charset=utf-8",mjs:"application/javascript; charset=utf-8",css:"text/css; charset=utf-8"};
const host=http.createServer(async(request,response)=>{
  const file=new URL(request.url,"http://127.0.0.1").pathname.slice(1)||"workbench.html";
  if(!allowed.has(file)){response.writeHead(404).end();return;}
  try {const bytes=await fs.readFile(path.join(assets,file));response.writeHead(200,{"Content-Type":mime[file.split(".").pop()]}).end(bytes);}
  catch {response.writeHead(404).end();}
});
await new Promise(resolve=>host.listen(0,"127.0.0.1",resolve));
const url=`http://127.0.0.1:${host.address().port}/workbench.html`;
const browser=await chromium.launch({executablePath:edge,args:["--disable-crash-reporter","--no-first-run","--disable-background-networking"]});
const artifacts={};
const checks=[];
const errors=[];
const pass=(id,detail)=>{checks.push({id,detail});};
const observedTerms={
  user:["用户输入","使用者輸入","User input"], assistant:["最终回复","最終回覆","Assistant response"],
  thinking:["推理记录","推理記錄","Reasoning records"], injected:["注入的上下文","注入的上下文","Injected context"],
  "tool-result":["工具结果","工具結果","Tool result"], "reasoning-metadata":["推理元数据","推理中繼資料","Reasoning metadata"],
  "context-injected":["已注入上下文","已注入上下文","Context injected"], "context-compacted":["已压缩上下文","已壓縮上下文","Context compacted"],
  observed:["已观测","已觀測","Observed"], "observed-child":["已观测到子代理","已觀測到子代理","Child observed"],
};
for(const [index,locale] of ["zh-CN","zh-TW","en"].entries()){
  for(const [value,expected] of Object.entries(observedTerms)) assert.equal(rolloutLabel(value,key=>tr(locale,key)),expected[index]);
  assert.equal(rolloutLabel("读取配置",key=>tr(locale,key)),"读取配置");
}
const date=index=>new Date(Date.parse("2026-11-30T20:05:00+08:00")+index*60_000).toISOString();
const rolloutLabels={user:"user",assistant:"assistant",tool:"tool-result",injected:"context-injected",system:"context-compacted",thinking:"reasoning-metadata"};
const ids=Object.keys(rolloutLabels);
const trend=Array.from({length:17},(_,i)=>({
  step:i+1,turn:i+1,contextTokens:73700+i*2810-(i>=10?22100:0),contextWindow:275000,totalTokens:84000+i*3840,inputTokens:3720+i*120,outputTokens:312+i*14,deltaTokens:i===10?-19290:2810,compaction:i===10,at:date(i),latencyMs:8100+i*300
}));
const trace=Array.from({length:29},(_,i)=>({
  sequence:i+1,turn:Math.floor(i/3)+1,at:date(i),category:ids[i%ids.length],
  label:i===2?"读取配置":rolloutLabels[ids[i%ids.length]],
  bytes:800 + i*110,estimatedTokens:290+i*33,durationMs:i%3===0 ? 620+i*57 : null,status:"observed",
}));
const counts={user:5,files:3,tools:4,commands:3,changes:2,agents:2,attachments:1};
const requests=Array.from({length:12},(_,i)=>({
  id:"request-"+i,turn:i+1,at:date(i),model:i%2 ? "gpt-6.2-sol" : "codex-fixture-long-reasoning-development-2026-12-build",totalTokens:2800+i*121,
  inputTokens:2220+i*81,cachedInputTokens:i===3?null:620+i*24,outputTokens:580+i*40,
  estimatedUsd:i===3?null:i===0?0:0.0387+i*0.0012,unpricedReason:i===3?"model-price-unknown":null,cacheSavingsUsd:i===3?null:0.00654+i*0.0002,latencyMs:8270+i*351,
}));
const speed=trend.map(row=>({turn:row.turn,latencyMs:row.latencyMs,tokensPerSecond:95+row.turn*2,timeToFirstTokenMs:490,basis:"client-observed-turn"}));
const fixture={
  mode:"workspace",expanded:true,route:"context",summaryPinned:false,hostGeneration:1,scope:{alias:"A",windowGeneration:1,bindingGeneration:5,bound:true,status:"bound",paneScope:"unknown"},
  preferences:{theme:"light",locale:"zh-CN"},hostTheme:"light",viewState:{filters:{},scroll:{},selectedTurn:null},
  identity:{status:"bound",threadId:"11111111-1111-4111-8111-111111111111",rolloutRevision:1,bindingGeneration:5,usage:{contextTokens:118660,contextWindow:275000,totalTokens:201442,inputTokens:47420,cachedInputTokens:12700,outputTokens:5810,sampledAt:date(17)},
    activity:{model:"gpt-6.2-sol",requests,totals:{inputTokens:47420,cachedInputTokens:12700,outputTokens:5810,totalTokens:53230,estimatedUsd:.5321,cacheSavingsUsd:.09506,pricedRequests:11,unpricedRequests:1,missingRateRequests:1,requests:12},pricing:{version:"2026-12-01-standard"},speed:speed.at(-1),speedSamples:speed,
      changes:[{kind:"model_change",at:date(1),from:"codex-fixture-a",to:"codex-fixture-b"},{kind:"compaction",deltaTokens:-19290,at:date(10)}]}},
  diagnostics:{counts,trace,context:{categories:ids.map(category=>({category,count:trace.filter(row=>row.category===category).length,estimatedTokens:trace.filter(row=>row.category===category).reduce((sum,row)=>sum+row.estimatedTokens,0)})),entries:trace,estimated:true},
    trend,turns:trend,files:[{kind:"read",name:"src/main.rs",turn:2,at:date(2)},{kind:"write",name:"tests/main.rs",turn:3,at:date(3)},{kind:"search",name:"设计文档",turn:4,at:date(4)}],
    commands:[{label:"构建命令 · 参数已脱敏",status:"succeeded",turn:5,at:date(5),durationMs:1810,exitCode:0},{label:"验收命令 · 参数已脱敏",status:"failed",turn:8,at:date(8),durationMs:2900,exitCode:1},{label:"等待后台任务",status:"running",background:true,turn:9,at:date(9)}],
    agents:[{id:"agent-1",label:"分析代理",status:"succeeded",turn:5,at:date(5)},{id:"agent-2",label:"agent",status:"spawned",relationship:"observed-child",turn:6,at:date(6)},{id:"agent-3",label:"agent",status:"failed",turn:7,at:date(7)}],
    attachments:[{kind:"image",mime:"image/png",bytes:48201,estimatedTokens:null,turn:1}],technical:{model:"gpt-6.2-sol",mode:"desktop",source:"rollout",coverage:"complete",hostVersion:"26.1120.6357.0",localAttachmentRead:false},truncated:false},
  analytics:{ledger:{requests,coverage:"complete"},models:[],speeds:[]},
};
async function openPage(options={}) {
  const page=await browser.newPage({viewport:options.viewport??{width:1510,height:920},deviceScaleFactor:1});
  page.setDefaultTimeout(8000);
  await page.route("**/*",entry=>entry.request().url().startsWith(`http://127.0.0.1:${host.address().port}/`)?entry.continue():entry.abort());
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(({fixture,options})=>{
    const state=Object.assign(structuredClone(fixture),options.state??{});
    if(localStorage.getItem("fixture-layout")) state.workbenchLayout=JSON.parse(localStorage.getItem("fixture-layout"));
    window.CCV_GATE={surface:state.mode,windowAlias:"A"};
    window.ccvFixture=state;
    window.ccvCalls=[];
    window.savedSurface=options.savedSurface??null;
    let cacheReady=!options.coldArchive;
    window.makeArchiveCacheReady=()=>{ cacheReady=true; };
    window.CCV_PREVIEW={invoke:async(command,payload)=>{
      window.ccvCalls.push({command,payload});
      if(command==="gate_m3_snapshot") return structuredClone(state);
      if(command==="gate_surface_state"){
        if(payload?.state)window.savedSurface=structuredClone(payload);
        return structuredClone(window.savedSurface);
      }
      if(command==="gate_m3_analytics"){
        const threadId="22222222-2222-4222-8222-222222222222";
        if(payload.query.route==="insights"){
          const response={revision:3,archive:{items:[{threadId,project:"历史示例",preview:"合成预览",model:"demo",sampledAt:"2026-11-30T21:00:00Z",totals:{totalTokens:0}}],page:1,count:1,lastPage:1}};
          if(!cacheReady && options.delayArchiveQuery) return new Promise(resolve=>{
            window.finishArchiveQuery=()=>{ cacheReady=true; resolve(response); };
          });
          if(!cacheReady) return {loading:true};
          return response;
        }
        return {revision:1};
      }
      if(command==="gate_m3_archive_preview"){
        if(!cacheReady) throw new Error("local-session-not-found");
        return {project:"历史示例",preview:"合成预览",model:"demo",sampledAt:"2026-11-30T21:00:00Z",totals:{totalTokens:0}};
      }
      if(command==="gate_m3_action"){
        const {action,route,state:update}=payload;
        if(action==="navigate"){state.route=route; if(update) state.viewState=structuredClone(update);}
        if(action==="pin-archive"){state.route=route;state.identity={...state.identity,status:"pinned",threadId:update.threadId};}
        if(action==="save-state") state.viewState=structuredClone(update);
        if(action==="save-layout"){
          state.workbenchLayout=structuredClone(update);
          localStorage.setItem("fixture-layout",JSON.stringify(update));
          return {ok:true,layout:update};
        }
        if(action==="toggle-summary") state.summaryPinned=!state.summaryPinned;
        if(action==="collapse") state.expanded=false;
        if(action==="expand") state.expanded=true;
        return {ok:true};
      }
      throw new Error("unexpected command");
    }};
  },{fixture,options});
  await page.goto(url);
  const readySelector = options.state?.scope?.bound === false ? ".wb-missing h2"
    : options.state?.route === "insights" ? ".wb-analytics-mount" : ["requests","tokens"].includes(options.state?.route) ? ".wb-handoff h2" : "#wb-module-overview";
  await page.waitForSelector(readySelector);
  return page;
}
async function screenshot(page,name,locator) {
  const file=path.join(output,name+".png");
  if(locator) await locator.screenshot({path:file,animations:"disabled"});
  else await page.screenshot({path:file,fullPage:true,animations:"disabled"});
  artifacts[name]=file;
}

try {
  const page=await openPage();
  const action=(name,selector="")=>page.locator(`[data-action="${name}"]${selector}`);
  const cards=page.locator("[data-module]");
  assert.equal(await cards.count(),11);
  assert.equal(await action("copy-link").count(),1);
  assert.equal(await page.evaluate(()=>window.ccvCalls.some(row=>row.payload?.action==="copy-link")),false);
  pass("default-layout","默认总览 11 张卡，包含六个定位入口，复制不会自动写入剪贴板。");

  await action("quick-layout",'[data-value="debug"]').click();
  assert.equal(await page.evaluate(()=>window.ccvFixture.workbenchLayout.active),"debug");
  await action("quick-layout",'[data-value="overview"]').click();
  assert.equal(await cards.count(),11);
  await action("layout").click();
  assert.equal(await page.locator("[data-layout-item]").count(),12);
  const footer=page.locator(".wb-drawer-actions");
  assert.equal(await footer.evaluate(el=>innerHeight-el.getBoundingClientRect().bottom<=10),true);
  assert.equal(await page.locator(".wb-presets button").count(),5);
  await action("preset",'[data-value="speed-cost"]').click();
  assert.equal(await page.locator(".wb-layout-preview").getByText("单次请求费用与缓存节省").count(),1);
  await action("preset",'[data-value="overview"]').click();
  await page.locator('[data-layout-visible="request-cost"]').check();
  await page.locator('[data-layout-span="request-cost"]').selectOption("3");
  await action("ask-create").click();
  await page.getByRole("textbox",{name:"预设名称"}).fill("实机工作台");
  await action("submit-prompt").click();
  await action("ask-rename").click();
  await page.getByRole("textbox",{name:"预设名称"}).fill("今日工作台");
  await action("submit-prompt").click();
  await page.getByRole("button",{name:"上移 · 单次请求费用与缓存节省"}).click();
  await action("ask-overwrite").click();
  await action("submit-prompt").click();
  await action("ask-create").click();
  await page.getByRole("textbox",{name:"预设名称"}).fill("备用工作台");
  await action("submit-prompt").click();
  await page.getByRole("button",{name:"上移 · 备用工作台"}).click();
  assert.match(await page.locator(".wb-preset-personal").first().innerText(),/备用工作台/);
  await action("apply-layout").click();
  assert.equal(await cards.count(),12);
  assert.match(await page.locator("#wb-module-request-cost").getAttribute("class"),/wb-span-3/);

  await page.reload(); await page.waitForSelector("#wb-module-request-cost");
  const cost=page.locator("#wb-module-request-cost");
  await cost.getByRole("button",{name:"下一页"}).click();
  assert.match(await cost.locator(".wb-pager").innerText(),/2 \/ 2/);
  await cost.getByRole("button",{name:"上一页"}).click();
  assert.match(await cost.innerText(),/\$0\.53/);
  const costPrecision = cost.locator('.wb-metrics details').filter({hasText:'$0.53'});
  await costPrecision.locator('summary').press('Enter');
  assert.match(await costPrecision.innerText(),/0\.5321/);
  await costPrecision.locator('summary').press('Enter');
  assert.match(await page.locator('#wb-module-overview').innerText(),/156K/);
  await cost.locator('[data-filter="costPrice"]').selectOption("missing");
  assert.match(await cost.locator("tbody").innerText(),/缺费率/);
  await cost.locator('[data-filter="costPrice"]').selectOption("");
  assert.match(await cost.locator("th").allTextContents().then(values=>values.join("|")),/输入／缓存／输出/);
  await cost.getByRole("button",{name:"下一页"}).click();
  assert.match(await cost.locator("tbody").innerText(),/2,220 \/ 620 \/ 580/);
  assert.match(await cost.locator("tbody").innerText(),/USD\s0\.00/);
  await cost.getByRole("button",{name:"上一页"}).click();
  await screenshot(page,"02-CTX-25费用与缓存",cost);

  await page.setViewportSize({width:1560,height:930});
  await page.evaluate(()=>document.querySelector(".wb-scroll").scrollTop=0);
  const gridHeight=await page.locator(".wb-scroll").evaluate(el=>el.scrollHeight + 60);
  await page.setViewportSize({width:1560,height:gridHeight});
  assert.equal(await page.locator("[data-module]").evaluateAll(elements=>elements.every(item=>item.getBoundingClientRect().bottom < innerHeight)),true);
  await screenshot(page,"01-独立全页12模块");
  await page.setViewportSize({width:1510,height:930});
  pass("layout-presets-and-cost","5 套预设、12 个模块、尺寸、个人命名与覆盖、重新载入及独立费用卡分页。");

  const anatomy=page.locator("#wb-module-anatomy");
  for(const [category,card] of [["user","anatomy"],["files","files"],["tools","anatomy"],["commands","commands"],["changes","changes"],["agents","agents"]]){
    await action("jump",`[data-value="${category}"]`).click();
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.module),card);
    if(category==="tools"){
      assert.equal(await anatomy.locator('[data-filter="anatomyCategory"]').inputValue(),"tool");
      assert.equal(await anatomy.locator('details[open]').getAttribute('data-tree-key'),"tool");
      assert.equal(await anatomy.locator('details').count(),1);
      assert.match(await anatomy.innerText(),/工具结果/);
    }
  }
  const agents=page.locator("#wb-module-agents");
  assert.match(await agents.innerText(),/已观测到子代理/);
  assert.match(await agents.innerText(),/进行中[\s\S]*已完成[\s\S]*需关注/);
  await anatomy.getByRole("button",{name:"顺序切片"}).click();
  await anatomy.locator('[data-filter="anatomyCategory"]').selectOption("");
  await anatomy.locator('[data-filter="anatomySearch"]').fill("读取");
  await anatomy.getByText("读取配置").first().waitFor();
  await screenshot(page,"03-上下文解剖",anatomy);
  const detailsTrigger=anatomy.getByRole("button",{name:"查看明细"}).first();
  await detailsTrigger.click();
  const eventDetail=page.getByRole("dialog",{name:"明细"});
  await eventDetail.waitFor();
  assert.match(await eventDetail.innerText(),/已观测/);
  await page.keyboard.press("Escape");
  assert.equal(await detailsTrigger.evaluate(el=>document.activeElement===el),true);
  const traceCard=page.locator("#wb-module-trace");
  await traceCard.locator('[data-filter="traceCategory"]').selectOption("");
  assert.match(await traceCard.innerText(),/推理元数据/);
  assert.match(await traceCard.innerText(),/已注入上下文/);
  assert.match(await traceCard.innerText(),/已压缩上下文/);
  assert.doesNotMatch(await traceCard.innerText(),/reasoning-metadata|tool-result|context-injected|context-compacted|observed/);
  await traceCard.locator('[data-filter="traceGroup"]').selectOption("duration");
  await screenshot(page,"04-执行轨迹",traceCard);
  pass("six-pills-and-diagnostics","六个总览入口滚动聚焦目标，工具入口只筛上下文解剖工具分类。分类树、顺序切片、脱敏文本检索、详情和耗时排序通过。");
  pass("rollout-localization","采集器的分类、固定事件标记、状态、子代理关系通过三语核对，并复查卡片和详情实际文字。");

  const files=page.locator("#wb-module-files");
  assert.match(await files.innerText(),/src\/main\.rs/);
  assert.match(await files.innerText(),/tests\/main\.rs/);
  const commands=page.locator("#wb-module-commands");
  await commands.locator('input[type="search"]').fill("后台");
  await page.evaluate(() => {
    window.keepFocus=document.activeElement;
    window.ccvFixture.identity.usage.contextTokens+=21;
  });
  await page.waitForFunction(()=>document.querySelector("#wb-module-overview")?.innerText.includes("118,681") ||
    document.querySelector("#wb-module-overview progress")?.value === 118681);
  assert.equal(await commands.locator('input[type="search"]').inputValue(),"后台");
  assert.equal(await page.evaluate(()=>window.keepFocus===document.activeElement),true);
  await commands.locator('input[type="search"]').fill("");
  await commands.locator('[data-filter="commandStatus"]').selectOption("slow");
  assert.match(await commands.locator(".wb-activity-list").innerText(),/验收命令/);
  assert.doesNotMatch(await commands.locator(".wb-activity-list").innerText(),/构建命令/);
  await commands.locator('[data-filter="commandSlow"]').selectOption("1000");
  assert.match(await commands.locator(".wb-activity-list").innerText(),/构建命令/);
  await commands.getByRole("searchbox",{name:"搜索脱敏命令"}).fill("后台");
  await commands.getByText("没有符合筛选的记录").waitFor();
  await commands.getByRole("button",{name:"清除筛选"}).click();
  assert.equal(await commands.locator(".wb-activity-list .wb-record").count(),3);
  assert.equal(await commands.locator('[data-filter="commandSlow"]').inputValue(),"2000");
  await commands.locator('[data-filter="commandStatus"]').selectOption("background");
  assert.match(await commands.locator(".wb-activity-list").innerText(),/等待后台任务/);
  pass("command-audit","脱敏命令支持失败、耗时 ≥2 秒、后台、搜索与清除筛选。");

  await action("history").first().click();
  const history=page.getByRole("dialog",{name:"历史与轮次"});
  await history.getByRole("button",{name:"17",exact:true}).click();
  assert.match(await history.innerText(),/首字时延/);
  await history.getByRole("button",{name:"下一页"}).click();
  await history.getByRole("button",{name:"回到最新"}).click();
  await history.getByRole("button",{name:"17",exact:true}).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await history.count(),0);
  pass("turn-history","历史抽屉按轮次定位、分页、回最新，细节含上下文、首字与速度。");

  await action("layout").click();
  await page.locator('[data-layout-visible="anatomy"]').uncheck();
  await action("apply-layout").click();
  assert.equal(await anatomy.count(),0);
  const userPill=action("jump",'[data-value="user"]');
  await userPill.click();
  await anatomy.getByText("临时查看",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.module),"anatomy");
  assert.equal(await page.evaluate(()=>window.ccvFixture.workbenchLayout.order.find(item=>item.id==="anatomy").visible),false);
  await anatomy.getByRole("button",{name:"返回总览"}).click();
  assert.equal(await anatomy.count(),0);
  assert.equal(await userPill.evaluate(el=>el===document.activeElement),true);
  await action("layout").click();
  for(let remaining=2;remaining>0;remaining--){
    await action("ask-delete").first().click();
    await action("submit-prompt").click();
  }
  await action("apply-layout").click();
  assert.equal(await page.evaluate(()=>window.ccvFixture.workbenchLayout.personal.length),0);
  pass("module-conceal-and-reset","隐藏目标可临时查看再返回总览，原布局保留。个人预设删除经过确认。");

  await page.locator(".wb-menu summary").click();
  await action("copy-link").click();
  await page.getByText("已复制会话链接").waitFor();
  await page.locator(".wb-menu summary").evaluate(el=>{el.parentElement.open=true;});
  await action("companion").click();
  assert.equal(await page.evaluate(()=>window.ccvCalls.some(call=>call.payload?.action==="companion"&&call.payload.route==="context"&&call.payload.state?.filters?.anatomyCategory==="user")),true);
  pass("bridge-state","复制由点击触发，切伴生视图携带路由、筛选、滚动及轮次字段。");

  const transfer=await openPage({state:{route:"requests",viewState:{filters:{status:"all",sort:"duration"},usageView:"requests",costMode:"matchedMode",page:20,selectedTurn:"7",scroll:{context:180}}}});
  assert.equal(await transfer.locator('.wb-handoff [data-filter="sort"]').inputValue(),"duration");
  await transfer.locator(".wb-menu summary").click();
  await transfer.locator('[data-action="compact"]').click();
  assert.equal(await transfer.evaluate(()=>window.ccvCalls.some(({payload})=>payload?.action==="compact" && payload.route==="requests" && payload.state.usageView==="requests" && payload.state.page===20 && payload.state.filters.sort==="duration" && payload.state.selectedTurn==="7")),true);
  pass("same-route-handoff","请求路由、筛选、分页和轮次保留至浮层返回。");
  const explicitTransfer=await openPage({
    state:{route:"requests",surfaceHandoff:true,viewState:{filters:{sort:"duration"}}},
    savedSurface:{route:"requests",state:{filters:{sort:"cost"}}},
  });
  assert.equal(await explicitTransfer.locator('.wb-handoff [data-filter="sort"]').inputValue(),"duration",
    "An explicit handoff overrides the remembered state for the destination window.");
  await explicitTransfer.evaluate(()=>{
    window.ccvFixture.viewState={filters:{sort:"tokens"}};
    window.dispatchEvent(new Event('ccv-m3-opened'));
  });
  await explicitTransfer.waitForFunction(()=>document.querySelector('.wb-handoff [data-filter="sort"]')?.value==='tokens');
  await explicitTransfer.close();

  const side=await openPage({viewport:{width:484,height:760},state:{mode:"companion",preferences:{theme:"dark",locale:"en"}}});
  const columns=await side.locator(".wb-grid").evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length);
  assert.equal(columns,1);
  assert.equal(await side.locator(".wb-nav").evaluate(el=>getComputedStyle(el).display),"flex");
  assert.equal(await side.locator(".wb-nav > button").count(),3);
  await side.locator('[data-action="side-requests"]').click();
  await side.locator(".wb-handoff .wb-table-wrap").waitFor();
  assert.equal(await side.locator(".wb-handoff td .ccv-value").evaluateAll(nodes => nodes.length > 0 &&
    nodes.every(node => getComputedStyle(node).whiteSpace === 'nowrap')),true);
  const sideImage=path.join(output,"P1-伴生窄栏484.png");
  await side.screenshot({path:sideImage,animations:"disabled"});
  artifacts["P1-伴生窄栏484"]=sideImage;
  await side.locator('[data-action="side-chat"]').click();
  assert.equal(await side.locator("html").getAttribute("data-theme"),"dark");
  assert.equal(await side.getByRole("heading",{name:"Workbench",exact:true}).count(),1);
  assert.equal(await side.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
  await side.getByRole("button",{name:"Return to chat"}).click();
  await side.getByRole("button",{name:"Close companion"}).click();
  assert.equal(await side.evaluate(() => window.ccvCalls.some(call => call.payload?.action === "return-host")
    && window.ccvCalls.some(call => call.payload?.action === "close-companion")),true);
  await side.getByText("More",{exact:true}).click();
  await side.getByRole("button",{name:"Collapse"}).click();
  await side.getByRole("button",{name:"Expand"}).waitFor();
  assert.equal(await side.locator(".wb-body").isVisible(),false);
  await side.getByRole("button",{name:"Expand"}).click();
  await side.getByRole("heading",{name:"Workbench",exact:true}).waitFor();
  await side.evaluate(() => { window.ccvFixture.companionNeedsSpace=true; window.ccvFixture.expanded=false; });
  await side.getByText("Limited space",{exact:true}).waitFor();
  await side.getByRole("button",{name:"Full workbench"}).click();
  assert.equal(await side.evaluate(() => window.ccvCalls.some(call => call.payload?.action === "workspace")),true);
  pass("companion-width","485 px 单列无横向溢出，归还聊天焦点与关闭分别触发，窄摘要能一键打开工作台。");

  const handoff=await openPage({state:{route:"tokens"}});
  await handoff.locator('.wb-handoff [data-action="jump"][data-target="request-cost"]').click();
  await handoff.locator('#wb-module-request-cost').getByText("临时查看",{exact:true}).waitFor();
  const unknown=await openPage({state:{scope:{alias:"B",bound:false,status:"unknown"},identity:{status:"unknown",reason:"ambiguous"},diagnostics:fixture.diagnostics}});
  assert.equal(await unknown.locator("[data-module]").count(),0);
  await unknown.getByText("发现相似对话",{exact:true}).last().waitFor();
  await unknown.getByRole("button",{name:"选择会话"}).click();
  assert.equal(await unknown.evaluate(() => window.ccvCalls.some(call => call.payload?.action === "compact"
    && call.payload.state.clickSource === "choose-chat")),true);
  pass("unknown-scope","识别歧义时清空旧数据，选择会话按钮直达选择器。");

  await page.locator(".wb-nav").getByRole("button",{name:"跨会话洞察"}).click();
  const open=page.locator("[data-preview-thread]").first();
  await open.click();
  const archive=page.getByRole("dialog",{name:"会话预览"});
  await archive.getByText("历史示例",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.ccvFixture.identity.threadId),"11111111-1111-4111-8111-111111111111");
  assert.equal(await page.evaluate(()=>window.ccvCalls.some(call=>call.payload?.action==="pin-archive")),false);
  await page.keyboard.press("Escape");
  assert.equal(await open.evaluate(el=>el===document.activeElement),true);
  await open.click();
  await archive.getByRole("button",{name:"固定到当前窗口"}).click();
  await page.waitForFunction(()=>window.ccvFixture.identity.status==="pinned");
  assert.equal(await page.evaluate(()=>window.ccvFixture.identity.threadId),"22222222-2222-4222-8222-222222222222");
  pass("archive-preview","只读预览独立保留跟随，点击固定才切换身份。");

  const restoreArchive = {state:{route:"insights"},coldArchive:true,
    savedSurface:{route:"insights",state:{surface:{archiveId:"22222222-2222-4222-8222-222222222222"}}}};
  const coldArchive=await openPage(restoreArchive);
  assert.equal(await coldArchive.evaluate(()=>window.ccvCalls.filter(call=>call.command==="gate_m3_archive_preview").length),0,
    "A restored archive waits for the analytics cache before requesting the detail.");
  await coldArchive.evaluate(()=>window.makeArchiveCacheReady());
  await coldArchive.getByRole("dialog",{name:"会话预览"}).getByText("历史示例",{exact:true}).waitFor();
  assert.equal(await coldArchive.evaluate(()=>window.ccvCalls.filter(call=>call.command==="gate_m3_archive_preview").length),1);
  await coldArchive.close();
  const abandonedArchive=await openPage({...restoreArchive,delayArchiveQuery:true});
  await abandonedArchive.locator('.wb-nav [data-value="context"]').click();
  await abandonedArchive.locator('#wb-module-overview').waitFor();
  await abandonedArchive.evaluate(()=>window.finishArchiveQuery());
  assert.equal(await abandonedArchive.getByRole("dialog",{name:"会话预览"}).count(),0);
  assert.equal(await abandonedArchive.evaluate(()=>window.ccvCalls.some(call=>call.command==="gate_m3_archive_preview")),false);
  await abandonedArchive.close();
  pass("archive-cold-restore","缓存重新加载后恢复档案预览，已切页时丢弃迟到响应。");

  const lifecycle=await openPage({viewport:{width:1240,height:700}});
  const traceFilter=lifecycle.locator('#wb-module-trace input[data-filter="traceSearch"]');
  await traceFilter.fill('合成');
  const detail=lifecycle.locator('#wb-module-anatomy details[data-tree-key="tool"]');
  await detail.locator('summary').click();
  await lifecycle.evaluate(()=>{
    document.querySelector('.wb-scroll').scrollTop=170;
    window.CCV_SURFACE_VISIBLE=false;
    window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:false}));
  });
  const savedSurface=await lifecycle.evaluate(()=>window.savedSurface);
  assert.equal(savedSurface?.hostGeneration,1);
  assert.equal(savedSurface?.state?.filters?.traceSearch,'合成');
  const rebuilt=await openPage({viewport:{width:1240,height:700},savedSurface});
  await rebuilt.waitForFunction(()=>document.querySelector('#wb-module-trace input[data-filter="traceSearch"]')?.value==='合成'
    && document.querySelector('#wb-module-anatomy details[data-tree-key="tool"]')?.open
    && document.querySelector('.wb-scroll')?.scrollTop===170);
  await rebuilt.locator('.wb-nav button[data-value="insights"]').click();
  await rebuilt.locator('[data-preview-thread]').waitFor();
  const counts=await rebuilt.evaluate(()=>{
    window.CCV_SURFACE_VISIBLE=false;
    window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:false}));
    return ['gate_m3_snapshot','gate_m3_analytics'].map(name=>window.ccvCalls.filter(call=>call.command===name).length);
  });
  await rebuilt.waitForTimeout(2100);
  assert.deepEqual(await rebuilt.evaluate(()=>['gate_m3_snapshot','gate_m3_analytics']
    .map(name=>window.ccvCalls.filter(call=>call.command===name).length)),counts,
    'A natively hidden workbench stops both snapshot and analytics polling.');
  await rebuilt.evaluate(()=>{
    window.CCV_SURFACE_VISIBLE=true;
    window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:true}));
  });
  await rebuilt.waitForFunction(expected=>['gate_m3_snapshot','gate_m3_analytics'].every((name,index)=>
    window.ccvCalls.filter(call=>call.command===name).length>expected[index]),counts,{timeout:800});
  await lifecycle.close();
  await rebuilt.close();
  pass("workbench-lifecycle","隐藏停止全部轮询，重新挂载复原筛选、分类展开与滚动位置，显示后立即恢复取数。");

  assert.deepEqual(errors,[],"Production renderer generated no JS exceptions.");
  process.stdout.write(JSON.stringify({scope:"M3-workbench-renderer-fixture",passed:true,checks,errors,artifacts})+"\n");
}finally{
  await browser.close();
  await new Promise(resolve=>host.close(resolve));
}

