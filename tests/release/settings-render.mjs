import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {fixtureOutput} from '../runtime-paths.mjs';

const [destination,modulePath,edge] = process.argv.slice(2);
assert(destination && modulePath && edge,'Pass the output folder, Playwright module and Edge executable.');
const output = await fixtureOutput(destination);
await fs.mkdir(output,{recursive:true});
const {chromium} = createRequire(import.meta.url)(modulePath);
const assets=fileURLToPath(new URL('../../m1-view/',import.meta.url));
const mime={'.html':'text/html; charset=utf-8','.mjs':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
const server=http.createServer(async(request,response)=>{
  const file=new URL(request.url,'http://127.0.0.1').pathname.slice(1);
  const type=mime[path.extname(file)];
  if(!type||!/^[a-z0-9.-]+$/.test(file)){response.writeHead(404).end();return;}
  try {const data=await fs.readFile(path.join(assets,file));response.writeHead(200,{'content-type':type}).end(data);}
  catch {response.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({executablePath:edge,args:['--no-first-run','--disable-background-networking','--disable-crash-reporter']});
const checks=[];
const screenshots=[];
const errors=[];
const id='11111111-1111-4111-8111-111111111111';
const version = JSON.parse(await fs.readFile(new URL('../../src-tauri/tauri.conf.json',import.meta.url),'utf8')).version;
const ensure=(description,condition)=>{assert.ok(condition,description);checks.push(description);};

async function pageFor(surface,locale,theme,width) {
  const context=await browser.newContext({viewport:{width,height:surface === 'panel' ? 552 : 740},colorScheme:theme});
  await context.route('**/*',routing=>routing.request().url().startsWith(origin) ? routing.continue() : routing.abort());
  await context.addInitScript(({surface,locale,theme,id,version})=>{
    const sampledAt=new Date().toISOString();
    const state={mode:'workspace',workbenchEnabled:true,route:'context',viewerVersion:version,preferences:{locale,theme,orbVisible:true,barOffset:[0,0]},scope:{alias:'A',bound:true,bindingGeneration:1},identity:{status:'bound',threadId:id,bindingGeneration:1,quota:{sampledAt,planType:'Fixture',windows:[{cycle:'week',pool:'Fixture Pool',usedPercent:76,resetsAt:Math.floor(Date.now()/1000)+12000}]},usage:{contextWindow:262144,totalTokens:34000},activity:{model:'gpt-fixture'}},
      ledger:{pricing:{version:'example-price-table',currency:'USD',subscriptionPaidUsd:10},totals:{requests:8,pricedRequests:3}}};
    const release={version,preferences:{windowPreferences:{scope:'all',global:{mode:'default',tokens:null},models:{}},quotaReminder:{enabled:false,period:'short',remaining:15},updateChannel:'stable',instructionLevel:0},connection:{status:'bound',binding:'bound',source:'rollout',threadId:id,sampledAt,sampleMillis:12,backendVersion:version,hostVersion:'4.1.1000.0',aligned:true},
      diagnostics:{statisticsBytes:255,preview:{schema:1,binding:'bound',sampleMillis:12}},model:{actual:'gpt-fixture',provider:'sample-provider',observed:262144,configured:null,platformLimit:null},cli:{canRestore:false,applied:false},quota:{...state.identity.quota,reminder:{active:true,remaining:8}},cache:{cachedInputTokens:1240,inputTokens:2480,hitPercent:50},recovery:{observedCompactions:2,lastCompactionAt:sampledAt},proxy:{configured:false,checkedAt:Date.now()},updates:{channel:'preview',checkStatus:'checked',available:true,candidate:version.replace(/\d+$/, patch=>String(Number(patch)+1)),checkedAt:sampledAt,releaseNotesAvailable:true,autostartAvailable:false}};
    window.CCV_GATE={surface};
    window.calls=[];
    window.disconnect=()=>{state.identity={status:'unknown',bindingGeneration:2};state.scope={...state.scope,bound:false,bindingGeneration:2};release.connection={status:'unknown',binding:'unknown',threadId:null,backendVersion:version,aligned:true};release.diagnostics.preview={schema:1,binding:'unknown',sampleMillis:null};release.cache=null;release.quota=null;window.dispatchEvent(new CustomEvent('ccv-binding-invalidated',{detail:2}));};
    let backup;
    window.CCV_PREVIEW={invoke:async(command,args)=>{
      if(command==='gate_snapshot'||command==='gate_m3_snapshot')return structuredClone(state);
      if(command==='gate_navigate'){state.route=args.route;return {ok:true};}
      if(command==='gate_m3_action'){window.calls.push({action:args.action,route:args.route});if(args.action==='navigate')state.route=args.route;return {ok:true};}
      if(command==='gate_preferences'){Object.assign(state.preferences,args.patch);return structuredClone(state.preferences);}
      if(command==='release_state')return structuredClone(release);
      if(command==='gate_refresh'){window.calls.push({action:'gate_refresh'});return;}
      if(command!=='release_action')return {ok:true};
      const {action,payload}=args;
      window.calls.push(args);
      if(action==='save-preferences'){
        Object.assign(release.preferences,payload);
        if(typeof payload.reducedMotion==='boolean')state.reducedMotion=payload.reducedMotion;
      }
      if(action==='save-subscription'){
        state.subscription=structuredClone(payload.subscription);release.subscription=state.subscription;
        return {subscription:state.subscription};
      }
      if(action==='apply-recommended'){backup=structuredClone(release.preferences);Object.assign(release.preferences,payload);release.recommendedBackup=true;}
      if(action==='restore-recommended'){release.preferences=backup;release.recommendedBackup=false;}
      if(action==='apply-cli-window'){release.cli={canRestore:true,applied:true};release.model.configured=payload.tokens;release.model.configuredModel=payload.model;}
      if(action==='restore-cli-window'){release.cli={canRestore:false,applied:false};release.model.configured=null;}
      if(action==='export-diagnostics')return {ok:true,path:'fixtures/diagnostic.json'};
      if(action==='copy-diagnostics'&&window.failClipboard)throw new Error('clipboard-unavailable');
      if(action==='clear-statistics')release.diagnostics.statisticsBytes=0;
      if(action==='probe-proxy')return {status:'access-denied',networkTested:true,httpStatus:403,elapsedMillis:10,testedAt:Date.now()};
      return {ok:true};
    }};
  },{surface,locale,theme,id,version});
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`${origin}/${surface==='panel'?'daily':'workbench'}.html`);
  return page;
}

const section=(page,key)=>page.locator(`[data-m4-section="${key}"]`);
const pickSection=async(page,key)=>{
  const pick=section(page,key);
  if(!await pick.isVisible()) await page.locator('.m4-advanced summary').click();
  await press(pick);
};
const byFocus=(page,key)=>page.locator(`[data-focus="m4-${key}"]`);
const press=async (locator,key='Enter')=>{await locator.focus();await locator.press(key);};
const called=(page,action)=>page.waitForFunction(action=>window.calls.some(entry=>entry.action===action),action);
async function capture(page,name) {await page.screenshot({path:path.join(output,name)});screenshots.push(name);}

try {
  const panel=await pageFor('panel','zh-CN','light',484);
  await press(panel.getByRole('button',{name:`Viewer 版本 ${version}`}), 'Space');
  await panel.locator('h2#m4-section-title').getByText('版本与更新').waitFor();
  ensure('Compact settings has exactly nine keyboard-reachable sections',await panel.locator('.m4-sections button').count()===9);
  ensure('Compact settings is a dedicated page with no product tabs or sidebar',await panel.getByRole('tab').count()===0 && await panel.locator('aside').count()===0);
  await panel.getByText('版本一致',{exact:true}).waitFor();
  await panel.getByText('测试版',{exact:true}).waitFor();
  await panel.getByText(version.replace(/\d+$/, patch=>String(Number(patch)+1)),{exact:true}).waitFor();
  await clickAndWait(panel,'刷新检查结果','check-updates');
  await clickAndWait(panel,'打开版本说明','open-official');
  await press(section(panel,'account'));
  await panel.getByText('Fixture · Fixture Pool',{exact:true}).waitFor();
  await panel.getByText('缓存命中诊断',{exact:true}).click();
  await panel.getByText('50%',{exact:true}).waitFor();
  await panel.locator('input[name=reminder]').check();
  await panel.locator('select[name=reminderPeriod]').selectOption('week');
  await panel.locator('input[name=remaining]').fill('19');
  await panel.locator('input[name=remaining]').press('Tab');
  await panel.waitForFunction(()=>window.calls.some(x=>x.payload?.quotaReminder?.remaining===19));
  ensure('Quota rule applies without a separate Save action',await panel.evaluate(()=>window.calls.some(x=>x.payload?.quotaReminder?.period==='week'&&x.payload.quotaReminder.remaining===19)));
  await panel.getByRole('button',{name:'打开官方账号入口'}).click();
  ensure('Account opening uses a separate explicit official action',await panel.evaluate(()=>window.calls.some(x=>x.action==='open-official'&&x.payload?.target==='account')));
  await panel.getByRole('button',{name:'账号与共享池',exact:true}).last().click();
  await panel.locator('[data-shared-pools][open]').waitFor();
  ensure('Account and model quota actions share the real quota dashboard',await panel.locator('[data-shared-pools]').count()===1);

  await panel.getByRole('button',{name:'设置',exact:true}).click();
  await pickSection(panel,'appearance');
  await panel.getByRole('img',{name:'控制条位置预览'}).waitFor();
  await panel.getByRole('switch',{name:'显示悬浮圆球'}).uncheck();
  await panel.getByRole('switch',{name:'显示悬浮圆球'}).check();
  const motion=panel.getByRole('switch',{name:'减少动态效果'});
  await motion.check();
  await panel.waitForFunction(()=>document.documentElement.dataset.reducedMotion==='true');
  await motion.uncheck();
  await panel.waitForFunction(()=>document.documentElement.dataset.reducedMotion==='false');
  ensure('Motion switch changes the rendered theme preference',true);
  if(await panel.locator('.m4-advanced[open]').count()) await panel.locator('.m4-advanced summary').click();
  await capture(panel,'P1-紧凑设置首页.png');
  await pickSection(panel,'context');
  await panel.getByText('sample-provider',{exact:true}).waitFor();
  await panel.getByText('262,144',{exact:true}).waitFor();
  await panel.locator('select[name=instructionLevel]').selectOption('4');
  await panel.getByText('简洁回答。区分已核实事实、推断和未知。引用可靠来源，缺证时明确指出。',{exact:true}).waitFor();
  await panel.locator('input[name=recoveryEnabled]').check();
  await panel.getByText('可复制模板后手动继续会话。',{exact:true}).waitFor();
  await panel.locator('select[name=modelScope]').selectOption('model');
  await panel.locator('input[name=model]').fill('gpt-fixture');
  await panel.locator('select[name=mode]').selectOption('max');
  await panel.getByText('暂无可验证的上限。可选择默认或自定义模式。',{exact:true}).waitFor();
  ensure('Unknown platform limit prevents applying max to CLI',await panel.getByRole('button',{name:'应用到隔离 CLI'}).isDisabled());
  await panel.locator('select[name=mode]').selectOption('fixed');
  await panel.locator('select[name=tokenPreset]').selectOption('262144');
  ensure('Fixed window offers 128K, 256K and 512K presets',await panel.locator('input[name=tokens]').inputValue()==='262144' && await panel.getByRole('option',{name:'128K'}).count()===1 && await panel.getByRole('option',{name:'512K'}).count()===1);
  await panel.locator('input[name=tokens]').fill('32768');
  await press(byFocus(panel,'save-model'));
  await panel.waitForFunction(()=>window.calls.some(x=>x.payload?.windowPreferences?.models?.['gpt-fixture']?.tokens===32768));
  await panel.getByRole('button',{name:'应用到隔离 CLI'}).click();
  ensure('CLI configuration requires a separate confirmation',await panel.evaluate(()=>!window.calls.some(x=>x.action==='apply-cli-window')));
  await clickAndWait(panel,'确认写入隔离配置','apply-cli-window');
  await panel.getByText('32,768 · gpt-fixture',{exact:true}).waitFor();
  await clickAndWait(panel,'恢复隔离 CLI 配置','restore-cli-window');
  await panel.getByText('32,768 · gpt-fixture',{exact:true}).waitFor({state:'hidden'});

  await press(section(panel,'interaction'));
  await panel.getByRole('button',{name:'预览推荐设置'}).click();
  ensure('Recommendation preview leaves settings untouched',await panel.evaluate(()=>!window.calls.some(x=>x.action==='apply-recommended')));
  await clickAndWait(panel,'确认应用','apply-recommended');
  await panel.getByRole('button',{name:'恢复应用前设置'}).waitFor();
  await clickAndWait(panel,'恢复应用前设置','restore-recommended');
  await panel.getByRole('button',{name:'恢复应用前设置'}).waitFor({state:'hidden'});
  await panel.locator('.m4-disclosure summary').getByText('草稿建议',{exact:true}).click();
  await panel.locator('input[name=draftEnabled]').check();
  await panel.locator('textarea[name=draftInput]').fill('检查当前项目的三个结果');
  await panel.getByRole('button',{name:'生成候选'}).click();
  await panel.getByText(/请根据下列要点继续/).waitFor();
  await pickSection(panel,'host');
  await panel.locator('input[name=titleCandidateEnabled]').check();
  await panel.locator('textarea[name=titleInput]').fill('执行结果与验收');
  await panel.getByRole('button',{name:'生成候选'}).click();
  await panel.getByText('讨论 · 执行结果与验收',{exact:true}).waitFor();
  await pickSection(panel,'proxy');
  ensure('Opening proxy settings does not start a network probe',await panel.evaluate(()=>!window.calls.some(x=>x.action==='probe-proxy')));
  await clickAndWait(panel,'测试 ChatGPT 连接','probe-proxy');
  await panel.getByText('已收到 HTTP 响应 · 403 · 10 ms',{exact:true}).waitFor();
  await panel.getByText('已连通，但站点拒绝访问。检查代理或网络策略。',{exact:true}).waitFor();
  ensure('Configuration read and actual network test have separate timestamps',await panel.getByText('实际测试时间',{exact:true}).count()===1 && await panel.getByText('检查配置时间',{exact:true}).count()===1);

  await pickSection(panel,'fees');
  await panel.getByRole('button',{name:'编辑订阅实付'}).click();
  await panel.locator('input[name=amount]').fill('0');
  await clickAndWait(panel,'保存','save-subscription');
  await panel.getByText(/^(US\$|\$)0\.00$/).waitFor();
  ensure('Subscription payment retains an actual zero',await panel.evaluate(()=>window.calls.some(x=>x.action==='save-subscription'&&x.payload.subscription.amount===0)));

  await panel.getByRole('button',{name:'返回',exact:true}).click();
  await panel.getByRole('tab',{name:'用量',exact:true}).click();
  await panel.locator('[data-control=usage-view]').selectOption('reference');
  await panel.getByRole('button',{name:'编辑订阅实付'}).click();
  await panel.locator('.m2-paid-form [name=amount]').fill('4.25');
  await clickAndWait(panel,'保存','save-subscription');
  await panel.getByText(/^(US\$|\$)4\.25$/).waitFor();
  ensure('Compact API cost screen edits payment in place',await panel.getByRole('tab',{name:'用量',exact:true}).getAttribute('aria-selected')==='true');
  await panel.getByRole('tab',{name:'会话',exact:true}).click();
  await panel.getByRole('button',{name:'更多',exact:true}).click();
  await press(panel.getByRole('button',{name:'连接状态',exact:true}));
  await clickAndWait(panel,'重新识别','gate_refresh');
  ensure('Chat ID is in technical details',!await panel.getByText(id,{exact:true}).isVisible());
  await panel.getByText('技术详情',{exact:true}).click();
  await panel.getByText(id,{exact:true}).waitFor();
  await panel.getByRole('button',{name:'诊断预览'}).click();
  await panel.getByText(/"schema": 1/).waitFor();
  await panel.evaluate(()=>{window.failClipboard=true;});
  await clickAndWait(panel,'复制诊断','copy-diagnostics');
  await panel.getByText('剪贴板不可用。可手动选择文本。',{exact:true}).waitFor();
  await clickAndWait(panel,'导出诊断','export-diagnostics');
  await panel.getByText('fixtures/diagnostic.json',{exact:true}).waitFor();
  await clickAndWait(panel,'打开导出目录','open-diagnostics-folder');
  await panel.getByRole('button',{name:'重新生成统计'}).click();
  ensure('Cache removal requires explicit confirmation',await panel.evaluate(()=>!window.calls.some(x=>x.action==='clear-statistics')));
  await panel.keyboard.press('Escape');
  await panel.getByRole('button',{name:'确认重新生成'}).waitFor({state:'hidden'});
  await panel.getByRole('button',{name:'重新生成统计'}).click();
  await clickAndWait(panel,'确认重新生成','clear-statistics');
  await panel.getByText('当前统计缓存为空。',{exact:true}).waitFor();
  await panel.evaluate(()=>window.disconnect());
  await panel.getByText('正在识别当前对话',{exact:true}).waitFor();
  ensure('Connection change withdraws the prior chat identifier',await panel.getByText(id,{exact:true}).count()===0);
  await panel.locator('.m2-panel-scroll').evaluate(node=>{node.scrollTop=0;});
  await capture(panel,'M4-紧凑设置与诊断.png');

  const workbench=await pageFor('workspace','zh-TW','dark',1000);
  await workbench.locator('.wb-nav').getByRole('button',{name:'設定',exact:true}).click();
  await workbench.locator('h2#m4-section-title').getByText('外觀與停靠').waitFor();
  await press(workbench.getByRole('button',{name:`Viewer 版本 ${version}`}), 'Enter');
  await workbench.locator('h2#m4-section-title').getByText('版本與更新').waitFor();
  ensure('Standalone settings shares the nine categories and Dark theme',await workbench.locator('.m4-sections button').count()===9 && await workbench.locator('html').getAttribute('data-theme')==='dark');
  await capture(workbench,'M4-工作台設定与版本.png');

  const narrow=await pageFor('panel','en','dark',440);
  await narrow.getByRole('button',{name:'Settings',exact:true}).click();
  await narrow.locator('h2#m4-section-title').getByText('Appearance and docking').waitFor();
  ensure('English settings has no horizontal overflow at 440px',await narrow.locator('.m4-settings').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await capture(narrow,'P2-窄版深色设置.png');
  await press(section(narrow,'local'));
  await narrow.getByText('Local Codex session records',{exact:true}).waitFor();
  ensure('No renderer errors',errors.length===0);
} finally {
  await browser.close();
  server.close();
}

async function clickAndWait(page,label,action) {
  await page.getByRole('button',{name:label,exact:true}).click();
  await called(page,action);
  await page.waitForFunction(()=>!document.querySelector('.m4-notice')?.textContent.includes('正在处理'));
}

console.log(JSON.stringify({passed:true,checks,screenshots},null,2));
