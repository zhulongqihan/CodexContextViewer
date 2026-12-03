const messages = {
  waiting: ['等待打开 Codex','等待開啟 Codex','Waiting for Codex','等待 Codex','等待 Codex','Waiting',null],
  background: ['切回 Codex 继续识别','切回 Codex 繼續辨識','Return to Codex to continue','切回 Codex','切回 Codex','Codex inactive',null],
  paused: ['已暂停会话采集','已暫停對話擷取','Session collection paused','已暂停','已暫停','Paused','resume'],
  indexing: ['正在整理本地会话记录','正在整理本機對話記錄','Preparing local chat records','整理记录','整理記錄','Preparing','choose'],
  empty: ['还没有本地会话记录，发一条消息后再试','還沒有本機對話記錄，傳送一則訊息後再試','No local chat records yet. Send a message in Codex, then try again.','暂无记录','暫無記錄','No records','retry'],
  partial: ['部分会话记录读不全，可手动选择当前对话','部分對話記錄讀不完整，可手動選擇目前對話','Some chat records are incomplete. Select the current chat.','记录不全','記錄不全','Incomplete','choose'],
  identifying: ['正在识别当前对话','正在辨識目前對話','Identifying this chat','识别中','辨識中','Identifying','choose'],
  reading: ['已找到聊天标题，正在读取这条聊天的记录','已找到對話標題，正在讀取這段對話的記錄','Found the chat title. Reading its local record.','读取中','讀取中','Reading','choose'],
  mismatch: ['找到了同名记录，当前消息还对不上。可以选择这条聊天','找到同名記錄，目前的訊息還對不上。可以選擇這段對話','The title matches a record. The messages do not match yet. You can choose the chat.','待确认','待確認','Unconfirmed','choose'],
  unmatched: ['本地记录里还没找到当前消息，可以选择这条聊天','本機記錄裡還沒找到目前的訊息，可以選擇這段對話','These messages have not been found in the local records yet. You can choose the chat.','待核对','待核對','No match','choose'],
  insufficient: ['当前可见的文字不足以确认对话，可滚动到较长的消息','目前可見的文字不足以確認對話，可捲動到較長的訊息','Scroll to a longer message to help identify this chat.','文字不足','文字不足','More text','choose'],
  viewport: ['暂时读不到聊天正文，可切回聊天或选择会话','暫時讀不到對話內容，可切回聊天或選擇對話','The chat text is unavailable. Return to the chat or choose it manually.','未读到正文','未讀到內文','No text','choose'],
  ambiguous: ['发现相似对话','找到相似對話','Found similar chats','相似对话','相似對話','Several fit','choose'],
  timeout: ['识别超时，可重试或选择会话','辨識逾時，可重試或選擇對話','Identification timed out','已超时','已逾時','Timed out','retry'],
  unavailable: ['暂时读不到本地会话记录','暫時讀不到本機對話記錄','Local chat records unavailable','读取失败','讀取失敗','Unavailable','retry'],
  pinning: ['正在查找要固定的会话','正在尋找要固定的對話','Finding the chat to pin','核对中','核對中','Verifying',null],
  'pin-unavailable': ['暂时找不到要固定的会话','暫時找不到要固定的對話','Chat to pin is unavailable','未固定','未固定','Not pinned','choose'],
  bound: ['自动跟随中','自動跟隨中','Following current chat','已跟随','已跟隨','Following',null],
  pinned: ['已固定会话','已固定對話','Chat pinned','已固定','已固定','Pinned',null],
};

const actions = {
  resume: ['恢复采集','恢復擷取','Resume'],
  choose: ['选择会话','選擇對話','Choose chat'],
  retry: ['重新识别','重新辨識','Try again'],
};

function stateOf(snapshot, identity) {
  const reason = identity.reason ?? '';
  if (snapshot?.rolloutsDisabled || snapshot?.collectionStatus === 'paused' || reason === 'read-only-source-disabled') return 'paused';
  if (identity.status === 'pinned' || identity.status === 'bound') return identity.status;
  if (reason === 'no-confirmed-codex-window' && snapshot?.status === 'passive-visible' && snapshot.generation > 0) return 'background';
  if (reason === 'no-confirmed-codex-window' || reason === 'no-codex-window') return 'waiting';
  if (reason === 'fixed-record-unavailable') return 'pin-unavailable';
  if (reason === 'pin-verification-pending' || identity.pinTarget) return 'pinning';
  if (/ambiguous|not-unique|multiple-match/.test(reason)) return 'ambiguous';
  if (/timeout|budget-exceeded/.test(reason)) return 'timeout';
  if (reason === 'no-match') return 'unmatched';
  if (reason === 'candidate-record-pending') return 'reading';
  if (reason === 'candidate-body-mismatch' || reason === 'candidate-body-pending') return 'mismatch';
  if (['uia-insufficient-visible-fragments','insufficient-evidence','viewport-slice-unproven'].includes(reason)) return 'insufficient';
  if (['uia-chat-viewport-unproven','uia-text-provider-unavailable','no-confirmed-body'].includes(reason)) return 'viewport';
  if (reason === 'candidate-record-unavailable') return 'partial';
  if (reason === 'no-local-session-records') return 'empty';
  if (/coverage-incomplete|indexing/.test(reason) || identity.status === 'indexing') return 'indexing';
  if (/unavailable|read-failed/.test(reason) || ['error','failed'].includes(identity.status) || snapshot?.collectionStatus === 'unavailable') return 'unavailable';
  if (!reason && snapshot?.collectionStatus === 'indexing') return 'indexing';
  return 'identifying';
}

export function connectionStatus(snapshot, locale = 'zh-CN') {
  const identity = snapshot?.identity ?? snapshot ?? {};
  const column = locale === 'en' ? 2 : locale === 'zh-TW' ? 1 : 0;
  const key = stateOf(snapshot, identity);
  const words = messages[key];
  const action = words[6];
  return { key, label: words[column], short: words[column + 3], action, actionLabel: actions[action]?.[column] };
}

const matchStates = new Set(['identifying','unmatched','insufficient','viewport','ambiguous','timeout','mismatch']);
const recordStates = new Set(['indexing','reading','partial','empty','unavailable']);
const matchWords = {
  start: ['快速匹配','快速配對','Match now'],
  busy: ['匹配中','配對中','Matching'],
  choose: actions.choose,
  unconfirmed: ['未能确认','未能確認','Unconfirmed'],
  changed: ['窗口已切换','視窗已切換','Window changed'],
  inactive: ['请切回聊天','請切回對話','Return to chat'],
  paused: ['采集已暂停','擷取已暫停','Paused'],
  pinned: ['已固定会话','已固定對話','Chat pinned'],
};

export function matchLabel(phase, locale) {
  return matchWords[phase]?.[locale === 'en' ? 2 : locale === 'zh-TW' ? 1 : 0] ?? '';
}

// Native matching continues independently. The deadline only offers a manual choice.
export function createQuickMatch(invoke, repaint) {
  let request = null;
  const generationOf = snapshot => snapshot?.identity?.bindingGeneration ?? snapshot?.bindingGeneration;
  const hostOf = snapshot => snapshot?.hostGeneration ?? snapshot?.generation;

  function reset() {
    clearTimeout(request?.timer);
    request = null;
  }

  function finish(current, reason) {
    if (request !== current || current.result) return;
    clearTimeout(current.timer);
    current.result = reason;
  }

  function phase(snapshot, key) {
    const generation = generationOf(snapshot);
    if (request && hostOf(snapshot) !== request.host) reset();
    if ((!matchStates.has(key) && !(request && recordStates.has(key))) || !Number.isSafeInteger(generation) || generation < 0) {
      reset();
      return null;
    }
    if (!request) return 'start';
    if (request.target !== null && generation >= request.target && key !== 'identifying' && key !== 'reading') {
      finish(request,'unconfirmed');
      if (request.result === 'unconfirmed') request.resultKey = key;
    }
    return request.result ? 'choose' : 'busy';
  }

  async function start(snapshot, key) {
    if (phase(snapshot, key) !== 'start') return;
    const expected = generationOf(snapshot);
    const current = {host:hostOf(snapshot), target:null, result:null};
    request = current;
    current.timer = setTimeout(() => {
      if (request !== current) return;
      finish(current,'unconfirmed');
      repaint();
    },3000);
    repaint();
    try {
      const target = await invoke('gate_quick_match', {expectedGeneration:expected});
      if (request !== current) return;
      if (Number.isSafeInteger(target) && (target === expected || target === expected + 1)) current.target = target;
      else finish(current,'unconfirmed');
    } catch (error) {
      if (request !== current) return;
      const reason = String(error?.message ?? error);
      finish(current, {
        'window-scope-changed':'changed', 'viewer-not-active':'inactive', 'no-confirmed-codex-window':'inactive',
        'read-only-source-disabled':'paused', 'window-is-pinned':'pinned',
      }[reason] ?? 'unconfirmed');
    }
    repaint();
  }

  function result(locale, detailed = false) {
    if (!request?.resultKey) return matchLabel(request?.result,locale);
    const column = locale === 'en' ? 2 : locale === 'zh-TW' ? 1 : 0;
    return messages[request.resultKey][column + (detailed ? 0 : 3)];
  }
  return {phase, start, reset, result};
}
