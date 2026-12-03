import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {displaySpeed,readHeat,speedCsv,timeRange,weekDay} from '../../m1-view/analytics.mjs';
import {quotaWindows} from '../../m1-view/quotas.mjs';

const [output, modulePath, executablePath] = process.argv.slice(2);
const {chromium} = createRequire(import.meta.url)(modulePath);
const assets = fileURLToPath(new URL('../../m1-view/', import.meta.url));
const now = Date.now();
const date = ago => new Date(now - 86400000*ago).toISOString();
const dayLabel = ago => new Date(weekDay(date(ago))*86400000).toISOString().slice(0,10);
const models = ['gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna'];
const chats = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
const fixture = {coverage:'complete',days:[],speed:[],sessions:[],quotaAccounts:[],tools:[],commands:[],skills:[]};
for(let day=0;day<120;day++) for(let i=0;i<3;i++) {
  const total = (day%13+2)*(i+6)*5720;
  fixture.days.push({date:dayLabel(day),model:models[i],source:i===2?'cli':'desktop',tier:i===2?'Standard':null,accountId:'acct-1',totals:{totalTokens:total,cachedInputTokens:total*.30,inputTokens:total*.8,outputTokens:total*.2,requests:(day%5)+1}});
  if(day<35) for(let repeat=0;repeat<3;repeat++) fixture.speed.push({model:models[i],sampledAt:date(day),source:i===2?'cli':'desktop',basis:repeat===1?'logged-turn-duration':'client-observed-turn',scope:'turn',tokensPerSecond:82+(i+1)*(2+day%6)*12+repeat*14,timeToFirstTokenMs:675+i*210+day%13*45,latencyMs:10000+i*630+day%17*220});
}
fixture.sessions = [
  {threadId:chats[0],project:'Viewer 工作台',preview:'检查索引的范围与遗漏条件',model:models[0],sampledAt:date(0),source:'desktop',totals:{totalTokens:1376000,estimatedUsd:3.75}},
  {threadId:chats[1],project:'示例项目',preview:'分离样本并校验时间口径',model:models[2],sampledAt:date(2),source:'cli',totals:{totalTokens:215000,estimatedUsd:null}},
];
fixture.quotaAccounts=[{accountId:'acct-1',planType:'Pro',label:'本机账号 1',sampledAt:new Date(now).toISOString(),windows:[
  {pool:'codex',windowMinutes:10080,usedPercent:36,resetsAt:Math.round((now+7200000)/1000)},
  {pool:'codex',windowMinutes:300,usedPercent:98,sampledAt:new Date(now-3600000).toISOString(),resetsAt:Math.round((now-60000)/1000)},
]}];
const quota = fixture.quotaAccounts[0];
assert.equal(quotaWindows(quota, 'auto', now)[0].remaining, 64);
assert.deepEqual(quotaWindows(quota, 'both', now).map(row => row.state), ['stale', 'current']);
assert.equal(quotaWindows(quota, 'short', now)[0].sampledAt, now - 3600000);
assert.equal(quotaWindows(quota, 'week', now + 900001)[0].state, 'stale');
assert.equal(quotaWindows({windows: []}, 'week', now)[0].state, 'missing');
fixture.tools=[{name:'exec_command',count:51},{name:'apply_patch',count:24}];
fixture.commands=[{name:'git',count:29},{name:'cargo',count:19}];
fixture.skills=[{name:'playwright',count:5},{name:'verification-before-completion',count:2}];

const speedState={metric:'speed',aggregation:'median',source:'all',period:'7d'};
const evidence=displaySpeed(fixture.speed,speedState);
assert.equal(evidence.basis,'client-observed-turn');
assert.equal(evidence.rank.reduce((total,row)=>total+row.count,0),42);
assert.equal(displaySpeed(fixture.speed,{...speedState,source:'cli'}).rank.length,1);
assert.equal(readHeat(fixture.days,timeRange('7d')).length,7);
assert.match(speedCsv([{model:'=1+1',value:42,count:1}],speedState,'reported-rate'), /"'=1\+1"/);

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="daily.css"><link rel="stylesheet" href="analytics.css"><style>html,body{height:auto;overflow:visible;background:var(--raised)}main{max-width:1080px;margin:0 auto;padding:28px;color:var(--text);font:14px/1.5 'Segoe UI','Microsoft YaHei UI',sans-serif}</style><main id="content"></main><script type="module" src="fixture.mjs"></script></html>`;
const script = `import {mountAnalytics,weekDay} from './analytics.mjs';const data=${JSON.stringify(fixture)};const root=document.querySelector('#content');
const api={onPreviewThread:id=>testCalls.push(['preview',id]),onPinThread:id=>testCalls.push(['pin',id]),onSettings:patch=>{testCalls.push(['settings',patch]);return patch;},onExport:csv=>{testCalls.push(['export',csv]);return {path:'fixtures/speed.csv'};}};
window.dayLabel=value=>new Date(weekDay(value)*86400000).toISOString().slice(0,10);
window.testCalls=[];let controller, revision=1;
window.renew=()=>{revision++;return controller.refresh();};
window.showRoute=(route,state,extra={})=>{
  controller?.dispose();
  root.replaceChildren();
  if(extra.theme) document.documentElement.dataset.theme=extra.theme;
  const payload=extra.long?{...data,days:[...data.days.filter(row=>![1,2,3].some(ago=>window.dayLabel(Date.now()-86400000*ago)===row.date)),{date:window.dayLabel(Date.now()-86400000),totals:{totalTokens:0,inputTokens:0,outputTokens:0,cachedInputTokens:0,requests:1}},{date:window.dayLabel(Date.now()-86400000*3),totals:{requests:1}},...Array.from({length:10},(_,i)=>{
    const total=i===0?(extra.extreme?900000000000:1250000):28000+i*14000;
    return {date:window.dayLabel(Date.now()),model:i===0?'demo-model-extended-context-balanced-profile-v2':'demo-model-variant-'+i,totals:{totalTokens:total,inputTokens:total*.8,outputTokens:total*.2,cachedInputTokens:total*.28,requests:i+1}};
  })]}:
    extra.speed?{...data,speed:[...data.speed.filter(row=>![1,2].includes(Math.round((Date.now()-Date.parse(row.sampledAt))/86400000))),...Array.from({length:6},(_,i)=>({model:'test-extra-'+i,sampledAt:new Date(),source:'desktop',basis:'client-observed-turn',scope:'turn',tokensPerSecond:i+100}))]}:data;
  const onRequest=extra.paged?async query=>{
    testCalls.push(['query',query]);
    if(query.knownRevision===revision)return {unchanged:true,revision};
    const archive=Array.from({length:55},(_,i)=>({...data.sessions[i%2],threadId:'fixture-'+i,project:i===42?'需要找的旧会话':'会话 '+(i+1)}));
    const found=archive.filter(row=>(!query.search||row.project.includes(query.search))&&(query.source==='all'||row.source===query.source));
    const page=Math.min(query.page,Math.max(1,Math.ceil(found.length/20)));
    return {revision,coverage:'complete',archive:{items:found.slice((page-1)*20,page*20),page,lastPage:Math.ceil(found.length/20),count:found.length,truncated:true}};
  }:undefined;
  controller=mountAnalytics(root,{route,data:extra.paged?{}:payload,state,onRequest,locale:extra.locale??'zh-CN',...api});
};window.showRoute('speed');`;
const paths = new Set(['daily.css','analytics.css','analytics.mjs','quotas.mjs','live-dom.mjs']);
const server = createServer(async(request,response)=>{
  const name=request.url.slice(1);
  if(!name){response.setHeader('Content-Type','text/html; charset=utf-8');response.end(html);return;}
  if(name==='fixture.mjs'){response.setHeader('Content-Type','text/javascript; charset=utf-8');response.end(script);return;}
  if(paths.has(name)) {response.setHeader('Content-Type',name.endsWith('.css')?'text/css':'text/javascript');response.end(await readFile(path.join(assets,name)));return;}
  response.writeHead(404).end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({executablePath,args:['--disable-background-networking']});
const checks=[];
const errors=[];
try {
  const page=await browser.newPage({viewport:{width:1340,height:950},timezoneId:'Asia/Shanghai'});
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await page.evaluate(()=>dayLabel('2026-12-01T18:00:00Z')),'2026-12-02');
  assert.equal(await page.evaluate(()=>dayLabel('2026-12-01')),'2026-12-01');
  await page.locator('.m3a-chart svg').first().waitFor();
  assert.equal(await page.locator('tbody tr').count(),3);
  await page.screenshot({path:path.join(output,'M3-速度走势与排行.png'),fullPage:true});
  await page.locator('[data-state="source"]').selectOption('cli');
  assert.equal(await page.locator('tbody tr').count(),1);
  await page.locator('[data-action="export"]').click();
  assert.match(await page.evaluate(()=>testCalls.at(-1)[1]),/gpt-6-luna/);
  await page.locator('[data-action="speed-default"]').click();
  assert.equal(await page.evaluate(()=>testCalls.at(-1)[1].speedDefault.source),'cli');
  await page.locator('[data-state="period"]').selectOption('custom');
  await page.locator('[name="begin"]').fill(dayLabel(8));
  await page.locator('[name="end"]').fill(dayLabel(0));
  await page.locator('[data-form="speed"] button[type="submit"]').click();
  await page.locator('[data-action="speed-clear"]').click();
  assert.equal(await page.locator('.m3a-chart svg').count(),0);
  await page.locator('[data-select="models"]').selectOption(models[2]);
  assert.equal(await page.locator('.m3a-chart svg').count()>0,true);
  await page.evaluate(()=>showRoute('speed',{models:[...Array.from({length:3},(_,i)=>'test-extra-'+i),'gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna']},{speed:true}));
  assert.equal(await page.locator('[data-remove-model]').count(),6);
  assert.equal(await page.locator('[data-select="models"]').count(),0);
  const trackSegments=await page.locator('.m3a-chart polyline').count();
  assert.ok(trackSegments > 0);
  await page.locator('[data-remove-model="test-extra-0"]').click();
  await page.locator('[data-select="models"]').selectOption('test-extra-3');
  assert.equal(await page.locator('[data-remove-model]').count(),6);
  checks.push('speed-same-basis-range-model-compare-rank-csv-default');

  await page.evaluate(()=>showRoute('analytics',{}, {long:true,extreme:true}));
  assert.equal(await page.locator('.m3a-dist li').count(),9);
  assert.ok(await page.locator('.m3a-dist li').last().innerText().then(x=>x.includes('其他')));
  assert.equal(await page.locator('.m3a-heat-day').count(),30);
  assert.equal(await page.locator('.m3a-heat-day[data-status="zero"]').count(),1);
  assert.equal(await page.locator('.m3a-heat-day[data-status="empty"]').count(),1);
  assert.equal(await page.locator('.m3a-heat-day[data-status="missing"]').count(),1);
  assert.equal(await page.locator('.m3a-heat-key [data-status="missing"]').count(),1);
  assert.equal(await page.locator('.m3a-dist progress').evaluateAll(bars =>
    new Set(bars.map(bar=>bar.getBoundingClientRect().left)).size),1);
  assert.ok(await page.locator('[data-month]').count()>0);
  await page.locator('[data-state="cache"]').uncheck();
  assert.equal(await page.locator('.m3a-heat-day').count()>7,true);
  await page.locator('.m3a-heat-day').last().click();
  assert.equal(await page.locator('.m3a-heat-day[aria-pressed="true"]').count(),1);
  await page.locator('.m3a-palette summary').click();
  await page.locator('[data-color-index="4"]').fill('#224466');
  await page.locator('[data-form="palette"] button[type="submit"]').click();
  assert.equal(await page.evaluate(()=>testCalls.at(-1)[1].palette[4]),'#224466');
  await page.evaluate(()=>showRoute('analytics',{}, {long:true}));
  await page.screenshot({path:path.join(output,'M3-模型分布与活动热力图.png'),fullPage:true});
  checks.push('distribution-cache-heatmap-five-colors');

  await page.evaluate(()=>showRoute('insights'));
  assert.equal(await page.locator('.m3a-archive li').count(),2);
  await page.screenshot({path:path.join(output,'M3-跨会话洞察与档案.png'),fullPage:true});
  await page.locator('[name="archive-search"]').fill('示例项目');
  assert.equal(await page.locator('.m3a-archive li').count(),1);
  await page.locator('button[data-preview-thread]').click();
  assert.deepEqual(await page.evaluate(()=>testCalls.at(-1)),['preview',chats[1]]);
  await page.locator('button[data-pin-thread]').click();
  assert.deepEqual(await page.evaluate(()=>testCalls.at(-1)),['pin',chats[1]]);
  await page.evaluate(()=>showRoute('insights',{}, {paged:true}));
  await page.locator('.m3a-archive li').nth(19).waitFor();
  await page.locator('[data-action="archive-next"]').click();
  await page.locator('[data-key="chat-fixture-20"]').waitFor();
  const search = page.locator('[name="archive-search"]');
  await search.fill('需要找');
  await page.locator('[data-key="chat-fixture-42"]').waitFor();
  await page.evaluate(()=>renew());
  assert.ok(await search.evaluate(node=>node===document.activeElement && node.value==='需要找'));
  await page.locator('[data-action="archive-clear"]').click();
  await page.locator('[data-key="chat-fixture-0"]').waitFor();
  assert.equal(await search.inputValue(),'');
  assert.ok(await page.getByText('档案仅显示最近 2,000 条').isVisible());
  checks.push('cross-session-archive-filter-preview-pin-paged-focus-and-cap');

  await page.evaluate(()=>showRoute('quota'));
  assert.match(await page.locator('.m3a-quota-grid').innerText(),/64%/);
  const expired = page.locator('[data-quota-state="stale"]');
  assert.match(await expired.innerText(),/待更新/);
  assert.match(await expired.innerText(),/上次采样/);
  assert.doesNotMatch(await expired.innerText(),/2%/);
  await page.locator('[data-alias="acct-1"]').click();
  await page.locator('[name="nickname"]').fill('工作账号');
  await page.locator('[data-form="alias"] button[type="submit"]').click();
  await page.getByRole('heading',{name:'工作账号'}).waitFor();
  await page.locator('details summary').click();
  await page.locator('[name="amount"]').fill('0');
  await page.locator('[data-form="subscription"] button[type="submit"]').click();
  assert.equal(await page.evaluate(()=>testCalls.at(-1)[1].subscription.amount),0);
  await page.locator('[data-action="subscription-clear"]').click();
  assert.equal(await page.evaluate(()=>testCalls.at(-1)[1].subscription),null);
  checks.push('quota-accounts-local-subscription-zero-and-clear');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,scope:'synthetic-production-analytics-Edge',checks,errors}));
} finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
