// 结构化「子 Agent 停止失败」端到端隔离探针进程。
//
// 与 fixtures/git-stop-failure-process.mjs 同一模式，但把停止失败放进「父任务 → 子任务」
// 的分发链路里，验证事实能否穿过调度器、分发 toolResult、父 runAgent，最后落到 headless 终态。
//
// 目标链路（真实 runHeadlessRequest，不注入 run，内部调用真 runAgent + 显式 SSE 夹具）：
//   1. 父模型第 1 次 fetch：tools 同时返回 dispatch_subagents(reader) 与后续 read_file；
//   2. 子模型第 2 次 fetch：返回 git_status；
//   3. 命令桥为真实 Git 查询 spawn 出 Node 探针（kill=false），探针经 IPC 通知父进程注入中断；
//   4. 同一个宿主信号贯穿到底层 Git runtime，2 秒后生成结构化 stop_failure；
//   5. 子任务带 stopFailure / stopFailureSourceTaskId / stopFailureContext，批次被阻断；
//   6. dispatch toolResult 携带 stopFailure + stopContext（sourceTaskId 与 tasks 摘要）；
//   7. 父 runAgent 抛出带事实的错误；headless 终态 exit 6，payload 与 error 事件同时含
//      stopFailure 与 stopContext；
//   8. 不产生第 3 次模型请求，也不执行同批后续 read_file（dispatch 先于 read_file，抛出即终止）。
//
// 用法：
//   node fixtures/subagent-stop-process.mjs <workspace> [mode] [signal]
//     mode   failure（默认，最重要的路径：只分发一次子任务并停止）| normal（可选，无串扰成功路径）
//     signal 父进程经 IPC 注入的信号名，默认 SIGINT（Windows 上不能靠 child.kill(SIGINT)）
//
// IPC 协议：
//   子 → 父  { type: 'ready', mode, gitPid }  真实 Git 探针已就绪，父进程此刻注入中断
//   子 → 父  { type: 'done', ...summary }     运行结束，携带全部事实与清理结果
//   父 → 子  { type: 'interrupt', signal }    触发 process.emit(signal)，同一信号到底层 runtime
//
// 约定：
//   - 探针 kill=false、延迟、注入的中断都是显式故障注入，不代表真实 Git 行为或真实后代进程树；
//   - 夹具自身用 SIGKILL 清理探针，不是产品停止证据（cleanup.wasAlive/alive 只证明无残留活进程）；
//   - 只读工作区，绝不 stash / clean / reset 真实仓库。
//   - summary.subTaskUpdates 来自已透传的本地生命周期观察；终态的权威停止事实
//     由 summary.failureobs.stopContext.tasks 及headless payload核对。
//   - 必须由父进程用 `node --import tsx` 拉起（runHeadlessRequest 内部会注册一次 tsx）。
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
function loadTs(relativePath) {
  // 关键：不能在这里调用 tsx.register()。runHeadlessRequest 内部会注册一次，
  // 而 tsx 4.23 重复 register() 会抛 Invalid URL。因此夹具必须由父进程用
  // `node --import tsx` 拉起（与 git-stop-failure.test.mjs 同一约定），这里只做动态 import。
  return import(pathToFileURL(join(HERE, relativePath)).href);
}

const [workspace, mode = 'failure', ...rest] = process.argv.slice(2);
if (!workspace) {
  process.stderr.write('用法：node fixtures/subagent-stop-process.mjs <workspace> [failure|normal] [signal]\n');
  process.exit(2);
}
const interruptSignal = rest[0] || 'SIGINT';
const originalSpawn = childProcess.spawn;
const initialListeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };

let direct;
let directClose;
let gitSpawns = 0;
let fetchCount = 0;
let readySent = false;
let interrupted = false;
let runtimeConfigured = false;
const invokes = [];
const subTaskUpdates = [];
const eventLog = [];
let terminalSession = null;
let runResult = null;
let thrown = null;

// ── 最小 WebView 垫片：让 providerConfig 等模块在 installGlobals 之前也能安全 import ──
// runHeadlessRequest 随后会用 installGlobals 覆盖 window/localStorage，此垫片只在预加载期生效。
if (!globalThis.window) {
  const stubStorage = new Map();
  globalThis.window = {
    __TAURI_INTERNALS__: { invoke: async () => null },
    __TAURI__: { core: { invoke: async () => null } },
    __CODEGHOST_TEST__: true,
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    localStorage: {
      getItem: key => stubStorage.get(key) ?? null,
      setItem: (key, value) => { stubStorage.set(key, String(value)); },
      removeItem: key => { stubStorage.delete(key); },
      clear: () => stubStorage.clear(),
      key: index => [...stubStorage.keys()][index] ?? null,
      get length() { return stubStorage.size; },
    },
  };
}
if (!globalThis.localStorage) globalThis.localStorage = globalThis.window.localStorage;
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'CodeGhost-Test', platform: process.platform };
// 关键：这里不要预置 globalThis.document。runHeadlessRequest 在 installGlobals 之前会
// require('tsx/esm/api').register()，而 tsx 在检测到 document 存在时会用 document.baseURI
// 解析自身 loader；最小 document 没有 baseURI 会抛 Invalid URL。让 installGlobals 稍后自己装。

// 预加载：start 事件处理器是同步的，必须在 run 之前把模块取好。
const { createPersistentKvFixture } = await loadTs('../../src/__tests__/persistent-kv-fixture.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await loadTs('../../src/api/providerConfig.ts');

/** 把 Git 子进程替换成真实但永不退出的 Node 探针，并注入 kill=false。 */
async function installGitProbe() {
  // 在任务和缩短预算之前等待真实进程 ready；spawn 返回不冒充就绪。
  direct = originalSpawn(process.execPath, ['-e', "setInterval(()=>{},1000);process.send('ready');"], {
    cwd: workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  directClose = new Promise(resolve => direct.once('close', (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('停止失败探针10秒内未就绪')), 10000);
    direct.once('message', () => { clearTimeout(timer); resolve(); });
    direct.once('error', error => { clearTimeout(timer); reject(error); });
  });
  // kill=false：宿主请求停止会得到「返回false」，探针不退出，因此停止必然「未确认」。
  direct.kill = () => false;
  childProcess.spawn = (program, args, options) => {
    if (program !== 'git') return originalSpawn(program, args, options);
    gitSpawns += 1;
    if (gitSpawns !== 1) throw new Error('停止失败后不允许启动第二个 Git 探针');
    // 真实 Git invoke spawn 发生：通知父进程注入中断；同一探针只被返回一次。
    signalReady({ gitPid: direct.pid });
    return direct;
  };
  syncBuiltinESMExports();
}

function signalReady(extra = {}) {
  if (readySent) return;
  readySent = true;
  process.send?.({ type: 'ready', mode, ...extra });
}

/** 夹具自持清理：还原 spawn 垫片并 SIGKILL 探针，等待 close；不是产品停止证据。 */
async function cleanup() {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
  if (!direct) return { closed: false, alive: false, pid: null, wasAlive: false };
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

/** start 事件里一次性装好测试运行时：window flags + 包装 invoke（持久化 KV + 记录命令）。 */
function installTestRuntime() {
  if (runtimeConfigured) return;
  runtimeConfigured = true;
  const internals = globalThis.window.__TAURI_INTERNALS__;
  const core = globalThis.window.__TAURI__?.core;
  const runtimeInvoke = internals.invoke;
  const fallback = async (command, args) => {
    invokes.push(command);
    // normal 模式：git_status 用显式夹具成功返回，避免依赖真实仓库；failure 模式走真实命令桥。
    if (mode === 'normal' && command === 'git_status') {
      return { success: true, data: { branch: 'main', files: [], is_clean: true } };
    }
    return runtimeInvoke(command, args);
  };
  const wrapped = createPersistentKvFixture(fallback, new Map());
  internals.invoke = wrapped;
  if (core) core.invoke = wrapped;
  globalThis.window.__CODEGHOST_TEST__ = true;      // 跳过原生工作区锁（workspaceAdmission）
  globalThis.window.__CODEGHOST_HEADLESS__ = true;
  // qwen fixture provider / 固定 model route；failover 关闭，避免健康检查触发额外请求。
  saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
}

/** 标准 NDJSON 事件输出（写全量事件，供测试按行解析）。 */
function onEvent(event) {
  eventLog.push(compactEvent(event));
  process.stdout.write(`${JSON.stringify(event)}\n`);
  if (event.type === 'start') installTestRuntime();
}

function compactEvent(event) {
  const out = { type: event.type };
  if (event.type === 'start') { out.workspace = event.workspace; out.allowWrite = event.allowWrite; }
  else if (event.type === 'tool') { out.tool = event.tool; out.success = event.success; }
  else if (event.type === 'error') { out.message = event.message; out.exitCode = event.exitCode ?? null;
    out.stopFailure = event.stopFailure ?? null; out.stopContext = event.stopContext ?? null; }
  else if (event.type === 'result') { out.success = event.success; out.exitCode = event.exitCode ?? null;
    out.stopFailure = event.payload?.stopFailure ?? null; out.stopContext = event.payload?.stopContext ?? null; }
  else if (event.type === 'usage') { out.usage = event.usage; }
  return out;
}

/** 显式 SSE 夹具：父 1 次、子 1 次（failure）；normal 模式随后允许恢复轮。 */
function sse(content, calls = []) {
  const payload = {
    choices: [{ delta: {
      content,
      ...(calls.length ? { tool_calls: calls.map((call, index) => ({
        index, id: `call_${fetchCount}_${index}`, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })) } : {}),
    } }],
    usage: { prompt_tokens: 11, completion_tokens: 7 },
  };
  return new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
}

function installModelFixture() {
  globalThis.fetch = async (_url, init) => {
    fetchCount += 1;
    const body = JSON.parse(init.body);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const isChild = messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'));
    const hasToolResult = messages.some(message => message.role === 'tool');

    if (isChild) {
      // 子任务第 1 次请求：输出 git_status（failure 走真实桥被中断，normal 走夹具成功）。
      if (!hasToolResult) {
        return sse('', [{ name: 'git_status', arguments: { repo_path: '.' } }]);
      }
      // normal 模式的恢复轮：拿到 git_status 结果后给出成功 response。
      return sse('子任务已读取 Git 状态（离线夹具）');
    }

    // 父任务第 1 次请求：同时返回分发与同批后续 read_file（后者在停止后不得执行）。
    if (fetchCount === 1) {
      return sse('', [
        { name: 'dispatch_subagents', arguments: { tasks: [{ id: 'reader', title: '读取Git状态', instruction: '读取Git状态' }] } },
        { name: 'read_file', arguments: { path: 'source.txt' } },
      ]);
    }
    // failure 模式不应到达这里；normal 模式的父级总结轮。
    return sse('父任务完成（离线夹具）');
  };
}

function buildFailureObs() {
  const errorEvent = eventLog.find(event => event.type === 'error');
  const resultEvent = eventLog.find(event => event.type === 'result');
  const payload = runResult?.payload ?? null;
  const stopFailure = payload?.stopFailure ?? errorEvent?.stopFailure ?? resultEvent?.stopFailure ?? null;
  const stopContext = payload?.stopContext ?? errorEvent?.stopContext ?? resultEvent?.stopContext ?? null;
  return {
    fromErrorEvent: errorEvent ? { stopFailure: errorEvent.stopFailure ?? null, stopContext: errorEvent.stopContext ?? null, exitCode: errorEvent.exitCode ?? null } : null,
    fromPayload: payload ? { failureKind: payload.failureKind ?? null, stopFailure: payload.stopFailure ?? null, stopContext: payload.stopContext ?? null } : null,
    stopFailure,
    stopContext,
    sourceTaskId: stopContext?.sourceTaskId ?? null,
    taskStatuses: Array.isArray(stopContext?.tasks)
      ? stopContext.tasks.map(task => ({ id: task.id, title: task.title, status: task.status,
        stopFailure: task.stopFailure ?? null, sourceTaskId: task.stopFailureSourceTaskId ?? null,
        hasNested: Boolean(task.nested) }))
      : null,
    matched: Boolean(stopFailure && stopContext),
  };
}

async function sendDone(summary) {
  summary.type = 'done';
  summary.mode = mode;
  summary.fetchCount = fetchCount;
  summary.invokes = [...invokes];
  summary.gitSpawns = gitSpawns;
  summary.interrupted = interrupted;
  summary.interruptSignal = interruptSignal;
  summary.subTaskUpdates = [...subTaskUpdates];
  summary.result = runResult ? { success: runResult.success, text: runResult.text, exitCode: runResult.exitCode } : null;
  summary.payload = runResult?.payload ? { ...runResult.payload, session: undefined } : null;
  summary.status = runResult
    ? { success: runResult.success, exitCode: runResult.exitCode, failureKind: runResult.payload?.failureKind ?? null }
    : { success: null, exitCode: null, failureKind: null };
  summary.events = [...eventLog];
  summary.failureobs = buildFailureObs();
  summary.terminalSession = terminalSession;
  summary.error = thrown;
  summary.listeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
  summary.initialListeners = initialListeners;
  summary.signalListenersRestored = summary.listeners.SIGINT === initialListeners.SIGINT
    && summary.listeners.SIGTERM === initialListeners.SIGTERM;
  if (typeof process.send !== 'function') {
    process.stdout.write(`\n__SUMMARY__${JSON.stringify(summary)}\n`);
    return;
  }
  await new Promise(resolve => process.send(summary, resolve));
  if (process.connected) process.disconnect();
}

// ── 运行 ─────────────────────────────────────────────────────────────────────
// 先装探针（prewarm 真实子进程 ready），再注册中断通道，最后才驱动 runHeadlessRequest。
if (mode === 'failure') await installGitProbe();
installModelFixture();

const handleMessage = message => {
  if (message?.type !== 'interrupt') return;
  interrupted = true;
  // Windows 上由父进程显式注入 Node 信号事件，而不是 OS Ctrl+C；同一信号即宿主取消信号。
  process.emit(message.signal ?? interruptSignal);
};
process.on('message', handleMessage);

let cleanupInfo = { closed: false, alive: false, pid: null, wasAlive: false };
try {
  const { runHeadlessRequest } = await import('../headless-run.mjs');
  const request = { prompt: '读取Git状态', workspace, outputFormat: 'stream-json', allowWrite: true };
  runResult = await runHeadlessRequest(request, {
    resolveModel: () => ({ providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key' }),
    // 不建检查点：避免额外的 Git 查询抢占唯一的探针 spawn。
    checkpoint: false,
    onEvent,
    persistSession: session => {
      const continuation = session?.continuationState ?? null;
      terminalSession = { id: session?.id ?? null, turnCount: session?.turnCount ?? null,
        messageCount: Array.isArray(session?.messages) ? session.messages.length : null,
        lastMessage: Array.isArray(session?.messages) ? session.messages.at(-1) ?? null : null,
        subAgentDebt: Array.isArray(continuation?.subAgents) ? continuation.subAgents : null,
        dispatchFailures: Array.isArray(continuation?.dispatchFailures) ? continuation.dispatchFailures : null };
    },
    // 父级本地观测：onSubAgentUpdate 保留每个子任务的实时状态（含 stopFailure 事实）。
    onSubAgentUpdate: (batchId, task) => {
      subTaskUpdates.push({ batchId, id: task.id, status: task.status,
        stopFailure: task.stopFailure ?? null, sourceTaskId: task.stopFailureSourceTaskId ?? null,
        hasContext: Boolean(task.stopFailureContext), error: task.error ?? null });
    },
  });
} catch (error) {
  thrown = error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) };
}

process.removeListener('message', handleMessage);
if (runResult) process.exitCode = runResult.exitCode;
cleanupInfo = await cleanup();
await sendDone({ cleanup: cleanupInfo });

process.on('exit', () => {
  process.stdout.write(`\n__EVIDENCE__ workspace=${workspace} mode=${mode} probes=${gitSpawns} `
    + 'delays/kill=false/interrupt are explicit injections; cleanup SIGKILL is not product stop evidence; '
    + 'no stash/clean/reset\n');
});
