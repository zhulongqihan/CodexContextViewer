import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';

const [executable, runtimeRoot] = process.argv.slice(2);
const root = fs.realpathSync(runtimeRoot);
assert.equal(root.toLowerCase(), path.resolve(runtimeRoot).toLowerCase());
assert.notEqual(root, path.parse(root).root, 'Use a dedicated Viewer runtime directory.');

const report = {
  source: 'standalone-codex-cli',
  sampledAt: new Date().toISOString(),
  desktopConnection: false,
  modelSource: 'synthetic-loopback-provider',
  commands: [],
  observations: {},
};

function removeOwnedEntry(entry, parent) {
  const info = fs.lstatSync(entry);
  const resolved = fs.realpathSync(entry);
  assert.equal(path.dirname(resolved).toLowerCase(), parent.toLowerCase());
  assert.equal(info.isSymbolicLink(), false);
  if (!info.isDirectory()) {
    fs.unlinkSync(entry);
    return;
  }
  for (const name of fs.readdirSync(entry)) {
    removeOwnedEntry(path.join(entry, name), resolved);
  }
  fs.rmdirSync(entry);
}

let requestCount = 0;
let unexpectedRequests = 0;
const provider = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization) {
    unexpectedRequests++;
    req.resume();
    res.writeHead(404).end();
    return;
  }
  req.on('end', () => {
    const seq = ++requestCount;
    const respId = 'resp_spike_' + seq;
    const msgId = 'msg_spike_' + seq;
    const text = seq === 1 ? 'SYNTHETIC FIRST TURN' : 'SYNTHETIC CONTEXT SUMMARY';
    const message = {
      id: msgId, type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    };
    const response = {
      id: respId, object: 'response', created_at: 0,
      model: 'spike-synthetic', status: 'completed', output: [message],
      usage: {
        input_tokens: 32 + seq, input_tokens_details: { cached_tokens: 8 },
        output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 39 + seq,
      },
    };
    const events = [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...message, status: 'in_progress', content: [] } },
      { type: 'response.output_text.delta', item_id: msgId, output_index: 0, content_index: 0, delta: text },
      { type: 'response.output_item.done', output_index: 0, item: message },
      { type: 'response.completed', response },
    ];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    events.forEach((event, i) => {
      res.write('event: ' + event.type + '\ndata: ' + JSON.stringify({ sequence_number: i, ...event }) + '\n\n');
    });
    res.end();
  });
  req.resume();
});

let runDir;
let cli;

function bounded(promise, duration, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), duration);
    }),
  ]).finally(() => clearTimeout(timer));
}

try {
  runDir = fs.mkdtempSync(path.join(root, 'probe-data-'));
  const temp = path.join(runDir, 'temp');
  const state = path.join(runDir, 'state');
  const work = path.join(runDir, 'work');
  for (const dir of [temp, state, work]) fs.mkdirSync(dir);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const origin = 'http://127.0.0.1:' + provider.address().port;
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: temp, TMP: temp,
    USERPROFILE: runDir, APPDATA: runDir, LOCALAPPDATA: runDir,
    CODEX_HOME: state, CODEX_SQLITE_HOME: state,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(runDir, 'fixture-git-config'),
    HTTPS_PROXY: origin, HTTP_PROXY: origin, ALL_PROXY: origin,
    NO_PROXY: '127.0.0.1',
    RUST_LOG: 'error',
  };
  const config = [
    'cli_auth_credentials_store = "ephemeral"',
    'check_for_update_on_startup = false',
    'chatgpt_base_url = "' + origin + '/disabled"',
    'openai_base_url = "' + origin + '/disabled"',
    'model = "spike-synthetic"',
    'model_provider = "spike-local"',
    'model_context_window = 16384',
    'project_root_markers = []',
    'project_doc_max_bytes = 0',
    'approval_policy = "never"',
    'sandbox_mode = "read-only"',
    'web_search = "disabled"',
    '[analytics]', 'enabled = false',
    '[otel]', 'exporter = "none"', 'metrics_exporter = "none"', 'trace_exporter = "none"',
    '[features]', 'apps = false', 'plugins = false', 'remote_control = false',
    'remote_models = false', 'remote_plugin = false', 'respect_system_proxy = false',
    'memories = false', 'shell_tool = false', 'shell_snapshot = false',
    '[model_providers.spike-local]',
    'name = "Local synthetic fixture"',
    'base_url = "' + origin + '/v1"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(state, 'config.toml'), config, { flag: 'wx' });

  cli = spawn(executable, ['app-server', '--strict-config', '--listen', 'stdio://'], {
    cwd: work, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const exited = once(cli, 'close');
  const messages = [];
  const rpcDeadline = Date.now() + 40000;
  let invalidLines = 0;
  let processError = null;
  const readers = [];
  cli.on('error', error => { processError = error.code; });
  cli.stdin.on('error', error => { processError ??= error.code; });
  cli.stderr.on('data', () => { report.childWroteStderr = true; });
  const lines = readline.createInterface({ input: cli.stdout });
  lines.on('line', line => {
    try {
      messages.push(JSON.parse(line));
      for (const reader of readers) reader();
    } catch {
      invalidLines++;
    }
  });
  async function expectMessage(predicate, label) {
    const existing = messages.find(predicate);
    if (existing) return existing;
    let check;
    try {
      return await bounded(Promise.race([
        new Promise(resolve => {
          check = () => {
            const found = messages.find(predicate);
            if (found) resolve(found);
          };
          readers.push(check);
        }),
        exited.then(() => { throw new Error('App Server exited before ' + label); }),
      ]), Math.min(10000, Math.max(1, rpcDeadline - Date.now())), 'Timed out waiting for ' + label);
    } finally {
      if (check) readers.splice(readers.indexOf(check), 1);
    }
  }
  const send = message => cli.stdin.write(JSON.stringify(message) + '\n');
  let requestId = 0;
  async function request(method, params) {
    const id = ++requestId;
    const event = { method, status: 'sent' };
    report.commands.push(event);
    send({ id, method, params });
    const response = await expectMessage(msg => msg.id === id &&
      ('result' in msg || 'error' in msg), method);
    event.status = response.error ? 'error' : 'result';
    if (response.error) event.errorCode = response.error.code;
    return response;
  }
  try {
    const init = await request('initialize', {
      clientInfo: { name: 'ccv-spike', title: 'CCV isolated spike', version: '0.0.0' },
    });
    assert.ok(init.result);
    report.observations.serverVersion = init.result.userAgent?.match(/\/(\d+[.\w-]*)/)?.[1] ?? null;
    send({ method: 'initialized', params: {} });

    const readMissing = await request('thread/read', {
      threadId: '33333333-3333-4333-8333-333333333333',
    });
    report.observations.threadReadUnknownRejected = Boolean(readMissing.error && !readMissing.result);

    const quotas = await request('account/rateLimits/read', {});
    report.observations.quotaReadRequiresAuthentication =
      Boolean(quotas.error && /authenticat|log\s*in|sign\s*in|not logged/i.test(quotas.error.message));
    report.observations.realQuotaReturned = Boolean(quotas.result?.rateLimits);

    const started = await request('thread/start', { cwd: work, model: 'spike-synthetic' });
    assert.ok(started.result?.thread?.id, 'No synthetic thread ID from thread/start');
    const threadId = started.result.thread.id;
    const turn = await request('turn/start', {
      threadId,
      input: [{ type: 'text', text: 'Reply with a synthetic marker. No tools.', text_elements: [] }],
    });
    assert.ok(turn.result?.turn?.id, 'No synthetic turn ID from turn/start');
    const turnId = turn.result.turn.id;
    const terminal = await expectMessage(msg => msg.method === 'turn/completed' &&
        msg.params?.turn?.id === turnId, 'first synthetic turn');
    report.observations.syntheticTurnCompleted = terminal.params.turn.status === 'completed';
    const read = await request('thread/read', { threadId });
    report.observations.threadReadReturnsSyntheticThread =
      read.result?.thread?.id === threadId && read.result?.thread?.status != null;
    report.observations.threadReadStatus = read.result?.thread?.status?.type ?? null;

    const usage = messages.find(msg => msg.method === 'thread/tokenUsage/updated' &&
      msg.params?.threadId === threadId && msg.params?.turnId === turnId);
    report.observations.syntheticUsageNotification = usage ? {
      thread: 'S1',
      turn: 'T1',
      lastTotalTokens: usage.params.tokenUsage?.last?.totalTokens,
      cumulativeTotalTokens: usage.params.tokenUsage?.total?.totalTokens,
      window: usage.params.tokenUsage?.modelContextWindow,
    } : null;

    const compact = await request('thread/compact/start', { threadId });
    if (compact.result) {
      const terminalCompaction = await expectMessage(msg => msg.method === 'turn/completed' &&
        msg.params?.threadId === threadId && msg.params.turn?.id !== turnId, 'synthetic compaction turn');
      report.observations.syntheticCompactionTurn = terminalCompaction.params.turn.status;
      const compactionEvents = messages
        .filter(msg => (msg.method === 'item/started' || msg.method === 'item/completed') &&
          msg.params?.threadId === threadId && msg.params.turnId === terminalCompaction.params.turn.id &&
          msg.params.item?.type === 'contextCompaction');
      report.observations.syntheticCompactionEvents = compactionEvents.map(msg => msg.method);
      report.observations.syntheticCompactionCorrespondence =
        compactionEvents.length === 2 && compactionEvents[0].method === 'item/started' &&
        compactionEvents[1].method === 'item/completed' &&
        compactionEvents[0].params.item.id === compactionEvents[1].params.item.id;
    }
  } finally {
    cli.stdin.end();
    let forced = false;
    let close;
    try {
      close = await bounded(exited, 4000, 'Waiting for App Server exit');
    } catch {
      forced = cli.kill();
      close = await bounded(exited, 4000, 'Waiting for forced App Server exit');
    } finally {
      lines.close();
    }
    report.process = {
      closed: Boolean(close), exitCode: close?.[0], signal: close?.[1], forced, invalidLines, processError,
    };
  }
} catch (error) {
  const message = error?.message ?? 'Unknown error';
  report.blocker = /^(?:App Server exited before |Timed out waiting for |No synthetic |Waiting for )/.test(message)
    ? message : 'Unable to complete the isolated probe (' + (error.code ?? error.name) + ')';
} finally {
  provider.closeAllConnections();
  if (provider.listening) await new Promise(resolve => provider.close(resolve));
  report.observations.loopbackProviderRequests = requestCount;
  report.observations.unexpectedLoopbackRequests = unexpectedRequests;
  if (runDir && (!cli || cli.exitCode !== null || cli.signalCode !== null || !cli.pid)) {
    removeOwnedEntry(runDir, root);
    report.temporaryFilesReleased = !fs.existsSync(runDir);
  }
  process.stdout.write(JSON.stringify(report));
}

