// 结构化停止失败的隔离探针进程。
//
// 该夹具把「真实延迟的 Node Git 探针 + kill false/throw」放进独立进程，避免全局
// childProcess.spawn 垫片污染主测试进程或真实仓库；同时用 IPC 显式注入 SIGINT/SIGTERM
// 任务信号（Windows 上 child.kill(SIGINT) 会强杀进程，因此不能靠 OS 信号）。
//
// 用法：node fixtures/git-stop-failure-process.mjs <workspace> <mode> [arg...]
//   bridge  <killBehavior>              直接调用 Node 命令桥，断言 result.stop_failure
//   headless <signal|none> <killBehavior>  走 runHeadlessRequest 真实共享 Git API
//   agent                               真实 runAgent + 显式 SSE 夹具，验证 onToolCall/不续轮
//
// 所有延迟、kill 失败与管道错误都是显式故障注入，不代表真实 Git 延迟或后代进程树。
import childProcess from 'node:child_process';
import { createRequire } from 'node:module';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let tsxRegistered = false;
function loadTs(relativePath) {
  if (!tsxRegistered) {
    tsxRegistered = true;
    // headless 启动器可能已经注册过 tsx；重复 register() 在 tsx 4.23 会抛 Invalid URL，直接沿用。
    try { require('tsx/esm/api').register(); } catch { /* already registered by launcher */ }
  }
  return import(pathToFileURL(join(HERE, relativePath)).href);
}

const [workspace, mode, ...rest] = process.argv.slice(2);
const originalSpawn = childProcess.spawn;
const initialListeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };

let direct;
let directClose;
let gitSpawns = 0;
let invokes = [];
let fetchCount = 0;
let runCalls = 0;
let readySent = false;
const toolObservations = [];
let taskSignal;
let agentError;

/** 把 git 子进程替换成真实但永不退出的 Node 进程，并按需注入 kill 失败。 */
async function installGitProbe(killBehavior, onSpawn) {
  // 在任务和缩短预算之前等待真实进程ready；spawn返回不冒充就绪。
  direct = originalSpawn(process.execPath, ['-e', "setInterval(()=>{},1000);process.send('ready');"], {
    cwd: workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  directClose = new Promise(resolve => direct.once('close', (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('停止失败探针10秒内未就绪')), 10000);
    direct.once('message', () => { clearTimeout(timer); resolve(); });
    direct.once('error', error => { clearTimeout(timer); reject(error); });
  });
  if (killBehavior === 'throw') direct.kill = () => { throw new Error('injected kill failure'); };
  else direct.kill = () => false;
  childProcess.spawn = (program, args, options) => {
    if (program !== 'git') return originalSpawn(program, args, options);
    gitSpawns += 1;
    if (gitSpawns !== 1) throw new Error('停止失败后不允许启动第二个探针');
    if (onSpawn) onSpawn(direct);
    return direct;
  };
  syncBuiltinESMExports();
}

function signalReady(extra = {}) {
  if (readySent) return;
  readySent = true;
  process.send?.({ type: 'ready', gitPid: direct?.pid ?? null, ...extra });
}

async function cleanup() {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
  if (!direct) return { closed: false, alive: false, pid: null };
  const pid = direct.pid;
  const closed = directClose ?? new Promise(resolve => direct.once('close', (code, signal) => resolve({ code, signal })));
  const wasAlive = (() => { try { process.kill(pid, 0); return true; } catch { return false; } })();
  direct.ref();
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  let timer;
  let closeEvent;
  try { closeEvent = await Promise.race([closed, new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 3000); })]); }
  finally { clearTimeout(timer); }
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { alive = false; }
  return { closed: closeEvent !== 'timeout', closeEvent, alive, pid, wasAlive };
}

async function sendDone(summary) {
  summary.type = 'done';
  summary.mode = mode;
  summary.gitSpawns = gitSpawns;
  summary.listeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
  summary.initialListeners = initialListeners;
  if (typeof process.send !== 'function') {
    process.stdout.write(`\n__SUMMARY__${JSON.stringify(summary)}\n`);
    return;
  }
  await new Promise(resolve => process.send(summary, resolve));
  if (process.connected) process.disconnect();
}

if (mode === 'bridge') {
  const killBehavior = rest[0] ?? 'false';
  const controller = new AbortController();
  await installGitProbe(killBehavior, () => { signalReady(); controller.abort(); });
  let result;
  let elapsed;
  let failure;
  try {
    const { createCommandBridge } = await import('../node-command-bridge.mjs');
    const started = performance.now();
    result = await createCommandBridge({ workspace, allowWrite: false, gitQuerySignal: controller.signal })
      .invoke('git_status', { repoPath: '.' });
    elapsed = performance.now() - started;
  } catch (error) { failure = error instanceof Error ? error.message : String(error); }
  const closed = await cleanup();
  await sendDone({ killBehavior, elapsed: elapsed ?? null, result: result ?? null, failure: failure ?? null, directClose: closed });
} else if (mode === 'headless') {
  const signal = rest[0] ?? 'none';
  const killBehavior = rest[1] ?? 'false';
  const { runHeadlessRequest } = await import('../headless-run.mjs');
  await installGitProbe(killBehavior, child => {
    signalReady();
    if (signal === 'none') {
      // 无任务取消：显式注入管道读取错误触发收尾，证明 cancel=false 仍为 exit 6。
      setTimeout(() => { try { child.stdout.destroy(new Error('injected pipe error')); } catch { /* ignore */ } }, 30);
    }
  });
  const handleMessage = message => {
    if (message?.type !== 'interrupt') return;
    // Windows 上由父进程显式注入 Node 信号事件，而不是 OS Ctrl+C。
    process.emit(message.signal ?? 'SIGINT');
  };
  process.on('message', handleMessage);
  const events = [];
  let result;
  let failure;
  try {
    const request = { prompt: '停止失败探针', workspace, outputFormat: 'stream-json', allowWrite: false };
    result = await runHeadlessRequest(request, {
      resolveModel: () => ({ providerId: 'fixture', model: 'fixture-model', apiKey: 'fixture' }),
      onEvent: event => { events.push(event); process.stdout.write(`${JSON.stringify(event)}\n`); },
      run: async (_prompt, options) => {
        runCalls += 1;
        taskSignal = options.signal;
        const { gitStatus } = await loadTs('../../src/api/git.ts');
        await gitStatus(workspace, workspace);
        return { text: '不应到达', thinking: '', providerId: 'fixture', model: 'fixture-model',
          usage: { inputTokens: 0, outputTokens: 0, estimated: false }, usageByRoute: [],
          contextTokens: 0, switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
      },
    });
  } catch (error) { failure = error instanceof Error ? error.message : String(error); }
  process.removeListener('message', handleMessage);
  if (result) process.exitCode = result.exitCode;
  const terminals = events.filter(event => event.type === 'result');
  const errorEvent = events.find(event => event.type === 'error');
  const closed = await cleanup();
  await sendDone({ signal, killBehavior, runCalls, exitCode: result?.exitCode ?? null, success: result?.success ?? null,
    payload: result?.payload ?? null, terminalCount: terminals.length, terminalExitCode: terminals.at(-1)?.exitCode ?? null,
    errorEvent: errorEvent ?? null, agentSignalAborted: taskSignal?.aborted ?? null, failure: failure ?? null, directClose: closed });
} else if (mode === 'agent' || mode === 'review') {
  // 显式测试环境：fetch 走 Node，命令桥即真实共享 Git API，模型 SSE 是显式夹具。
  const storage = new Map();
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: key => { storage.delete(key); },
    clear: () => storage.clear(),
    key: index => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  };
  const controller = new AbortController();
  const { installNodeRuntime } = await import('../node-command-bridge.mjs');
  const runtime = installNodeRuntime(workspace, false, { gitQuerySignal: controller.signal });
  const { createPersistentKvFixture } = await loadTs('../../src/__tests__/persistent-kv-fixture.ts');
  const baseInvoke = async (command, args) => { invokes.push(command); return runtime.invoke(command, args); };
  const invoke = createPersistentKvFixture(baseInvoke, new Map());
  globalThis.window = {
    __TAURI_INTERNALS__: { invoke },
    __TAURI__: { core: { invoke } },
    __CODEGHOST_TEST__: true,
    __CODEGHOST_HEADLESS__: true,
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  globalThis.__TAURI_INTERNALS__ = globalThis.window.__TAURI_INTERNALS__;
  if (!globalThis.navigator) globalThis.navigator = { userAgent: 'CodeGhost-Test', platform: process.platform };
  if (!globalThis.document) globalThis.document = { addEventListener: () => undefined, removeEventListener: () => undefined };

  globalThis.fetch = async () => {
    fetchCount += 1;
    const lines = [
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'call_git', function: { name: mode === 'review' ? 'review_changes' : 'git_status', arguments: '{"repo_path":"."}' } },
        { index: 1, id: 'call_read', function: { name: 'read_file', arguments: '{"path":"source.txt"}' } },
      ] } }] },
      { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } },
      '[DONE]',
    ];
    const body = lines.map(line => `data: ${typeof line === 'string' ? line : JSON.stringify(line)}\n\n`).join('');
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  await installGitProbe('false', () => { signalReady(); controller.abort(); });

  const { runAgent } = await loadTs('../../src/api/agent.ts');
  const { saveModelRoutingConfig, saveProviderOverride } = await loadTs('../../src/api/providerConfig.ts');
  saveProviderOverride('qwen', { enabled: true, models: ['fixture'] });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
  const { getStopUnconfirmed, executionFailureExitCode } = await loadTs('../../src/api/executionFailure.ts');
  try {
    await runAgent('读取状态', {
      providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key',
      workspacePath: workspace, sessionId: 'stop-failure-agent', runId: 'stop-failure-agent-run',
      allowedTools: [mode === 'review' ? 'review_changes' : 'git_status', 'read_file'], maxIterations: 4, mode: 'fullauto',
      signal: controller.signal,
      onToolCall: (call, result) => toolObservations.push({ name: call.name, success: result.success,
        stopFailure: result.stopFailure ?? null, error: result.error ?? null }),
    });
  } catch (error) { agentError = error; }
  const closed = await cleanup();
  await sendDone({ fetchCount, invokes, toolObservations, gitSpawns,
    agentSignalAborted: controller.signal.aborted,
    errorMessage: agentError instanceof Error ? agentError.message : String(agentError ?? ''),
    errorName: agentError instanceof Error ? agentError.name : null,
    stopFailure: agentError ? getStopUnconfirmed(agentError) ?? null : null,
    exitCode: agentError ? executionFailureExitCode(agentError, controller.signal) : 0,
    directClose: closed });
} else {
  await sendDone({ error: `未知模式：${mode}` });
}
