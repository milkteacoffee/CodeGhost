// 结构化「停止收尾失败」(StopFollowupFailure) 的隔离探针进程。
//
// 目标：证明收尾回调（onToolCall / onSubAgentUpdate / persistSession / onEvent）抛错时
// 只追加结构化收尾失败记录，绝不覆盖或改写权威的停止事实（stopFailure / stopContext /
// stopPrimaryError），终态仍是 exit 6，且不再启动第二次模型请求或执行同批后续工具。
//
// 三种模式：
//   injected  注入 run：直接抛出带 tool_observer 收尾失败的 markStopUnconfirmed 错误；
//             persistSession 在最后一条 text 落盘时抛错；onEvent 在 error / result 上抛错。
//             验证 runHeadlessRequest 唯一 result 尝试 → payload.stopResultEventDelivered=false
//             且追加 result_event，不重试、不冒充交付成功。不接触真实 provider。
//   single    真实 runHeadlessRequest + 默认 runAgent + 显式 SSE：父任务第 1 次 fetch 同时返回
//             git_status 与 read_file；Git 子进程被替换成真实但不退出的 Node 探针（kill=false），
//             探针 ready 后父进程经 IPC 注入 SIGINT，宿主信号贯穿到 Git runtime，2 秒后生成
//             结构化 stop_failure。onEvent 在 tool / error / result 上抛错，persistSession 收尾抛错。
//   dispatch  同 single，但停止发生在「父任务 → 子任务」分发链路里：父第 1 次 fetch 返回
//             dispatch_subagents(reader) + read_file；子任务 fetch 返回 git_status；
//             onSubAgentUpdate 在带 stopFailure 的任务上抛错（subtask_observer）。
//
// 约定：
//   - 所有延迟、kill=false、注入中断、observer 抛错、SSE 夹具都是显式故障注入，不代表真实
//     Git 行为、真实后代进程树或真实 provider；
//   - 夹具自身用 SIGKILL 清理探针，只证明无残留活进程，不是产品停止证据；
//   - 只读真实临时 Git 工作区，绝不 stash / clean / reset；
//   - 必须由父进程用 `node --import tsx` 拉起（夹具自身不调用 tsx.register()，也不预置
//     globalThis.document，避免重复 register() 在存在 document 时抛 Invalid URL）。
//
// IPC 协议：
//   子 → 父  { type: 'ready', mode, gitPid }   真实 Git 探针已就绪，父进程此刻注入中断
//   子 → 父  { type: 'done', ...summary }      运行结束，携带全部事实与清理结果
//   父 → 子  { type: 'interrupt', signal }     触发 process.emit(signal)，同一信号到底层 runtime
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHeadlessRequest } from '../headless-run.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const [workspace, mode = 'injected'] = process.argv.slice(2);
if (!workspace) {
  process.stderr.write('用法：node fixtures/stop-followup-process.mjs <workspace> [injected|single|dispatch]\n');
  process.exit(2);
}
if (!['injected', 'single', 'dispatch', 'mutate', 'plan'].includes(mode)) {
  process.stderr.write(`未知模式：${mode}\n`);
  process.exit(2);
}

const originalSpawn = childProcess.spawn;
const initialListeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };

let direct;
let directClose;
let gitSpawns = 0;
let readySent = false;
let interrupted = false;
let runtimeConfigured = false;
let runCalls = 0;
let fetchCount = 0;
let errorCallbacks = 0;
let resultCallbacks = 0;
let interruptedPlanCallbacks = 0;
let terminalSession = null;
let runResult = null;
let thrown = null;
let cleanupInfo = { closed: false, alive: false, pid: null, wasAlive: false };
const invokes = [];
const seen = [];
const subTaskUpdates = [];

// ── 预加载（fixture 由父进程用 `node --import tsx` 拉起，故 .ts 可直接动态 import）──
// 这里不预置 globalThis.window / document：runHeadlessRequest 的 installGlobals 会自行安装，
// 且 register() 必须在 document 出现之前完成（见文件头说明）。
const { createPersistentKvFixture } = await import('../../src/__tests__/persistent-kv-fixture.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');

function signalReady(extra = {}) {
  if (readySent) return;
  readySent = true;
  process.send?.({ type: 'ready', mode, ...extra });
}

/** 把 Git 子进程替换成真实但永不退出的 Node 探针，并注入 kill=false（停止必然未确认）。 */
async function installGitProbe() {
  direct = originalSpawn(process.execPath, ['-e', "setInterval(()=>{},1000);process.send('ready');"], {
    cwd: workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  directClose = new Promise(resolve => direct.once('close', (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('停止失败探针10秒内未就绪')), 10000);
    direct.once('message', () => { clearTimeout(timer); resolve(); });
    direct.once('error', error => { clearTimeout(timer); reject(error); });
  });
  // kill=false：宿主请求停止只会得到「返回false」，探针不退出，因此停止必然「未确认」。
  direct.kill = () => false;
  childProcess.spawn = (program, args, options) => {
    if (program !== 'git') return originalSpawn(program, args, options);
    gitSpawns += 1;
    if (gitSpawns !== 1) throw new Error('停止失败后不允许启动第二个 Git 探针');
    signalReady({ gitPid: direct.pid });
    return direct;
  };
  syncBuiltinESMExports();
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
  const fallback = async (command, args) => { invokes.push(command); return runtimeInvoke(command, args); };
  const wrapped = createPersistentKvFixture(fallback, new Map());
  internals.invoke = wrapped;
  if (core) core.invoke = wrapped;
  globalThis.window.__CODEGHOST_TEST__ = true;      // 跳过原生工作区锁（workspaceAdmission）
  globalThis.window.__CODEGHOST_HEADLESS__ = true;
  // qwen fixture provider / 固定 model route；failover 关闭，避免健康检查触发额外请求。
  saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
}

/** 显式 SSE 夹具：单条 delta + usage + [DONE]。 */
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

/** 显式模型夹具：single 父任务第 1 次 fetch 返回 git_status + read_file；dispatch 走父/子两跳。 */
function installModelFixture() {
  globalThis.fetch = async (_url, init) => {
    fetchCount += 1;
    const body = JSON.parse(init.body);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const isChild = messages.some(message => typeof message.content === 'string' && message.content.includes('你是受限子Agent'));
    if (isChild) {
      // 子任务：输出 git_status（真实桥被宿主信号中断）。
      return sse('', [{ name: 'git_status', arguments: { repo_path: '.' } }]);
    }
    if (mode === 'plan') {
      if (fetchCount === 1) return sse('```plan\n' + JSON.stringify({ summary: '读取状态', steps: ['检查 Git 状态'] }) + '\n```');
      return sse('', [{ name: 'git_status', arguments: { repo_path: '.' } }, { name: 'read_file', arguments: { path: 'source.txt' } }]);
    }
    if (mode === 'single') {
      // 父任务第 1 次请求：同批返回 git_status 与后续 read_file（后者在停止后不得执行）。
      return sse('', [
        { name: 'git_status', arguments: { repo_path: '.' } },
        { name: 'read_file', arguments: { path: 'source.txt' } },
      ]);
    }
    if (fetchCount === 1) {
      return sse('', [
        { name: 'dispatch_subagents', arguments: { tasks: [{ id: 'reader', title: '读取Git状态', instruction: '读取Git状态' }] } },
        { name: 'read_file', arguments: { path: 'source.txt' } },
      ]);
    }
    return sse('不应到达');
  };
}

/** 显式观察器故障注入：tool / error / result 事件回调抛错；onSubAgentUpdate 在停止任务上抛错。 */
const throwingEvents = new Set(['tool', 'error', 'result']);
function onEvent(event) {
  if (event.type === 'start') installTestRuntime();
  if (event.type === 'error') {
    errorCallbacks += 1;
    if (mode === 'mutate') { event.stopFailure.operation = 'tampered-error'; event.stopContext.tasks.length = 0; }
    throw new Error('注入错误事件回调失败');
  }
  if (event.type === 'result') {
    resultCallbacks += 1;
    if (mode === 'mutate') {
      event.payload.stopFailure.operation = 'tampered-result'; event.payload.stopContext.tasks.length = 0;
      event.payload.stopPrimaryError = 'tampered'; event.payload.exitCode = 0; event.payload.success = true;
      event.payload.stopFollowupFailures.length = 0;
    }
    throw new Error('注入结果事件回调失败');
  }
  if (throwingEvents.has(event.type)) throw new Error(`注入 ${event.type} 事件回调失败`);
  seen.push(event.type);
}

/** persistSession：正常流程放行，仅在收尾落盘（最后一条为 text）时抛错。 */
function persistSession(session) {
  const continuation = session?.continuationState ?? null;
  terminalSession = { id: session?.id ?? null, turnCount: session?.turnCount ?? null,
    messageCount: Array.isArray(session?.messages) ? session.messages.length : null,
    lastType: Array.isArray(session?.messages) ? session.messages.at(-1)?.t ?? null : null,
    subAgentDebt: Array.isArray(continuation?.subAgents) ? continuation.subAgents : null,
    dispatchFailures: Array.isArray(continuation?.dispatchFailures) ? continuation.dispatchFailures : null };
  if (Array.isArray(session?.messages) && session.messages.at(-1)?.t === 'text') {
    throw new Error('注入会话收尾落盘失败');
  }
}

async function sendDone(summary) {
  summary.type = 'done';
  summary.mode = mode;
  summary.runCalls = runCalls;
  summary.fetchCount = fetchCount;
  summary.gitSpawns = gitSpawns;
  summary.invokes = [...invokes];
  summary.interrupted = interrupted;
  summary.seen = [...seen];
  summary.errorCallbacks = errorCallbacks;
  summary.resultCallbacks = resultCallbacks;
  summary.interruptedPlanCallbacks = interruptedPlanCallbacks;
  summary.subTaskUpdates = [...subTaskUpdates];
  summary.exitCode = runResult?.exitCode ?? null;
  summary.success = runResult?.success ?? null;
  summary.failureKind = runResult?.payload?.failureKind ?? null;
  summary.payload = runResult?.payload ? { ...runResult.payload, session: undefined } : null;
  summary.stopFailure = runResult?.payload?.stopFailure ?? null;
  summary.stopContext = runResult?.payload?.stopContext ?? null;
  summary.stopPrimaryError = runResult?.payload?.stopPrimaryError ?? null;
  summary.stopResultEventDelivered = runResult?.payload?.stopResultEventDelivered ?? null;
  summary.stages = (runResult?.payload?.stopFollowupFailures ?? []).map(item => item.stage);
  summary.terminalSession = terminalSession;
  summary.error = thrown;
  summary.listeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
  summary.initialListeners = initialListeners;
  summary.signalListenersRestored = summary.listeners.SIGINT === initialListeners.SIGINT
    && summary.listeners.SIGTERM === initialListeners.SIGTERM;
  summary.cleanup = cleanupInfo;
  if (typeof process.send !== 'function') {
    process.stdout.write(`\n__SUMMARY__${JSON.stringify(summary)}\n`);
    return;
  }
  await new Promise(resolve => process.send(summary, resolve));
  if (process.connected) process.disconnect();
}

// ── 运行 ─────────────────────────────────────────────────────────────────────
const handleMessage = message => {
  if (message?.type !== 'interrupt') return;
  interrupted = true;
  // Windows 上由父进程显式注入 Node 信号事件，而不是 OS Ctrl+C；同一信号即宿主取消信号。
  process.emit(message.signal ?? 'SIGINT');
};
process.on('message', handleMessage);

try {
  const request = {
    prompt: mode === 'dispatch' ? '读取Git状态并分发' : '读取Git状态',
    workspace,
    outputFormat: 'stream-json',
    allowWrite: mode === 'dispatch',
  };
  const options = {
    resolveModel: () => ({ providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key' }),
    checkpoint: false,
    onEvent,
    persistSession,
    onSubAgentUpdate: (batchId, task) => {
      subTaskUpdates.push({ batchId, id: task.id, status: task.status,
        stopFailure: task.stopFailure ?? null, sourceTaskId: task.stopFailureSourceTaskId ?? null,
        hasContext: Boolean(task.stopFailureContext), followups: (task.stopFollowupFailures ?? []).map(item => item.stage) });
      if (task.stopFailure) throw new Error('注入子任务观察失败');
    },
  };
  if (mode === 'injected' || mode === 'mutate') {
    // 注入 run：不接触真实 provider / 工具链，只验证收尾回调异常不覆盖停止事实。
    options.run = async () => {
      runCalls += 1;
      const { markStopUnconfirmed, stopFollowupFailure } = await import('../../src/api/executionFailure.ts');
      const fact = { kind: 'git_stop_unconfirmed', operation: '注入', cleanup_timeout_ms: 2000,
        process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false,
        stream_error: false, kill_error: '注入' };
      const context = { sourceTaskId: 'injected-child', tasks: [{ id: 'injected-child', title: '注入子任务', status: 'failed', stopFailure: { ...fact } }] };
      throw markStopUnconfirmed(new Error('注入停止未确认'), fact, context,
        [stopFollowupFailure('tool_observer', new Error('注入工具观察失败'))]);
    };
  } else {
    if (mode === 'plan') {
      // 真实计划执行链：只在中断更新抛错，批准/执行更新正常通过。
      options.run = async (prompt, agentOptions) => {
        const { runAgent } = await import('../../src/api/agent.ts');
        return runAgent(prompt, { ...agentOptions, mode: 'plan', onPlanReady: async () => ({ kind: 'approve' }),
          onPlanUpdate: plan => {
            agentOptions.onPlanUpdate?.(plan);
            if (plan.status === 'interrupted') {
              interruptedPlanCallbacks += 1;
              throw new Error('注入计划中断观察失败');
            }
          } });
      };
    }
    // single / dispatch / plan：真实Agent + 显式 SSE + 真实直接进程探针。
    await installGitProbe();
    installModelFixture();
  }
  runResult = await runHeadlessRequest(request, options);
} catch (error) {
  thrown = error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) };
}

process.removeListener('message', handleMessage);
if (runResult) process.exitCode = runResult.exitCode;
cleanupInfo = await cleanup();
await sendDone({});

process.on('exit', () => {
  process.stdout.write(`\n__EVIDENCE__ workspace=${workspace} mode=${mode} probes=${gitSpawns} `
    + 'delays/kill=false/interrupt/observer-throw/SSE are explicit injections; cleanup SIGKILL is not product stop evidence; '
    + 'no stash/clean/reset\n');
});
