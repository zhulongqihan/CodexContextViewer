import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const [address, modulePath, executablePath] = process.argv.slice(2);
const url = new URL(address);
assert.equal(url.origin, `http://127.0.0.1:${url.port}`);
assert.match(url.pathname, /^\/viewer\/[a-f0-9]{32}\/$/);
const {chromium}=createRequire(import.meta.url)(modulePath);
const browser=await chromium.launch({executablePath,args:['--disable-background-networking']});
try {
  const context=await browser.newContext({viewport:{width:320,height:780},colorScheme:'dark'});
  await context.route('**/*',request=>request.request().url().startsWith(url.href)?request.continue():request.abort());
  const api=new URL('api',url);
  const [first,second]=await Promise.all([fetch(api),fetch(api)]);
  assert.equal(first.status,200);
  assert.equal(first.headers.get('cache-control'),'no-store');
  assert.equal(first.headers.get('referrer-policy'),'no-referrer');
  const [firstBody,secondBody]=await Promise.all([first.text(),second.text()]);
  const feed=JSON.parse(firstBody);
  assert.ok(Number.isSafeInteger(feed.refreshedAtMillis),'API exposes the timestamp of the shared collection');
  assert.equal(firstBody,secondBody,'concurrent API readers receive the same cached snapshot');
  assert.doesNotMatch(firstBody,/Synthetic reply|synthetic-private-parent|synthetic-account-only|"preview"|"threadId"|"accountId"/);
  const [withoutToken,crossSite,posted]=await Promise.all([
    fetch(new URL('/api',url)), fetch(api,{headers:{Origin:'https://example.invalid'}}), fetch(api,{method:'POST'}),
  ]);
  for(const response of [withoutToken,crossSite,posted]) assert.equal(response.status,404);
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url.href);
  await page.getByRole('heading',{name:'Codex Context Viewer'}).waitFor();
  await page.locator('#totals dt').first().waitFor();
  assert.equal(await page.locator('#totals dt').count(),5);
  await page.getByText('显示 1–20 条，共 29 条',{exact:true}).waitFor();
  assert.match(await page.locator('#status').innerText(),/本机/);
  const rows=page.locator('#sessions li');
  assert.equal(await rows.count(),20);
  assert.equal(await page.locator('#totals dd').first().innerText(),'29');
  const firstPage=await rows.allTextContents();
  const next=page.getByRole('button',{name:'下一页'});
  assert.ok((await next.boundingBox()).y<(await rows.first().boundingBox()).y);
  await next.focus();
  await next.press('Enter');
  await page.getByText('显示 21–29 条，共 29 条',{exact:true}).waitFor();
  assert.equal(await rows.count(),9);
  assert.equal(await next.getAttribute('aria-disabled'),'true');
  assert.ok(await next.evaluate(button=>document.activeElement===button));
  assert.ok((await rows.allTextContents()).every(row=>!firstPage.includes(row)));
  await page.getByRole('button',{name:'上一页'}).click();
  assert.deepEqual(await rows.allTextContents(),firstPage);
  const period=page.getByRole('combobox',{name:'时间范围'});
  for(const [value,count] of [['day',23],['week',24],['month',26],['all',29]]) {
    await period.selectOption(value);
    await page.getByText(`显示 1–20 条，共 ${count} 条`,{exact:true}).waitFor();
    assert.equal(await page.locator('#totals dd').first().innerText(),String(count));
    assert.equal(await page.locator('#totals dd').nth(1).innerText(),new Intl.NumberFormat('zh-CN').format(count*3400));
  }
  const updated=page.locator('#last-refresh time');
  await updated.waitFor();
  assert.match(await updated.getAttribute('datetime'),/^\d{4}-\d{2}-\d{2}T/);
  assert.doesNotMatch(await updated.innerText(),/T\d\d:/);
  assert.doesNotMatch(await rows.first().innerText(),/T\d\d:/);
  await page.getByRole('combobox',{name:'语言'}).selectOption('zh-TW');
  await page.getByRole('heading',{name:'用量總覽'}).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),'zh-TW');
  await page.getByRole('combobox',{name:'語言'}).selectOption('en');
  await page.getByText('Showing 1–20 of 29',{exact:true}).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  const theme=page.getByRole('combobox',{name:'Theme'});
  const background=()=>page.locator('html').evaluate(el=>getComputedStyle(el).backgroundColor);
  const dark=await background();
  await theme.selectOption('light');
  const light=await background();
  assert.notEqual(light,dark);
  await theme.selectOption('dark');
  assert.equal(await background(),dark);
  await theme.selectOption('system');
  await page.emulateMedia({colorScheme:'light'});
  assert.equal(await background(),light);
  for(const width of [320,960]) {
    await page.setViewportSize({width,height:780});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
  }
  const other=await context.newPage();
  other.on('pageerror',error=>errors.push(error.message));
  await other.goto(url.href);
  await other.getByText('Showing 1–20 of 29',{exact:true}).waitFor();
  const shared=await Promise.all([page,other].map(tab=>tab.evaluate(async()=>{
    const response=await fetch('api');
    return (await response.json()).refreshedAtMillis;
  })));
  assert.equal(shared[0],shared[1]);
  await page.bringToFront();
  const lastSnapshot=await updated.getAttribute('datetime');
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.waitForFunction(prior=>document.querySelector('#last-refresh time').dateTime!==prior,lastSnapshot);
  await page.route(api.href,route=>route.abort());
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByText('Local records unavailable. Try refreshing.',{exact:true}).waitFor();
  assert.equal(await rows.count(),20);
  await page.unroute(api.href);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByText('Local records · Index loaded',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,checks:['loopback-html-script-style-and-json-render','shared-private-snapshot','date-ranges-and-pagination','localized-timestamps','three-languages-and-themes','narrow-and-wide-layouts','refresh-recovery'],errors:[]}));
} finally { await browser.close(); }
