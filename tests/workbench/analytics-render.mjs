import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {displaySpeed,readHeat,speedCsv,timeRange} from '../../m1-view/analytics.mjs';
import {quotaWindows} from '../../m1-view/quotas.mjs';

const [output, modulePath, executablePath] = process.argv.slice(2);
const {chromium} = createRequire(import.meta.url)(modulePath);
const assets = fileURLToPath(new URL('../../m1-view/', import.meta.url));
const now = Date.now();
const date = ago => new Date(now - 86400000*ago).toISOString();
const models = ['gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna'];
const chats = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
const fixture = {coverage:'complete',days:[],speed:[],sessions:[],quotaAccounts:[],tools:[],commands:[],skills:[]};
for(let day=0;day<120;day++) for(let i=0;i<3;i++) {
  const total = (day%13+2)*(i+6)*5720;
  fixture.days.push({date:date(day).slice(0,10),model:models[i],source:i===2?'cli':'desktop',tier:i===2?'Standard':null,accountId:'acct-1',totals:{totalTokens:total,cachedInputTokens:total*.30,inputTokens:total*.8,outputTokens:total*.2,requests:(day%5)+1}});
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
const script = `import {mountAnalytics} from './analytics.mjs';const data=${JSON.stringify(fixture)};const root=document.querySelector('#content');
window.testCalls=[];window.showRoute=(route,state)=>mountAnalytics(root,{route,data,state,onOpenThread:id=>testCalls.push(['thread',id]),onSettings:patch=>{testCalls.push(['settings',patch]);return patch;},onExport:csv=>{testCalls.push(['export',csv]);return {path:'F:/Viewer/evidence/speed.csv'};}});window.showRoute('speed');`;
const paths = new Set(['daily.css','analytics.css','analytics.mjs','quotas.mjs']);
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
  const page=await browser.newPage({viewport:{width:1340,height:950}});
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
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
  await page.locator('[name="begin"]').fill(date(8).slice(0,10));
  await page.locator('[name="end"]').fill(date(0).slice(0,10));
  await page.locator('[data-form="speed"] button[type="submit"]').click();
  await page.locator('[data-action="speed-clear"]').click();
  assert.equal(await page.locator('.m3a-chart svg').count(),0);
  await page.locator('[data-select="models"]').selectOption(models[2]);
  assert.equal(await page.locator('.m3a-chart svg').count()>0,true);
  checks.push('speed-same-basis-range-model-compare-rank-csv-default');

  await page.evaluate(()=>showRoute('analytics',{heatPeriod:'year'}));
  assert.equal(await page.locator('.m3a-dist li').count(),3);
  await page.locator('[data-state="cache"]').uncheck();
  assert.equal(await page.locator('.m3a-heat-day').count()>7,true);
  await page.locator('.m3a-heat-day').last().click();
  assert.equal(await page.locator('.m3a-heat-day[aria-pressed="true"]').count(),1);
  await page.screenshot({path:path.join(output,'M3-模型分布与活动热力图.png'),fullPage:true});
  await page.locator('.m3a-palette summary').click();
  await page.locator('[data-color-index="4"]').fill('#224466');
  await page.locator('[data-form="palette"] button[type="submit"]').click();
  assert.equal(await page.evaluate(()=>testCalls.at(-1)[1].palette[4]),'#224466');
  checks.push('distribution-cache-heatmap-five-colors');

  await page.evaluate(()=>showRoute('insights'));
  assert.equal(await page.locator('tbody tr').count(),2);
  await page.screenshot({path:path.join(output,'M3-跨会话洞察与档案.png'),fullPage:true});
  await page.locator('[name="archive-search"]').fill('示例项目');
  await page.locator('[name="archive-search"]').press('Tab');
  assert.equal(await page.locator('tbody tr').count(),1);
  await page.locator('button[data-thread]').click();
  assert.deepEqual(await page.evaluate(()=>testCalls.at(-1)),['thread',chats[1]]);
  checks.push('cross-session-archive-filter-open');

  await page.evaluate(()=>showRoute('quota'));
  assert.match(await page.locator('tbody').innerText(),/64%/);
  const expired = page.locator('[data-quota-state="stale"]');
  assert.match(await expired.innerText(),/已过期/);
  assert.doesNotMatch(await expired.innerText(),/2%/);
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
