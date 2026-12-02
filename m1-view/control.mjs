import { icon } from './surfaces.mjs';
import { pollVisibleSurface, surfaceVisible } from './live-dom.mjs';

const messages = {
  waiting: ['等待 Codex','等待 Codex','Waiting for Codex'],
  following: ['已跟随 Codex','已跟隨 Codex','Following Codex'],
  paused: ['已暂停会话采集','已暫停對話擷取','Session collection paused'],
  workspace: ['打开工作台','開啟工作台','Open workbench'],
  settings: ['设置','設定','Settings'],
  'restore-orb': ['恢复圆球','恢復圓球','Show floating ring'],
  'restore-bar': ['恢复控制条','恢復控制列','Show title bar controls'],
  resume: ['恢复采集','恢復擷取','Resume collection'],
  notice: ['圆球已隐藏','圓球已隱藏','Floating ring hidden'],
  undo: ['撤销','復原','Undo'],
  close: ['关闭','關閉','Close'],
  restored: ['已恢复显示','已恢復顯示','Visibility restored'],
  failure: ['操作未完成，请重试','操作未完成，請再試一次','Could not complete the action. Try again.'],
};
const root = document.querySelector('#control');
const invoke = window.__TAURI__?.core?.invoke ?? window.CCV_PREVIEW?.invoke;
const notice = window.CCV_GATE?.surface === 'notice';
const scheme = matchMedia('(prefers-color-scheme: dark)');
const button = (key, glyph, klass = '') => `<button type="button" data-action="${key}" class="${klass}">${glyph ? icon(glyph) : ''}<span></span></button>`;
let snapshot = {}, pending = false, refreshing = false, error = false, feedback = '';

root.dataset.surface = notice ? 'notice' : 'control';
root.innerHTML = notice
  ? `<section class="control-notice" aria-label="Context Viewer"><strong role="status"></strong>${button('restore-orb')}${button('close','close','control-close')}</section>`
  : `<h1>Context Viewer</h1><p class="control-state" role="status"><span class="control-dot" aria-hidden="true"></span><span></span></p>
    <div class="control-tools">${button('workspace','workspace','control-primary')}${button('restore-orb','orb')}${button('restore-bar','context')}${button('settings','settings')}${button('resume','refresh')}</div><p class="control-feedback" role="status"></p>`;

function paint() {
  const prefs = snapshot.preferences ?? {};
  const column = prefs.locale === 'en' ? 2 : prefs.locale === 'zh-TW' ? 1 : 0;
  const word = key => messages[key]?.[column] ?? '';
  const content = (node,value) => { if (node.textContent !== value) node.textContent = value; };
  document.documentElement.lang = prefs.locale ?? 'zh-CN';
  document.documentElement.dataset.theme = ['light','dark'].includes(prefs.theme) ? prefs.theme : scheme.matches ? 'dark' : 'light';
  for (const item of root.querySelectorAll('[data-action]')) {
    const key = item.dataset.action;
    const title = word(notice && key === 'restore-orb' ? 'undo' : key);
    content(item.querySelector('span'), key === 'close' ? '' : title);
    item.setAttribute('aria-label',title);
    item.disabled = pending;
    if (key === 'resume') item.hidden = snapshot.state !== 'paused';
  }
  if (notice) { content(root.querySelector('strong'), word(error ? 'failure' : 'notice')); return; }
  root.dataset.state = snapshot.state ?? 'waiting';
  content(root.querySelector('.control-state span:last-child'),word(root.dataset.state));
  const line = root.querySelector('.control-feedback');
  line.dataset.error = String(error);
  content(line,word(feedback));
}

async function refresh() {
  if (!invoke || pending || refreshing || !surfaceVisible()) return;
  refreshing = true;
  try {
    const next = await invoke('gate_control_snapshot');
    if (!pending && surfaceVisible()) { snapshot = next ?? {}; paint(); }
  }
  catch { /* Preserve the last visible state until the native window opens. */ }
  finally { refreshing = false; }
}

root.addEventListener('click',async event => {
  const item = event.target.closest('[data-action]');
  if (!invoke || !item || pending) return;
  const action = item.dataset.action;
  pending = true;
  feedback = '';
  error = false;
  paint();
  try {
    await invoke('gate_control_action',{action});
    if (['restore-orb','restore-bar'].includes(action)) feedback = 'restored';
  } catch { feedback = 'failure'; error = true; }
  finally { pending = false; paint(); void refresh(); }
});
document.addEventListener('keydown',event=>{ if (event.key === 'Escape' && invoke) void invoke('gate_control_action',{action:'close'}).catch(()=>{}); });
window.addEventListener('focus',refresh);
window.addEventListener('ccv-control-opened',refresh);
scheme.addEventListener('change',paint);
paint();
if (invoke) pollVisibleSurface(refresh,500);
