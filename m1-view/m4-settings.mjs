import { releaseLabel } from './m4-labels.mjs';
import { connectionStatus } from './connection.mjs';
import { patchChildren } from './live-dom.mjs';

const primary = ['appearance','interaction','account','local'];
const advanced = ['fees','host','context','proxy','updates'];
const groups = [...primary, ...advanced];
const modelModes = ['default','fixed','dynamic','max'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character]);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const text = (value, fallback) => typeof value === 'string' && value.length ? value : fallback;

export function createReleaseSettings(options) {
  const node = document.createElement('section');
  node.className = 'm4-settings';
  const template = document.createElement('template');
  let api = options;
  let section = groups[0];
  let state;
  let request;
  let key;
  let seenAt = 0;
  let status = '';
  let problem = false;
  let statusDetail = '';
  let busy = false;
  let confirm;
  let titleDraft = '';
  let outline = '';
  let candidate = '';
  let previewDiagnostics = false;
  let probeResult;
  let currentModel;
  let modelDraft;
  let rail;
  let stamp;
  let focusTop = false;
  let editingPaid = false;
  let paidDraft;
  let reminderDraft;
  let pendingReminder;
  const locale = () => api.locale || 'zh-CN';
  const label = key => releaseLabel(locale(),key);
  const t = key => escape(label(key));
  const preferences = () => state?.preferences ?? {};
  const surface = () => api.preferences ?? {};
  const userData = () => api.snapshot ?? {};
  const amount = (value, suffix = '') => finite(value) ? `${new Intl.NumberFormat(locale(), {maximumFractionDigits:2}).format(value)}${suffix}` : label('unknown');
  const when = source => {
    if (source == null) return label('unknown');
    const timestamp = new Date(finite(source) && source < 1e12 ? source * 1000 : source);
    return Number.isNaN(timestamp.getTime()) ? label('unknown') : new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeStyle:'short'}).format(timestamp);
  };
  const money = (value, currency = 'USD') => finite(value) && /^[A-Z]{3}$/.test(currency) ? new Intl.NumberFormat(locale(),{style:'currency',currency,maximumFractionDigits:4}).format(value) : label('unknown');
  const currentConnection = () => {
    const native = state?.connection ?? {};
    const data = userData();
    return connectionStatus({
      ...data,
      identity: { ...data.identity, status:native.binding ?? native.status ?? data.identity?.status,
        reason:native.lastError ?? data.identity?.reason },
    }, locale());
  };
  const description = key => `<p class="m4-note">${t(key)}</p>`;
  const row = (name, value) => `<div><dt>${t(name)}</dt><dd>${escape(value ?? label('unknown'))}</dd></div>`;
  const rows = (...items) => `<dl class="m4-facts">${items.join('')}</dl>`;
  const actions = (...items) => `<div class="m4-actions">${items.join('')}</div>`;
  const heading = key => `<h3>${t(key)}</h3>`;
  const button = (name, command, {value,disabled = false,kind = '',dock = false} = {}) => `<button type="button" class="m4-button${kind ? ` is-${kind}` : ''}" ${dock ? 'data-m4-dock' : 'data-m4-command'}="${command}" data-focus="m4-${command}${value ? `-${value}` : ''}"${value ? ` data-m4-value="${value}"` : ''}${disabled ? ' disabled' : ''}>${t(name)}</button>`;
  const action = (name, command = name, opts) => button(name,command,opts);
  const select = (name, field, options, value, attributes = '') => `<label class="m4-field"><span>${t(name)}</span><select ${attributes} name="${field}" data-focus="m4-${field}">${options.map(([key,label]) => `<option value="${escape(key)}"${String(value) === String(key) ? ' selected' : ''}>${escape(label)}</option>`).join('')}</select></label>`;
  const choices = keys => keys.map(key => [key,label(key)]);
  const toggle = (name,value,attribute='data-m4-pref') => `<label class="m4-check"><input type="checkbox" name="${name}" data-focus="m4-${name}" ${attribute}${value ? ' checked' : ''}><span>${t(name)}</span></label>`;
  const numeric = (name,field,value,min,max,attr='') => `<label class="m4-field"><span>${t(name)}</span><input type="number" name="${field}" data-focus="m4-${field}" required min="${min}" max="${max}" value="${escape(value ?? '')}" ${attr}></label>`;
  const link = (name,target) => action(name,'open-official',{value:target});
  const nav = (name,destination) => action(name,'navigate',{value:destination});
  const disclosure = (name, contents) => `<details class="m4-disclosure" data-key="m4-details-${name}"><summary>${t(name)}</summary><div>${contents}</div></details>`;
  const group = (name, contents) => `<section class="m4-rule">${heading(name)}${contents}</section>`;
  const confirmActions = command => actions(action(command==='clear-statistics'?'clearConfirm':'cliConfirm',command,{kind:'primary'}), action('cancel','cancel'));

  function railPreview(position) {
    const axis = Math.max(-360, Math.min(360, Number(position?.[0]) || 0)) / 12;
    const lift = Math.max(-4, Math.min(4, Number(position?.[1]) || 0));
    return `<div class="m4-rail-preview" role="img" aria-label="${t('railPreview')}" style="--axis:${axis}px;--lift:${lift}px">
      <span aria-hidden="true">Codex</span><strong>${t('viewerBar')}</strong><span class="m4-window-buttons" aria-hidden="true">−　□　×</span></div>`;
  }

  function appearance() {
    const current = surface();
    const position = rail ?? current.barOffset ?? [0,0];
    return `${select('theme','theme',choices(['system','light','dark']),current.theme ?? 'system','data-m4-surface data-pref="theme"')}
      ${select('locale','locale',[['zh-CN','简体中文'],['zh-TW','繁體中文'],['en','English']],locale(),'data-m4-surface data-pref="locale"')}
      ${select('bar','barMode',choices(['complete','compact','hidden']),current.barMode ?? 'complete','data-m4-surface data-pref="barMode"')}
      ${actions(toggle('orbVisible',current.orbVisible !== false,'data-m4-surface role="switch"'),action('resetOrb','reset-orb'))}
      ${toggle('reducedMotion',preferences().reducedMotion,'data-m4-pref role="switch"')}
      <form class="m4-form m4-rail-form" data-m4-form="rail">${railPreview(position)}${numeric('railX','axisX',position[0],-360,360,'data-axis="0"')}${numeric('railY','axisY',position[1],-4,4,'data-axis="1"')}
      ${actions(`<button type="submit" class="m4-button" data-focus="m4-save-rail">${t('railSave')}</button>`,action('railReset','reset-rail'))}</form>
      ${api.onDock ? actions(...api.docks.map(([name,command]) => action(name,command,{dock:true}))) : ''}`;
  }

  function generateArea(kind, value) {
    const field = `${kind}Input`;
    return `${description(`${kind}Help`)}<form class="m4-form" data-m4-form="${kind}"><label class="m4-field m4-text-field"><span>${t(field)}</span>
      <textarea required maxlength="${kind === 'title' ? 100 : 1000}" name="${field}" data-focus="m4-${field}" rows="${kind === 'title' ? 1 : 3}">${escape(value)}</textarea></label>
      ${actions(`<button type="submit" class="m4-button" data-focus="m4-generate-${kind}">${t('generate')}</button>`)}</form>
      ${candidate ? `<pre class="m4-code">${escape(candidate)}</pre>${actions(action('copy','copy-generated',{value:kind}))}` : ''}`;
  }

  function interaction() {
    return `${toggle('reducedMotion',preferences().reducedMotion,'data-m4-pref role="switch"')}${description('motionHelp')}
      ${disclosure('draft',toggle('draftEnabled',preferences().draftEnabled) + (preferences().draftEnabled ? generateArea('draft',outline) : ''))}
      ${group('recommended',confirm === 'recommended' ? `${description('recommendDetails')}${actions(action('recommendApply','apply-recommended',{kind:'primary'}), action('cancel','cancel'))}` :
        actions(action('recommendPreview','preview-recommended'), state?.recommendedBackup ? action('recommendRestore','restore-recommended') : ''))}`;
  }

  function account() {
    const value = state?.quota ?? {};
    const reminder = reminderDraft ?? preferences().quotaReminder ?? {};
    const pools = new Set((value.windows ?? []).map(window=>window?.pool).filter(item=>typeof item==='string' && item));
    const scope = [text(value.planType), ...pools].filter(Boolean).join(' · ');
    const cache = state?.cache ?? {};
    return `<form class="m4-form" data-m4-form="reminder">${toggle('reminder',reminder.enabled,'data-m4-form-check role="switch"')}
        ${select('reminderPeriod','reminderPeriod',choices(['short','week']),reminder.period ?? 'short')}${numeric('remaining','remaining',reminder.remaining ?? 15,1,99)}
      </form>${description('reminderAuto')}
      ${value.reminder?.active ? `<p class="m4-notice" role="status">${t('reminderDue')} · ${escape(amount(value.reminder.remaining,'%'))}${value.reminder.pool ? ` · ${escape(value.reminder.pool)}` : ''}</p>` : ''}
      ${rows(row('currentAccount',scope || label('unknown')))}
      ${actions(nav('pools','accounts'),link('officialAccount','account'))}
      ${disclosure('cache',rows(row('cachedInput',amount(cache.cachedInputTokens)),row('totalInput',amount(cache.inputTokens)),row('cacheRate',amount(cache.hitPercent,'%')),row('lastSample',when(value.sampledAt))))}`;
  }

  function host() {
    return `${description('hostHelp')}${rows(row('hostVersion',state?.connection?.hostVersion))}${actions(link('officialSettings','codex-settings'))}
      ${group('title',toggle('titleCandidateEnabled',preferences().titleCandidateEnabled) + (preferences().titleCandidateEnabled ? generateArea('title',titleDraft) : ''))}`;
  }

  function budgetDraft() {
    if (modelDraft) return modelDraft;
    const preference = preferences().windowPreferences ?? {};
    const model = currentModel ?? state?.model?.actual ?? '';
    const value = (preference.scope === 'model' ? preference.models?.[model] : preference.global) ?? {};
    return {scope:preference.scope ?? 'all',model,mode:value.mode ?? 'default',tokens:value.tokens ?? ''};
  }

  function budget() {
    const data = state?.model ?? {};
    const draft = budgetDraft();
    const pref = preferences().windowPreferences ?? {};
    const saved = pref.scope === 'model' ? pref.models?.[draft.model] : pref.global;
    const savedText = saved ? [label(saved.mode), finite(saved.tokens) ? amount(saved.tokens) : ''].filter(Boolean).join(' · ') : label('default');
    const configured = finite(data.configured) ? [amount(data.configured),text(data.configuredModel)].filter(Boolean).join(' · ') : label('unknown');
    const values = rows(row('model',data.actual),row('provider',data.provider),row('windowPreference',savedText),row('windowConfigured',configured),row('windowObserved',amount(data.observed)),row('platformLimit',amount(data.platformLimit)),row('source',data.observedSource === 'rollout' ? label('rollout') : label('unknown')));
    return `${description('windowHelp')}${values}${actions(nav('speed','speed'))}<form data-m4-form="model" class="m4-form">
      ${select('modelScope','modelScope',[['all',label('allModels')],['model',label('perModel')]],draft.scope,'data-m4-model="scope"')}
      ${draft.scope === 'model' ? `<label class="m4-field"><span>${t('modelName')}</span><input type="text" name="model" maxlength="80" required pattern="[A-Za-z0-9._\\x2D]+" data-m4-model="model" data-focus="m4-model" value="${escape(draft.model)}"></label>` : ''}
      ${select('mode','mode',choices(modelModes),draft.mode,'data-m4-model="mode"')}
      ${draft.mode === 'fixed' ? `${select('presets','tokenPreset',[['custom',label('custom')],['131072','128K'],['262144','256K'],['524288','512K']],['131072','262144','524288'].includes(String(draft.tokens)) ? String(draft.tokens) : 'custom','data-m4-model="preset"')}${numeric('tokens','tokens',draft.tokens,1024,10000000,'data-m4-model="tokens"')}` : ''}
      ${['dynamic','max'].includes(draft.mode) && !finite(data.platformLimit) ? description('limitUnknown') : ''}
      ${actions(`<button type="submit" class="m4-button" data-focus="m4-save-model">${t('save')}</button>`)}</form>${description('cliHelp')}
      ${confirm === 'apply-cli-window' ? confirmActions('apply-cli-window') : actions(action('cliApply','confirm-cli',{disabled:!state || (['dynamic','max'].includes(draft.mode) && !finite(data.platformLimit))}),action('cliRestore','restore-cli-window',{disabled:!state?.cli?.canRestore}),state?.cli?.applied ? action('cliLaunch','launch-isolated-cli') : '')}`;
  }

  function context() {
    const minutes = state?.recovery ?? {};
    const level = preferences().instructionLevel ?? 0;
    return `${rows(row('reportedCompactions',amount(minutes.observedCompactions)),row('lastSample',when(minutes.lastCompactionAt)))}
      ${description('recoveryReadOnly')}${actions(nav('history','history'))}
      ${group('recovery',toggle('recoveryEnabled',preferences().recoveryEnabled) + (preferences().recoveryEnabled ? `${description('recoveryHelp')}<pre class="m4-code">${t('recoveryPrompt')}</pre>${actions(action('copy','copy-generated',{value:'recovery'}),link('officialHooks','hooks-docs'))}` : ''))}
      ${group('instructions',`${description('instructionsHelp')}${select('instructions','instructionLevel',[0,1,2,3,4].map(level=>[level,label(`level${level}`)]),level,'data-m4-pref')}
        <pre class="m4-code">${t(`rule${level}`)}</pre>${actions(action('copy','copy-generated',{value:'rules'}),link('officialInstructions','instruction-docs'))}`)}
      ${group('modelWindow',budget())}`;
  }

  function proxy() {
    const proxy = state?.proxy ?? {};
    const known = flag => typeof flag === 'boolean' ? label(flag ? 'configured' : 'notConfigured') : label('unknown');
    const advice = {'authentication-required':'proxySignIn','access-denied':'proxyDenied','proxy-auth-required':'proxyAuthHelp',
      'rate-limited':'proxyLimited','server-unavailable':'proxyServer','unreachable':'proxyNoReply'}[probeResult?.status];
    const resultText = probeResult && [label(probeResult.httpStatus ? 'reachable' : 'unreachable'),
      probeResult.httpStatus,finite(probeResult.elapsedMillis) ? amount(probeResult.elapsedMillis,' ms') : ''].filter(Boolean).join(' · ');
    return `${description('proxyHelp')}${actions(action('probe','probe-proxy',{disabled:busy}),link('proxySettings','proxy-settings'))}
      ${probeResult ? rows(row('probeResult',resultText),row('lastProxyTest',when(probeResult.testedAt))) : ''}
      ${advice ? description(advice) : ''}
      ${rows(row('systemProxy',known(proxy.configured)),row('envProxy',known(proxy.environmentConfigured)),row('lastConfigRead',when(proxy.configurationReadAt ?? proxy.checkedAt)))}`;
  }

  function subscriptionEditor(paid) {
    if (!editingPaid) return actions(action('editPaid','edit-paid'));
    const textField = (key,name,value,extra='') => `<label class="m4-field"><span>${t(key)}</span><input name="${name}" data-focus="m4-paid-${name}" value="${escape(value ?? '')}" ${extra}></label>`;
    paid = paidDraft ?? paid;
    return `<form class="m4-form" data-m4-form="subscription">
      ${select('subscriptionMethod','method',choices(['direct','store','organization','other']),paid?.method ?? 'direct')}
      ${textField('subscriptionRegion','region',paid?.region,'maxlength="40"')}
      ${textField('subscriptionCurrency','currency',paid?.currency ?? 'USD','required pattern="[A-Za-z]{3}" maxlength="3"')}
      ${textField('subscriptionAmount','amount',paid?.amount,'required type="number" min="0" max="1000000" step="any"')}
      ${select('subscriptionCycle','cycle',choices(['month','year','once']),paid?.cycle ?? 'month')}
      ${textField('subscriptionExpiry','expiry',paid?.expiry,'type="date"')}
      ${textField('subscriptionNote','note',paid?.note,'maxlength="200"')}
      ${actions(`<button type="submit" class="m4-button is-primary" data-focus="m4-save-paid">${t('save')}</button>`,action('cancel','cancel-paid'))}</form>`;
  }

  function fees() {
    const ledger = userData().ledger ?? userData().analytics?.ledger ?? {};
    const activity = userData().identity?.activity ?? {};
    const pricing = ledger.pricing ?? activity.pricing ?? {};
    const totals = ledger.totals ?? activity.totals ?? {};
    const paid = state?.subscription ?? userData().analyticsSettings?.subscription;
    const coverage = finite(totals.pricedRequests) && finite(totals.requests) ? `${amount(totals.pricedRequests)} / ${amount(totals.requests)}` : label('unknown');
    return `${description('feeNote')}
      ${rows(row('actualPaid',paid ? money(paid.amount,paid.currency) : money(pricing.subscriptionPaidUsd)))}
      ${subscriptionEditor(paid)}${actions(nav('usage','tokens'))}
      ${disclosure('showDetails',rows(row('priceVersion',pricing.version),row('priceCurrency',pricing.currency),row('coverage',coverage)))}`;
  }

  function updates() {
    const connection = state?.connection ?? {};
    const update = state?.updates ?? {};
    return `${rows(row('version',state?.version),row('backendVersion',connection.backendVersion),row('hostVersion',connection.hostVersion),row('status',typeof connection.aligned === 'boolean' ? label(connection.aligned ? 'aligned' : 'mismatch') : label('unknown')))}
      ${rows(row('channel', ['stable','preview'].includes(update.channel) ? label(update.channel) : label('unknown')))}
      ${update.available ? rows(row('availableUpdate',update.candidate ?? label('unknown')),row('lastSample',when(update.checkedAt))) : description(update.checkStatus==='checked'?'noUpdate':update.checkStatus==='unavailable'?'updateCheckFailed':'noHosted')}
      ${actions(action('check','check-updates'),action('notes','open-official',{value:'release-notes',disabled:update.releaseNotesAvailable === false}))}
      ${description(update.autostartAvailable ? 'autostartScript' : 'autostartUnavailable')}`;
  }

  function local() {
    const connection = state?.connection ?? {};
    const diagnostic = state?.diagnostics;
    const bytes = diagnostic?.statisticsBytes;
    const contents = diagnostic?.preview ?? diagnostic?.summary ?? diagnostic;
    const technical = state?.technical ?? userData().diagnostics?.technical ?? {};
    const raw = [
      ['model',technical.model],['technicalMode',technical.mode],['technicalEffort',technical.reasoningEffort],
      ['source',technical.source],['hostVersion',technical.hostVersion],['technicalCliVersion',technical.cliVersion],
      ['technicalCoverage',technical.coverage ?? userData().diagnostics?.coverage],['attachmentCoverage',technical.attachmentCoverage]
    ].filter(([,value]) => typeof value === 'string' && value);
    const technicalFields = raw.map(([key,value]) => row(key,value));
    const current = currentConnection();
    const recovery = current.action === 'resume' && api.onResume
      ? `<button type="button" class="m4-button is-primary" data-m4-command="resume" data-focus="m4-resume">${escape(current.actionLabel)}</button>`
      : action('reidentify','reidentify',{kind:'primary',disabled:busy});
    return `${rows(row('status',current.label),row('source',connection.source === 'rollout' ? label('rollout') : label('unknown')),row('lastSample',when(connection.sampledAt)))}
      ${actions(recovery,action('refresh'))}
      ${actions(action('copyDiagnostics','copy-diagnostics',{disabled:!diagnostic}),action('exportDiagnostics','export-diagnostics',{disabled:!diagnostic}),action('openExportFolder','open-diagnostics-folder'))}
      ${description(bytes === 0 ? 'clearNone' : 'clearHelp')}${confirm === 'clear-statistics' ? confirmActions('clear-statistics') : actions(action('clear','confirm-clear',{disabled:!diagnostic}))}
      ${disclosure('showDetails',`${rows(row('scope',connection.threadId),row('sampleTime',amount(connection.sampleMillis,' ms')),row('backendVersion',connection.backendVersion),row('cacheBytes',amount(bytes,' B')),...technicalFields)}
      ${actions(action('diagnostics','preview-diagnostics',{disabled:!contents}))}
      ${previewDiagnostics && contents ? `<pre class="m4-code">${escape(typeof contents === 'string' ? contents : JSON.stringify(contents,null,2))}</pre>` : ''}`)}`;
  }

  const pages = {appearance,interaction,account,host,context,proxy,fees,updates,local};

  function paint(force = false) {
    const data = userData();
    const fees = section==='fees' ? [data.ledger,data.analyticsSettings?.subscription,data.identity?.activity?.pricing,data.identity?.activity?.totals] : null;
    const connection = section === 'local' ? currentConnection().key : null;
    const value = JSON.stringify([section,locale(),surface(),state,status,statusDetail,problem,busy,confirm,candidate,previewDiagnostics,fees,connection,editingPaid,reminderDraft,...(api.docks ?? [])]);
    if (!force && stamp === value) return;
    stamp = value;
    const item = id => `<button type="button" class="m4-button" data-m4-section="${id}" data-focus="m4-section-${id}" ${id === section ? 'aria-current="page"' : ''}>${t(id)}</button>`;
    template.innerHTML = `<nav class="m4-sections" aria-label="${t('settings')}">
      <div class="m4-primary-groups" data-key="m4-primary">${primary.map(item).join('')}</div>
      <details class="m4-advanced" data-key="m4-advanced"${advanced.includes(section) ? ' open' : ''}><summary>${t('advanced')}</summary><div>${advanced.map(item).join('')}</div></details>
      </nav><div class="m4-content" data-key="m4-content" aria-labelledby="m4-section-title"><h2 id="m4-section-title" tabindex="-1">${t(section)}</h2>
      ${status || busy ? `<div class="m4-notice${problem?' is-error':''}" data-key="m4-notice" role="status">${t(busy ? 'busy' : status)}${statusDetail && !busy ? ` <span>${escape(statusDetail)}</span>` : ''}</div>` : ''}<div class="m4-section-body" data-key="m4-page-${section}">${pages[section]()}</div></div>`;
    patchChildren(node,template.content);
    if (focusTop && node.isConnected) {
      node.querySelector('#m4-section-title')?.focus({preventScroll:true});
      focusTop = false;
    }
  }

  async function refresh({show = false} = {}) {
    if (!api.invoke) return;
    if (request && !show) return;
    const marker = {};
    request = marker;
    seenAt = Date.now();
    if (!state && show) {status='loading';paint();}
    try {
      const next = await api.invoke('release_state');
      if (request !== marker) return;
      if (next && typeof next === 'object') state = next;
      else if (show) throw new Error('release-state');
      if (show) status = 'done';
      else if (status === 'loading') status = '';
      if (show) problem = false;
    } catch {
      if (request !== marker) return;
      if (show || !state) { status='unavailable'; problem=true; }
    } finally {
      if (request===marker) { request=null; paint(); }
    }
  }

  async function run(command,payload,success='done') {
    if (!api.invoke || busy) return;
    busy = true;
    status = '';
    confirm = null;
    statusDetail = '';
    problem = false;
    paint();
    try {
      const result = await api.invoke('release_action',{action:command,payload:payload ?? null});
      if (result === false || result?.ok === false) throw new Error('release-action');
      status = command === 'check-updates' && !result?.checkStatus ? 'noHosted' : success;
      if (command === 'probe-proxy') probeResult = result;
      if (typeof result?.path === 'string') statusDetail = result.path;
      if (command === 'save-subscription') {editingPaid = false;paidDraft = null;}
      if (command === 'clear-statistics') await api.invoke('gate_refresh');
      request=null;
      await refresh();
    } catch { status=command==='copy-diagnostics'?'clipboardFailed':'error';problem=true; }
    finally {
      busy=false;paint();
      if (pendingReminder) void flushReminder();
    }
  }

  async function flushReminder() {
    if (!pendingReminder || busy) return;
    const value = pendingReminder;
    pendingReminder = null;
    await run('save-preferences',{quotaReminder:value});
    if (reminderDraft === value) {reminderDraft = null;paint();}
  }

  function saveReminder(form) {
    if (!form.reportValidity()) return;
    const values = new FormData(form);
    const value = {enabled:values.has('reminder'),period:values.get('reminderPeriod'),remaining:Number(values.get('remaining'))};
    if (JSON.stringify(value) === JSON.stringify(reminderDraft ?? preferences().quotaReminder)) return;
    reminderDraft = value;
    pendingReminder = value;
    void flushReminder();
  }

  async function saveSurface(patch) {
    try {
      const saved = await api.setPrefs?.(patch);
      if (saved) api = {...api,preferences:saved};
      status=Object.keys(patch).some(key => ['orbPosition','barOffset'].includes(key)) ? 'done' : '';
      problem=false;
    } catch { status='error';problem=true; }
    paint();
  }

  function pick(destination) {
    section = groups.includes(destination) ? destination : groups[0];
    status = '';
    statusDetail = '';
    confirm = null;
    candidate = '';
    editingPaid = false;
    paidDraft = null;
    previewDiagnostics = false;
    focusTop = true;
    paint(true);
    const scroller = node.closest('.m2-panel-scroll,.wb-scroll');
    if (scroller) scroller.scrollTop = 0;
  }

  node.addEventListener('click', async event => {
    const target = event.target.closest('button');
    if (!target) return;
    const {m4Section,m4Command,m4Dock,m4Value} = target.dataset;
    if (!m4Section && !m4Command && !m4Dock) return;
    event.stopPropagation();
    if (m4Section) { pick(m4Section); return; }
    if (m4Dock) { await api.onDock?.(m4Dock); return; }
    if (m4Command === 'navigate') { await api.onNavigate?.(m4Value); return; }
    if (['preview-recommended','confirm-clear','confirm-cli','cancel'].includes(m4Command)) {
      confirm = { 'preview-recommended':'recommended','confirm-clear':'clear-statistics','confirm-cli':'apply-cli-window' }[m4Command];
      paint();
      node.querySelector(confirm ? `[data-m4-command="${confirm==='recommended'?'apply-recommended':confirm}"]` : '[data-m4-section][aria-current]')?.focus({preventScroll:true});
      return;
    }
    if (m4Command === 'refresh') { await refresh({show:true}); return; }
    if (m4Command === 'reidentify' || m4Command === 'resume') {
      try {
        if (m4Command === 'resume') await api.onResume();
        else await api.invoke('gate_refresh');
        status='reidentifying';problem=false;paint();
        await refresh();
        status='';
      } catch { status='error';problem=true; }
      paint(true);return;
    }
    if (m4Command === 'edit-paid' || m4Command === 'cancel-paid') {
      editingPaid = m4Command === 'edit-paid';
      paidDraft = editingPaid ? {...(state?.subscription ?? userData().analyticsSettings?.subscription ?? {})} : null;
      paint(true);
      node.querySelector(editingPaid ? '[data-focus=m4-paid-amount]' : '[data-m4-command=edit-paid]')?.focus();
      return;
    }
    if (m4Command === 'preview-diagnostics') {previewDiagnostics=!previewDiagnostics;paint(true);return;}
    if (m4Command === 'reset-orb') {await saveSurface({orbPosition:null});return;}
    if (m4Command === 'reset-rail') {rail=null;await saveSurface({barOffset:[0,0]});return;}
    if (m4Command === 'copy-generated') {
      try { await navigator.clipboard.writeText(m4Value === 'rules' ? label(`rule${preferences().instructionLevel ?? 0}`) : m4Value === 'recovery' ? label('recoveryPrompt') : candidate); status='copied';problem=false; }
      catch {status='clipboardFailed';problem=true;}
      paint();return;
    }
    if (m4Command === 'open-official') {await run(m4Command,{target:m4Value});return;}
    if (m4Command === 'apply-recommended') {await run(m4Command,{reducedMotion:true,quotaReminder:{enabled:true,period:'week',remaining:10}});return;}
    if (m4Command === 'apply-cli-window') {
      const draft = budgetDraft();
      const form = node.querySelector('[data-m4-form=model]');
      if (!form?.reportValidity()) return;
      await run(m4Command,{model:draft.model || null,mode:draft.mode,tokens:draft.mode === 'fixed' ? Number(draft.tokens) : null});return;
    }
    if (m4Command === 'clear-statistics') {await run(m4Command,{confirmed:true});return;}
    await run(m4Command,null,m4Command==='copy-diagnostics'?'copied':'done');
  });

  node.addEventListener('input', event => {
    const input = event.target;
    if (input.form?.dataset.m4Form === 'subscription' && paidDraft) paidDraft[input.name] = input.value;
    if (input.dataset.axis !== undefined) {
      rail ??= [...(surface().barOffset ?? [0,0])];
      rail[Number(input.dataset.axis)] = input.value;
      const preview = node.querySelector('.m4-rail-preview');
      preview.style.setProperty('--axis', `${Math.max(-360,Math.min(360,Number(rail[0]) || 0)) / 12}px`);
      preview.style.setProperty('--lift', `${Math.max(-4,Math.min(4,Number(rail[1]) || 0))}px`);
      event.stopPropagation();
    }
    if (input.dataset.m4Model === 'model' || input.dataset.m4Model === 'tokens') {
      modelDraft = {...budgetDraft(),[input.dataset.m4Model]:input.value};
    }
    if (input.name === 'titleInput') titleDraft=input.value;
    if (input.name === 'draftInput') outline=input.value;
  });

  node.addEventListener('change', async event => {
    const input = event.target;
    if (!input.name) return;
    event.stopPropagation();
    if (input.form?.dataset.m4Form === 'subscription' && paidDraft) {paidDraft[input.name] = input.value;return;}
    if (input.form?.dataset.m4Form === 'reminder') { saveReminder(input.form);return; }
    if (input.hasAttribute('data-m4-surface')) {
      await saveSurface({[input.name]:input.type==='checkbox'?input.checked:input.value});return;
    }
    if (input.hasAttribute('data-m4-pref')) {
      const value = input.type==='checkbox' ? input.checked : input.name==='instructionLevel' ? Number(input.value) : input.value;
      await run('save-preferences',{[input.name]:value}, input.name === 'reducedMotion' ? '' : 'done');return;
    }
    if (input.dataset.m4Model === 'scope') {
      const old = budgetDraft();
      const saved = preferences().windowPreferences;
      const next = input.value==='model'?saved?.models?.[old.model]:saved?.global;
      modelDraft={...old,scope:input.value,mode:next?.mode ?? 'default',tokens:next?.tokens ?? ''};paint(true);
    }
    if (input.dataset.m4Model === 'mode') {modelDraft={...budgetDraft(),mode:input.value};paint(true);}
    if (input.dataset.m4Model === 'preset' && input.value !== 'custom') {modelDraft={...budgetDraft(),tokens:Number(input.value)};paint(true);}
  });

  node.addEventListener('submit', async event => {
    const form = event.target;
    const type = form.dataset.m4Form;
    if (!type) return;
    event.preventDefault();event.stopPropagation();
    const values = new FormData(form);
    if (type==='rail') {
      rail=null;
      await saveSurface({barOffset:['axisX','axisY'].map(key=>Number(values.get(key)))});
    }
    if (type==='reminder') saveReminder(form);
    if (type==='subscription') {
      const value = Object.fromEntries(values);
      await run('save-subscription',{subscription:{...value,amount:Number(value.amount),currency:String(value.currency).trim().toUpperCase(),expiry:value.expiry || ''}});
    }
    if (type==='model') {
      const draft=budgetDraft();
      const original=preferences().windowPreferences ?? {global:{mode:'default'},models:{}};
      const option={mode:draft.mode,tokens:draft.mode==='fixed'?Number(draft.tokens):null};
      const patch={...original,scope:draft.scope};
      if(draft.scope==='model')patch.models={...original.models,[draft.model]:option};else patch.global=option;
      currentModel=draft.model;
      await run('save-preferences',{windowPreferences:patch});
    }
    if (type==='title' || type==='draft') {
      const submitted = String(values.get(`${type}Input`) ?? '').trim();
      if(!submitted)return;
      const first = submitted.split(/\r?\n/)[0].trim().replace(/^[\s#•]+/u,'').replace(/[。！？.!?]+$/u,'');
      candidate = type==='title' ? `讨论 · ${[...first].slice(0,35).join('')}` : `${label('draftPrompt')}\n\n${submitted}`;
      paint(true);
      node.querySelector('[data-m4-command=copy-generated]')?.focus({preventScroll:true});
    }
  });

  node.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !confirm) return;
    event.preventDefault();event.stopPropagation();
    confirm=null;paint();
    node.querySelector('[data-m4-section][aria-current]')?.focus({preventScroll:true});
  });

  return {
    node,
    get section() { return section; },
    restoreSection(destination) {
      if (groups.includes(destination) && section !== destination) {
        section = destination;
        paint(true);
      }
    },
    update(next) {
      api={...api,...next};
      const generation = userData().identity?.bindingGeneration ?? userData().scope?.bindingGeneration;
      if (key !== generation) {
        key=generation;
        state=state ? {...state, model:{...state.model,actual:null,observed:null,provider:null},technical:null,cache:null,connection:{...state.connection,threadId:null,status:'unknown',binding:'unknown',sampledAt:null,sampleMillis:null},diagnostics:null,quota:null,recovery:null} : undefined;
        request=null;
        seenAt=0;
      }
      paint();
      if (node.isConnected && (!seenAt || (Date.now()-seenAt>5000 && !node.contains(document.activeElement)))) void refresh();
    },
    pick,
  };
}
