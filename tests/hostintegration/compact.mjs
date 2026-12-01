import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { orbRunModel } from '../../m1-view/surfaces.mjs';

const require = createRequire(import.meta.url);
const [playwright, executablePath] = process.argv.slice(2);
if (!playwright || !executablePath) throw new Error('Specify Playwright package path and Edge binary.');
const { chromium } = require(playwright);
const allowed = new Map([
  ['daily.html','text/html; charset=utf-8'], ['daily.mjs','text/javascript'], ['daily.css','text/css'],
  ['panel.mjs','text/javascript'], ['live-dom.mjs','text/javascript'], ['panel.css','text/css'], ['surfaces.mjs','text/javascript'], ['surfaces.css','text/css'],
  ['quotas.mjs','text/javascript'], ['connection.mjs','text/javascript'], ['readings.mjs','text/javascript'],
  ['m4-settings.mjs','text/javascript'], ['m4-labels.mjs','text/javascript'], ['m4-settings.css','text/css'],
]);
const view = new URL('../../m1-view/',import.meta.url);
const server = createServer(async (request,response) => {
  const file = new URL(request.url,'http://127.0.0.1').pathname.slice(1);
  if (!allowed.has(file)) { response.writeHead(404).end(); return; }
  try { response.writeHead(200, {'content-type':allowed.get(file)}).end(await readFile(fileURLToPath(new URL(file,view)))); }
  catch { response.writeHead(500).end(); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const now = Date.now();
const startedAt = new Date(now - 12_000).toISOString();
const checks = [];
const check = (name, condition) => { assert.ok(condition, name); checks.push(name); };
const runtime = orbRunModel({identity:{status:'bound',activity:{inflight:[{phase:'running',startedAt}]}}}, 'en', now);
check('active orb describes elapsed time without replacing its context reading', runtime?.detail.endsWith('12s') && !('value' in runtime));
check('streaming rate requires a reported same-turn observation', orbRunModel({identity:{status:'bound',activity:{speed:{tokensPerSecond:25},inflight:[{phase:'streaming',startedAt,tokensPerSecond:42}]}}}, 'en', now)?.detail.endsWith('42 tok/s'));
check('unbound and expired dynamic observations disappear', orbRunModel({identity:{status:'unknown',activity:{inflight:[{startedAt}]}}},'en',now) === null
  && orbRunModel({identity:{status:'bound',activity:{inflight:[{startedAt}]}}},'en',now + 1_220_000) === null);

const browser = await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--no-first-run']});
try {
  const page = await browser.newPage({ viewport:{width:484,height:648} });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.addInitScript(({startedAt}) => {
    window.CCV_GATE = {surface:'panel',windowAlias:'A'};
    const state = {route:'context',status:'panel-active',workbenchEnabled:true,summaryPinned:false,scope:{alias:'A',bound:true},identity:{
      bindingGeneration:1,status:'bound',usage:{contextTokens:400,contextWindow:1000,totalTokens:700,cachedInputTokens:300},activity:{requestCount:3,inflight:[{startedAt}]},quota:{windows:[]}},preferences:{locale:'zh-CN',theme:'light'},recent:[]};
    window.calls = [];
    window.makeUnbound = () => { state.identity.status = 'unknown'; state.scope.bound = false; };
    window.reduceSpace = () => { state.companionNeedsSpace = true; };
    window.CCV_PREVIEW = {invoke:async(name,args)=>{
      if (name === 'gate_snapshot') return structuredClone(state);
      if (name === 'gate_navigate') { state.route=args.route; return; }
      if (name === 'gate_m3_action') {
        window.calls.push(args);
        if (args.action === 'companion' && state.companionNeedsSpace) throw new Error('companion-space-unavailable');
        if (args.action === 'toggle-summary') state.summaryPinned = !state.summaryPinned;
        return {ok:true};
      }
    }};
  },{startedAt});
  await page.goto(`${origin}/daily.html`);
  await page.locator('.m2-state.live').waitFor();
  check('compact remains a single card without an aside',await page.locator('aside').count() === 0);
  const openMore = async () => {
    const menu = page.locator('[data-action="toggle-more"]');
    if (await menu.getAttribute('aria-expanded') === 'false') await menu.click();
  };
  await openMore();
  await page.getByRole('button',{name:'固定摘要',exact:true}).click();
  await page.locator('.m2-pinned-summary').waitFor();
  check('summary consumes the active request/context', (await page.locator('.m2-pinned-summary').textContent()).includes('进行中'));
  await page.getByRole('button',{name:'打开右侧伴生视图'}).click();
  await page.getByRole('button',{name:'打开工作台',exact:true}).click();
  await openMore();
  await page.getByRole('button',{name:'回合详情'}).click();
  check('visible workspace, companion and exact turn route reuse compact handoff', await page.evaluate(() => window.calls.some(x=>x.action==='companion'&&x.route==='context') && window.calls.some(x=>x.action==='workspace'&&x.route==='context') && window.calls.some(x=>x.action==='workspace'&&x.route==='turns')));
  check('surface switching has no implicit clipboard IPC', await page.evaluate(()=>!window.calls.some(x=>x.action==='copy-link')));
  await page.getByRole('button',{name:'复制会话链接'}).click();
  check('clipboard requires an explicit Viewer button action', await page.evaluate(()=>window.calls.filter(x=>x.action==='copy-link').length === 1));
  await page.evaluate(()=>window.makeUnbound());
  await page.waitForFunction(()=>document.querySelector('[data-dock="copy-link"]')?.disabled);
  check('unbound session copy is disabled',await page.getByRole('button',{name:'复制会话链接'}).isDisabled());
  await page.evaluate(()=>window.reduceSpace());
  await page.getByRole('button',{name:'打开右侧伴生视图'}).click();
  const fallback = page.locator('[data-key="companion-feedback"]');
  await fallback.getByText('旁边放不下，可打开独立全页。').waitFor();
  await fallback.getByRole('button',{name:'打开工作台'}).click();
  check('companion overflow gives a one-click workspace fallback', await page.evaluate(()=>window.calls.filter(x=>x.action==='workspace'&&x.route==='context').length === 2));
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.locator('#m4-section-title').getByText('外观与停靠',{exact:true}).waitFor();
  check('opening settings does not launch the loopback dashboard',await page.evaluate(()=>!window.calls.some(x=>x.action==='open-browser')));
  await page.getByRole('button',{name:'在浏览器打开看板'}).click();
  check('loopback browser only opens via the explicit bridge action',await page.evaluate(()=>window.calls.filter(x=>x.action==='open-browser').length === 1));
  check('no renderer errors',errors.length === 0);
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify({passed:true,checks},null,2));
