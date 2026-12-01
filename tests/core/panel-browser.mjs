import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fixtureOutput, pathBelow, runtimeRoot as runtime } from '../runtime-paths.mjs';

const project = fileURLToPath(new URL('../..', import.meta.url));
const output = await fixtureOutput(process.argv[2] || path.join(runtime, 'Core', 'panel-browser'));

const require = createRequire(import.meta.url);
const cache = path.join(runtime, 'design-check', 'npm-cache', '_npx');
const modules = [];
if (process.env.CCV_PLAYWRIGHT_MODULES) modules.push(process.env.CCV_PLAYWRIGHT_MODULES);
modules.push(project, runtime);
try {
  for (const entry of await fs.readdir(cache, { withFileTypes: true })) if (entry.isDirectory() && !entry.isSymbolicLink()) modules.push(path.join(cache, entry.name));
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const { chromium } = require(process.env.CCV_PLAYWRIGHT_MODULE || require.resolve('playwright', { paths: modules }));
const browserPath = process.env.CCV_EDGE_EXE || process.env.CCV_CHROME_EXE ||
  path.join(process.env['ProgramFiles(x86)'] || process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
await fs.access(browserPath);
await fs.mkdir(output, { recursive: true });
const profile = await fs.mkdtemp(path.join(output, 'panel-profile-'));
const png = name => path.join(output, `m2-panel-${name}.png`);
const frontend = path.join(project, 'm1-view');
const asset = name => fs.readFile(path.join(frontend, name), 'utf8');
const now = Date.now();
const iso = offset => new Date(now + offset).toISOString();
const thread = '11111111-1111-4111-8111-111111111111';
const exampleDirectory = path.join('Demo', 'ExampleProject');
const example = {
  identity: {
    status:'bound', bindingGeneration:1,
    usage:{ contextTokens:73560, contextWindow:258400, totalTokens:231108, sampledAt:iso(-18000) },
    quota:{ accountScope:'local workspace', sampledAt:iso(-18000), planType:'Pro', windows:[
      { cycle:'short', windowMinutes:300, usedPercent:36, resetsAt:Math.floor((now + 3 * 60 * 60 * 1000) / 1000), pool:'Codex' },
      { cycle:'week', windowMinutes:10080, usedPercent:72, resetsAt:Math.floor((now + 2 * 24 * 60 * 60 * 1000) / 1000), paceDeltaPercent:9.4, pool:'Codex' }
    ] },
    activity:{ model:'gpt-5.4', cwd:exampleDirectory, requests:[
      { id:'request-1', at:iso(-18000), model:'gpt-5.4', source:'desktop', status:'succeeded', totalTokens:21096, inputTokens:17620, cachedInputTokens:8214, outputTokens:3476, latencyMs:14670, tokensPerSecond:237, estimatedUsd:0.08732, account:'local workspace', cacheSavingsUsd:0.01848 },
      { id:'request-2', at:iso(-60000), model:'gpt-5.4', source:'cli', status:'failed', totalTokens:980, inputTokens:980, cachedInputTokens:0, outputTokens:0, latencyMs:430 },
      { id:'request-3', at:iso(-117000), model:'gpt-5.4', source:'desktop', status:'succeeded', totalTokens:8512, inputTokens:7832, cachedInputTokens:3896, outputTokens:680, estimatedUsd:0.0179, account:'local workspace', cacheSavingsUsd:0.00877 }
    ], pricing:{ version:'2026-12-01-standard', currency:'USD', inputUsdPerMillion:2.5, outputUsdPerMillion:15, cachedInputUsdPerMillion:0.25, subscriptionPaidUsd:null },
    speed:{ model:'gpt-5.4', latencyMs:14670, timeToFirstTokenMs:1024, tokensPerSecond:237, scope:'turn' },
    speedSamples:[{ model:'gpt-5.4', latencyMs:9231, timeToFirstTokenMs:820, tokensPerSecond:130, scope:'turn', sampledAt:iso(-182000) }], changes:[{ kind:'compaction', at:iso(-182000) }] }
  }, recent:[{ id:thread, label:'演示会话 · 本机记录', sampledAt:iso(-18000) }]
};

const boot = `import { createPanel } from '/panel.mjs';
const state = ${JSON.stringify(example)};
const prefs = { locale: 'zh-CN', theme: 'light', quotaPeriod: 'both', orbVisible: true, barMode: 'complete' };
const calls = [];
const paths = { context:'M4 5h16v14H4z M4 9h16',quota:'M12 3a9 9 0 1 0 9 9',tokens:'M7 5h10v14H7z M9 9h6 M9 13h6',requests:'M3 12h4l3-6 4 12 3-6h4',history:'M4 12a8 8 0 1 1 8 8 M4 8v4h4m4-4v4l3 2',close:'M6 6l12 12M18 6L6 18',theme:'M12 4a8 8 0 1 0 8 8 7 7 0 0 1-8-8z',refresh:'M20 10a8 8 0 1 0-2 8m2-13v5h-5',settings:'M5 12h14M8 7h8m-8 10h8',speed:'M4 18a8 8 0 1 1 16 0M12 16l4-5',pin:'M8 4h8l-1 5 3 3v2H6v-2l3-3z M12 14v6',cli:'M5 6h14v12H5z M8 10l2 2-2 2m4 0h3',chevron:'M9 7l5 5-5 5' };
const panel = createPanel(document.querySelector('main'), {
  prefs: () => prefs, locale: () => prefs.locale,
  setPrefs(patch) { Object.assign(prefs, patch); document.documentElement.style.colorScheme = prefs.theme === 'system' ? 'light dark' : prefs.theme; document.documentElement.lang = prefs.locale; },
  icon: name => paths[name] ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="'+paths[name]+'" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '',
  action: name => calls.push({ action:name }),
  invoke: async (name,args) => {
    calls.push({ name,args });
    if (name === 'gate_pin_recent' || name === 'gate_pin') { state.identity.status='pinned'; panel.update(state); }
    if (name === 'gate_unpin') { state.identity.status='bound'; panel.update(state); }
    if (name === 'gate_paste_link') return 'codex://threads/${thread}';
    if (name === 'gate_cli_info') return { available:true,version:'test',directory:${JSON.stringify(exampleDirectory)},model:'gpt-5.4',isolated:true };
    if (name === 'gate_cli_launch') return { launched:true,pid:42 };
  }
});
panel.update(state);
window.fixture = { panel,prefs,calls,state };
`;

const browser = await chromium.launchPersistentContext(profile, {
  executablePath:browserPath, headless:true, viewport:{ width:480,height:565 }, deviceScaleFactor:1,
  env:{ ...process.env, TEMP:profile,TMP:profile }, args:['--no-first-run','--disable-background-networking','--disable-breakpad','--disable-crash-reporter','--disable-component-update','--no-default-browser-check']
});
try {
  const page = browser.pages()[0];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const html = '<!doctype html><html lang="zh-CN" style="color-scheme:light"><head><meta charset="utf-8"><link rel="stylesheet" href="/test.css"><link rel="stylesheet" href="/panel.css"><script type="module" src="/boot.mjs"></script></head><body><main></main></body></html>';
  const routes = {
    '/': ['text/html',html], '/test.css':['text/css','html,body{margin:0;overflow:hidden}'], '/boot.mjs':['text/javascript',boot],
    '/panel.mjs':['text/javascript',await asset('panel.mjs')], '/panel.css':['text/css',await asset('panel.css')],
    '/m4-settings.mjs':['text/javascript',await asset('m4-settings.mjs')], '/m4-labels.mjs':['text/javascript',await asset('m4-labels.mjs')]
  };
  await page.route('http://ccv-panel.invalid/**', route => {
    const content = routes[new URL(route.request().url()).pathname];
    return content ? route.fulfill({ contentType:`${content[0]}; charset=utf-8`,body:content[1] }) : route.abort();
  });
  await page.goto('http://ccv-panel.invalid/');
  await page.waitForFunction(() => Boolean(window.fixture));
  const tab = name => page.getByRole('tab', { name, exact:true });
  const button = name => page.getByRole('button', { name, exact:true });
  const navigate = name => page.evaluate(route => window.fixture.panel.navigate(route), name);
  const capture = name => page.screenshot({ path:png(name), animations:'disabled' });

  assert.equal(await page.getByRole('tab').count(), 4);
  assert.equal(await page.locator('aside, [role=navigation]').count(), 0);
  assert(await page.getByText('73,560 / 258,400 Token').isVisible());
  await capture('context-480');
  await tab('当前会话').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await tab('速度对比').getAttribute('aria-selected'), 'true');
  assert(await page.getByText('1.02 s', { exact:true }).isVisible());
  assert(await page.getByText(/轮次平均速度 130 Token\/s/).isVisible());

  await tab('账号与共享池').click();
  const quotaPeriod = page.getByRole('combobox', { name:'额度周期' });
  assert.equal(await quotaPeriod.inputValue(), 'both');
  assert.equal(await page.locator('.m2-quota-window').count(), 2);
  await capture('quota-480');
  await quotaPeriod.selectOption('week');
  assert.equal(await page.locator('.m2-quota-window').count(), 1);
  await navigate('context');
  await navigate('quota');
  assert.equal(await quotaPeriod.inputValue(), 'week');
  await page.evaluate(() => { window.fixture.state.identity.quota.windows.pop(); window.fixture.panel.update(window.fixture.state); });
  assert(await page.getByText('这档周期暂无可核对的快照。').isVisible());

  await navigate('tokens');
  assert(await page.getByText('26,432', { exact:true }).isVisible());
  await capture('tokens-480');
  await page.getByRole('combobox', { name:'请求账本' }).selectOption('reference');
  await button('设为默认视图').click();
  assert.equal(await page.evaluate(() => window.fixture.prefs.usageView), 'cost');
  await navigate('requests');
  await capture('requests-480');
  await page.getByRole('combobox', { name:'状态' }).selectOption('errors');
  assert.equal(await page.locator('.m2-records > li').count(), 1);
  assert(await page.getByText('失败', { exact:true }).isVisible());
  await page.evaluate(() => {
    const { state, panel } = window.fixture;
    const desktop = { requests:515, inputTokens:73_240, totalTokens:82_604 };
    state.ledger = { source:'rollout', coverage:'partial', requests:[], requestsTruncated:true, totals:desktop,
      accounts:[{ id:'older', label:'历史账户' }],
      scopes:[{ accountId:'older', source:'desktop', totals:desktop }], models:[{ accountId:'older', source:'desktop', model:'gpt-5.4', totals:desktop }] };
    panel.update(state);
  });
  await navigate('tokens');
  await page.getByRole('combobox', { name:'请求账本' }).selectOption('statistics');
  await page.getByRole('combobox', { name:'账号范围' }).selectOption('older');
  assert(await page.getByText('73,240', { exact:true }).isVisible());
  assert(await page.getByText(/部分会话尚未纳入账本/).isVisible());
  await page.getByRole('combobox', { name:'请求账本' }).selectOption('byModel');
  assert(await page.getByText('82,604 Token', { exact:true }).isVisible());

  await navigate('context');
  await page.getByRole('combobox', { name:'最近活跃会话' }).selectOption(thread);
  await page.getByText('已人工固定', { exact:true }).waitFor();
  await button('恢复自动').click();
  await page.getByText('自动跟随中', { exact:true }).waitFor();
  await button('粘贴并固定').click();
  await page.getByText('已人工固定', { exact:true }).waitFor();
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.name === 'gate_pin').length), 1);

  await navigate('cli');
  await button('启动 CLI').click();
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.name === 'gate_cli_launch').length), 0);
  await button('确认启动').click();
  assert(await page.getByText('已启动 Codex CLI').isVisible());
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.name === 'gate_cli_launch').length), 1);

  await page.getByRole('combobox', { name:'语言' }).selectOption('zh-TW');
  assert(await tab('目前對話').isVisible());
  await page.getByRole('combobox', { name:'語言' }).selectOption('en');
  assert(await tab('Current chat').isVisible());
  await navigate('context');
  await button('Theme').click();
  assert.equal(await page.evaluate(() => window.fixture.prefs.theme), 'dark');
  await page.setViewportSize({ width:360,height:565 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  await capture('context-en-dark-360');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed:true, source:'rendered production panel in a local browser with synthetic data', output, screenshots:5, widths:[480,360] }));
} finally {
  await browser.close();
  if (pathBelow(output, profile) && path.basename(profile).startsWith('panel-profile-')) {
    await fs.rm(profile, { recursive:true, force:true, maxRetries:6,retryDelay:100 });
  }
}
