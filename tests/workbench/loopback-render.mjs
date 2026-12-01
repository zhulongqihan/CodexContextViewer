import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const [address, modulePath, executablePath] = process.argv.slice(2);
const url = new URL(address);
assert.equal(url.origin, `http://127.0.0.1:${url.port}`);
assert.match(url.pathname, /^\/viewer\/[a-f0-9]{32}\/$/);
const {chromium}=createRequire(import.meta.url)(modulePath);
const browser=await chromium.launch({executablePath,args:['--disable-background-networking']});
try {
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',request=>request.request().url().startsWith(url.href)?request.continue():request.abort());
  await page.goto(url.href);
  await page.getByRole('heading',{name:'Codex Context Viewer'}).waitFor();
  await page.locator('#totals dt').first().waitFor();
  assert.equal(await page.locator('#totals dt').count(),5);
  assert.match(await page.getByRole('status').innerText(),/本机 rollout/);
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,checks:['loopback-html-script-style-and-json-render'],errors:[]}));
} finally { await browser.close(); }
