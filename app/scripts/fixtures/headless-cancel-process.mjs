// Explicit injected Agent/Git delay in an isolated process. Exercises the
// production launcher helper, Node runtime, shared API and task cancellation.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { runHeadlessRequest } from '../headless-run.mjs';

const [workspace, mode] = process.argv.slice(2);
const originalSpawn = childProcess.spawn;
const initialListeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
let direct;
let directClose;
let runCalls = 0;
let checkpointCalls = 0;
let seenSignal;
let invokes = 0;
let signaled = false;
const handleMessage = message => {
  if (message?.type !== 'interrupt') return;
  signaled = true;
  // On Windows child.kill(SIGINT) forcibly terminates a process, so the parent
  // explicitly injects the Node signal event. Unix tests deliver OS SIGINT.
  process.emit(message.signal ?? 'SIGINT');
};
process.on('message', handleMessage);

if (mode === 'query' || mode === 'checkpoint') {
  childProcess.spawn = (program, args, options) => {
    if (program !== 'git') return originalSpawn(program, args, options);
    invokes += 1;
    direct = originalSpawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
    directClose = new Promise(resolve => direct.once('close', (code, signal) => resolve({ code, signal })));
    process.send?.({ type: 'ready', directPid: direct.pid, mode });
    return direct;
  };
  syncBuiltinESMExports();
}
try {
  const request = { prompt: '取消链路探针', workspace, outputFormat: 'stream-json', allowWrite: mode === 'checkpoint' };
  const result = await runHeadlessRequest(request, {
    resolveModel: () => ({ providerId: 'fixture', model: 'fixture-model', apiKey: 'fixture' }),
    ...(mode === 'checkpoint' ? { onEvent: event => {
      if (event.type === 'start') {
        const runtime = globalThis.window.__TAURI_INTERNALS__;
        const invoke = runtime.invoke;
        runtime.invoke = async (command, args) => {
          if (command === 'create_checkpoint') checkpointCalls += 1;
          return invoke(command, args);
        };
      }
      process.stdout.write(`${JSON.stringify(event)}\n`);
    } } : {}),
    run: async (_prompt, options) => {
      runCalls += 1;
      seenSignal = options.signal;
      if (mode === 'query') {
        const { gitStatus } = await import('../../src/api/git.ts');
        await gitStatus(workspace, workspace);
      } else if (mode === 'model') {
        process.send?.({ type: 'ready', mode });
        await new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
      } else if (mode === 'failure') throw new Error('显式模型失败夹具');
      return { text: '探针完成', thinking: '', providerId: 'fixture', model: 'fixture-model',
        usage: { inputTokens: 0, outputTokens: 0, estimated: false }, usageByRoute: [],
        contextTokens: 0, switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
    },
  });
  const stopped = directClose ? await directClose : null;
  const summary = { type: 'done', success: result.success, exitCode: result.exitCode,
    payload: result.payload, runCalls, checkpointCalls, invokes, directClose: stopped,
    agentSignalAborted: seenSignal?.aborted ?? null, signaled,
    listeners: { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') }, initialListeners };
  await new Promise(resolve => process.send(summary, resolve));
  process.removeListener('message', handleMessage);
  if (process.connected) process.disconnect();
  process.exitCode = result.exitCode;
} finally {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
  if (direct?.exitCode === null && direct?.signalCode === null) direct.kill('SIGKILL');
}
