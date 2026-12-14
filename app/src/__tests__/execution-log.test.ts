import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { ExecutionLogStatus, LogEvent } from '../api/executionLog';

const log = await import('../api/executionLog');
log.initializeExecutionLogging()();
const entries: LogEvent[] = [];
const batches: number[] = [];
const storage = new Map<string, string>();
let failAppend = false;
let failConfigure = false;
let failExport = false;
let failStatus = false;
let hangStatus = false;
let gate: (() => void) | undefined;
let hold = false;
let inFlight = 0;
let maximumInFlight = 0;
let exported: Record<string, unknown> | undefined;
let statusCalls = 0;
let holdStatus = false;
let releaseStatus: (() => void) | undefined;
const status: ExecutionLogStatus = { directory: 'D:/synthetic/CodeGhost/log', defaultDirectory: 'D:/synthetic/CodeGhost/log',
  configured: false, active: true, lastError: null, fileCount: 1, totalBytes: 320, retentionDays: 14, maxTotalBytes: 40 * 1024 * 1024 };
const invoke = createPersistentKvFixture(async (command: string, args: Record<string, unknown> = {}) => {
  if (command === 'append_execution_logs') {
    inFlight += 1; maximumInFlight = Math.max(maximumInFlight, inFlight);
    try {
      if (hold) { hold = false; await new Promise<void>(resolve => { gate = resolve; }); }
      if (failAppend) throw new Error('synthetic secret must never be copied to logger failure');
      const values = args.events as LogEvent[]; batches.push(values.length); entries.push(...JSON.parse(JSON.stringify(values))); return null;
    } finally { inFlight -= 1; }
  }
  if (command === 'execution_log_status') {
    statusCalls += 1;
    if (failStatus) throw new Error('synthetic status failure');
    if (hangStatus) return new Promise(() => undefined);
    const snapshot = { ...status };
    if (holdStatus) { holdStatus = false; await new Promise<void>(resolve => { releaseStatus = resolve; }); }
    return snapshot;
  }
  if (command === 'configure_execution_log') {
    if (failConfigure) throw new Error('synthetic permission failure');
    status.directory = String(args.directory); status.configured = true; return { ...status };
  }
  if (command === 'export_execution_logs') {
    if (failExport) throw new Error('synthetic archive failure');
    exported = args; return { fileCount: 1, eventCount: entries.length, skippedRecords: 0, bytes: 1234 };
  }
  if (command === 'read_file') return { success: false, error: 'is a directory: D:/private-project/plan API_KEY=synthetic-credential' };
  if (command === 'get_cwd') return { success: true, data: 'D:/private-project' };
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'write_binary_file') return { success: true, data: { path: args.path,
    bytes: Buffer.from(String(args.contentBase64), 'base64').byteLength, sha256: 'a'.repeat(64) } };
  if (command === 'get_api_key') return 'synthetic-credential';
  if (command === 'list_configured_providers') return [];
  throw new Error('Unexpected synthetic command: ' + command);
});
const nativeWindow = Object.assign(new EventTarget(), { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke }, setTimeout, clearTimeout });
Object.assign(globalThis, { window: nativeWindow, localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
const checks: string[] = [];
const check = async (name: string, run: () => void | Promise<void>) => { await run(); checks.push(name); };
const dispose = log.initializeExecutionLogging();
log.initializeExecutionLogging()();
await check('启动与重复初始化只注册一次', async () => {
  await log.flushExecutionLogs(); assert.equal(entries.filter(entry => entry.operation === 'startup').length, 1);
});
await check('持久化诊断只保留固定数据类别，预算阻断不再是unknown', async () => {
  log.recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'storage_ledger', errorCode: 'storage' });
  log.recordExecutionLog({ category: 'model', phase: 'failure', operation: 'model_call', errorCode: 'budget' });
  log.recordExecutionLog({ category: 'tool', phase: 'success', operation: 'list_project_files', count: 4 });
  await log.flushExecutionLogs();
  assert.ok(entries.some(entry => entry.operation === 'storage_ledger' && entry.errorCode === 'storage'));
  assert.ok(entries.some(entry => entry.operation === 'model_call' && entry.errorCode === 'budget'));
  assert.ok(entries.some(entry => entry.operation === 'list_project_files' && entry.count === 4));
});
await check('错误分类覆盖鉴权、余额、限流、模型、网络和本地文件故障，不返回原文', () => {
  const cases: Array<[unknown, string, number?]> = [
    ['USAGE_BUDGET_UNAVAILABLE: private', 'budget'], ['PERSISTENT_KV_UNSAVED: private', 'storage'],
    ['API_401 secret', 'authentication', 401], ['API_402 secret', 'quota', 402], ['API_429 secret', 'rate_limit', 429],
    ['API_404 model not found: synthetic-credential', 'model_missing', 404], ['request timed out', 'timeout'],
    ['TLS certificate error', 'tls'], ['fetch failed https://private.example.test', 'network'], ['SSE stream failed', 'stream'],
    ['is a directory D:/private', 'not_file'], ['API_403 permission denied', 'permission', 403], ['ENOENT private', 'not_found'],
    ['already exists private', 'conflict'], ['ENDPOINT_NOT_FOUND', 'configuration'], ['API_500 upstream private', 'request', 500],
    [{ message: 'never stringify arbitrary objects' }, 'unknown'], [new DOMException('private', 'AbortError'), 'cancelled'],
  ];
  for (const [failure, code, httpStatus] of cases) {
    const result = log.executionErrorSummary(failure); assert.equal(result.errorCode, code); assert.equal(result.httpStatus, httpStatus);
    assert.ok(!JSON.stringify(result).includes('secret'));
  }
});
await check('操作关联与匿名编号稳定，成功终态只记录一次', async () => {
  const operation = log.beginExecutionLog('model', 'request', { providerId: 'private-provider', model: 'private-model', sessionId: 'private-session', protocol: 'responses', parentTraceId: 13 });
  operation.finish('success', { httpStatus: 200, cacheHit: false, count: 2 }); operation.finish('failure', { error: 'private' });
  const next = log.beginExecutionLog('tool', 'read_file', { providerId: 'private-provider', model: 'private-model', sessionId: 'private-session' });
  next.finish('failure', { error: new Error('API_403 password=synthetic-secret') });
  await log.flushExecutionLogs();
  const pair = entries.filter(entry => entry.traceId === operation.traceId); assert.equal(pair.length, 2);
  assert.equal(pair[0].phase, 'start'); assert.equal(pair[1].phase, 'success'); assert.equal(pair[0].parentTraceId, 13);
  const other = entries.find(entry => entry.traceId === next.traceId)!;
  assert.equal(other.providerRef, pair[0].providerRef); assert.equal(other.modelRef, pair[0].modelRef);
  assert.equal(other.sessionRef, pair[0].sessionRef);
  const raw = JSON.stringify(entries); for (const secret of ['private-provider', 'private-model', 'private-session', 'synthetic-secret']) assert.ok(!raw.includes(secret));
});
await check('取消与运行异常保持结构化且不保存任意字段', async () => {
  const controller = new AbortController(); const operation = log.beginExecutionLog('tool', 'read_file'); controller.abort();
  operation.finish('failure', { signal: controller.signal, error: new Error('secret cancelled') });
  log.recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'https://user:password@private', protocol: 'secret',
    traceId: Infinity, parentTraceId: -1, durationMs: Infinity, providerRef: -1, modelRef: 1000000, sessionRef: NaN,
    httpStatus: 999, count: -3, cacheHit: 'secret', errorCode: 'synthetic-secret', prompt: 'synthetic-secret' } as unknown as LogEvent);
  log.recordExecutionLog({ category: 'synthetic-secret', phase: 'synthetic-secret', operation: 'ready' } as unknown as LogEvent);
  nativeWindow.dispatchEvent(Object.assign(new Event('error'), { error: new Error('API_401 secret=synthetic-secret') }));
  nativeWindow.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'API_429 private message' }));
  nativeWindow.dispatchEvent(new Event('pagehide'));
  await log.flushExecutionLogs();
  assert.equal(entries.findLast(entry => entry.traceId === operation.traceId)?.phase, 'cancelled');
  assert.ok(entries.some(entry => entry.operation === 'uncaught' && entry.errorCode === 'authentication'));
  assert.ok(entries.some(entry => entry.operation === 'unhandled_rejection' && entry.errorCode === 'rate_limit'));
  const unknown = entries.find(entry => entry.operation === 'other')!; assert.equal(unknown.protocol, 'other'); assert.equal(unknown.errorCode, 'unknown');
  assert.ok(!JSON.stringify(entries).includes('synthetic-secret'));
});
await check('写入队列有上限、按批串行、导出等待排队写入', async () => {
  let notifications = 0; const unsubscribe = log.subscribeExecutionLog(() => { notifications += 1; });
  for (let index = 0; index < 520; index += 1) log.recordExecutionLog({ category: 'tool', phase: 'success', operation: 'git_diff' });
  hold = true; const pending = log.flushExecutionLogs(); assert.equal(log.flushExecutionLogs(), pending);
  log.recordExecutionLog({ category: 'app', phase: 'info', operation: 'ready' });
  gate!(); await pending;
  assert.equal(maximumInFlight, 1); assert.ok(batches.every(count => count <= 100)); assert.ok(notifications > 0);
  assert.ok((await log.getExecutionLogStatus()).droppedEvents! >= 20);
  await log.exportExecutionLogs('D:/synthetic/bundle.zip', 'v1.2.3');
  assert.equal(exported?.productVersion, 'v1.2.3'); assert.ok(Number(exported?.droppedEvents) >= 20); unsubscribe();
});
await check('日志写入失败不影响业务，并提供可恢复状态和丢失计数', async () => {
  const unsubscribe = log.subscribeExecutionLog(() => { throw new Error('synthetic view failure'); });
  failAppend = true; const operation = log.beginExecutionLog('model', 'request'); operation.finish('failure', { error: 'API_500 secret' });
  await assert.rejects(log.flushExecutionLogs(), /日志写入失败/);
  const failed = await log.getExecutionLogStatus(); assert.equal(failed.active, false); assert.ok(failed.droppedEvents! >= 22);
  assert.ok(!failed.lastError?.includes('synthetic secret')); unsubscribe();
  failAppend = false; log.recordExecutionLog({ category: 'app', phase: 'info', operation: 'ready' }); await log.flushExecutionLogs();
  assert.equal((await log.getExecutionLogStatus()).active, true);
});
await check('目录保存、导出失败如实传播；日志失败仍允许历史日志导出', async () => {
  failConfigure = true; await assert.rejects(log.configureExecutionLog('D:/synthetic/custom'), /permission/); failConfigure = false;
  assert.equal((await log.configureExecutionLog('D:/synthetic/custom')).directory, 'D:/synthetic/custom');
  failExport = true; await assert.rejects(log.exportExecutionLogs('D:/synthetic/no.zip', 'v1'), /archive/); failExport = false;
  failAppend = true; log.recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'uncaught' });
  assert.equal((await log.exportExecutionLogs('D:/synthetic/recovery.zip', 'v1')).fileCount, 1); failAppend = false;
  log.recordExecutionLog({ category: 'app', phase: 'info', operation: 'ready' }); await log.flushExecutionLogs();
  failStatus = true; await assert.rejects(log.getExecutionLogStatus(), /status/); failStatus = false;
});
await check('真实工具边界记录读取目录失败和成功，不把参数或结果写入日志', async () => {
  const { executeTool } = await import('../api/tools');
  const before = entries.length;
  const result = await executeTool({ name: 'read_file', arguments: { path: 'D:/private-project/plan' } }, { workspacePath: 'D:/private-project', sessionId: 'private-session' });
  assert.equal(result.success, false);
  assert.equal((await executeTool({ name: 'get_cwd', arguments: {} })).success, true);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executeTool({ name: 'read_file', arguments: {} }, { signal: controller.signal }));
  await log.flushExecutionLogs();
  const actual = entries.slice(before); assert.ok(actual.some(entry => entry.operation === 'read_file' && entry.errorCode === 'not_file'));
  assert.ok(actual.some(entry => entry.operation === 'get_cwd' && entry.phase === 'success'));
  assert.ok(actual.some(entry => entry.phase === 'cancelled'));
  assert.ok(!JSON.stringify(actual).includes('private-project')); assert.ok(!JSON.stringify(actual).includes('synthetic-credential'));
});
await check('真实模型与生图请求边界记录HTTP失败、成功和取消，无付费外联', async () => {
  const { streamChatDetailed, streamUnsavedConfigurationProbe } = await import('../api/chat');
  const { saveProviderOverride, saveModelRoutingConfig } = await import('../api/providerConfig');
  const { flushPersistentKv } = await import('../api/persistentKv');
  const { generationRequest } = await import('../api/generation/transport');
  saveModelRoutingConfig({ failoverEnabled: false, providerOrder: [], modelOrder: {}, strategy: 'standard' });
  saveProviderOverride('oneapi', { baseUrl: 'https://execution-log.example.test/v1', protocol: 'openai', enabled: true, models: ['fixture-chat'] });
  await flushPersistentKv();
  let responseStatus = 401; let requests = 0;
  globalThis.fetch = async input => {
    assert.equal(new URL(String(input)).hostname, 'execution-log.example.test'); requests += 1;
    if (responseStatus !== 200) return Response.json({ error: { message: 'private prompt synthetic-credential' } }, { status: responseStatus });
    return new Response('data: {"choices":[{"delta":{"content":"private generated text"}}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  };
  await assert.rejects(streamChatDetailed('oneapi', 'fixture-chat', [{ role: 'user', content: 'private prompt' }], () => undefined,
    undefined, [], 'synthetic-credential', undefined, undefined, { singleProvider: true, maxAttempts: 1, logSessionId: 'private-session' }));
  responseStatus = 200;
  const { clearEndpointHealth } = await import('../api/providerHealth');
  clearEndpointHealth('oneapi');
  assert.equal((await streamChatDetailed('oneapi', 'fixture-chat', [], () => undefined, undefined, [], 'synthetic-credential',
    undefined, undefined, { singleProvider: true, maxAttempts: 1 })).text, 'private generated text');
  const endpoint = { id: 'private-generation', kind: 'image' as const, shape: 'openai-images' as const, label: 'private', baseUrl: 'https://execution-log.example.test/v1', models: ['fixture'], enabled: true, verified: false as const };
  const generatedResponse = await generationRequest(endpoint, '/images/generations', {}, 'synthetic-credential', new AbortController().signal);
  assert.equal(generatedResponse.status, 200); await generatedResponse.body?.cancel();
  const probe = { providerId: 'oneapi', baseUrl: endpoint.baseUrl, protocol: 'openai' as const, apiKey: 'synthetic-credential' };
  assert.equal((await streamUnsavedConfigurationProbe(probe, 'fixture-chat', [], [])).text, 'private generated text');
  responseStatus = 401;
  await assert.rejects(streamUnsavedConfigurationProbe(probe, 'fixture-chat', [], []));
  responseStatus = 429;
  const rateLimitedResponse = await generationRequest(endpoint, '/images/generations', { prompt: 'private prompt' }, 'synthetic-credential', new AbortController().signal);
  assert.equal(rateLimitedResponse.status, 429); await rateLimitedResponse.body?.cancel();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(generationRequest(endpoint, '/images/generations', {}, 'synthetic-credential', controller.signal));
  await assert.rejects(streamUnsavedConfigurationProbe(probe, 'fixture-chat', [], [], controller.signal));
  await log.flushExecutionLogs(); assert.equal(requests, 6);
  assert.ok(entries.some(entry => entry.category === 'model' && entry.operation === 'request' && entry.httpStatus === 401));
  assert.ok(entries.some(entry => entry.category === 'model' && entry.operation === 'request' && entry.phase === 'success'));
  assert.ok(entries.some(entry => entry.category === 'generation' && entry.httpStatus === 429 && entry.errorCode === 'rate_limit'));
  const serialized = JSON.stringify(entries); for (const privateValue of ['synthetic-credential', 'private prompt', 'private generated text', 'execution-log.example.test']) assert.ok(!serialized.includes(privateValue));
});
await check('真实生成审批与结果边界记录整体成功和拒绝；产物与凭据仅在合成内存中', async () => {
  const { prepareGenerationCall, approveGenerationPlan, executeGenerationCall } = await import('../api/generation/pipeline');
  const { saveGenerationEndpoints } = await import('../api/generation/registry');
  const { flushPersistentKv } = await import('../api/persistentKv');
  const endpoint = { id: 'synthetic-logger-image', label: 'private endpoint label', kind: 'image' as const, shape: 'openai-images' as const,
    baseUrl: 'https://execution-log.example.test/v1', models: ['fixture-image'], enabled: true, verified: false as const };
  saveGenerationEndpoints([endpoint]); await flushPersistentKv();
  globalThis.fetch = async input => {
    assert.equal(new URL(String(input)).hostname, 'execution-log.example.test');
    return Response.json({ data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=' }] });
  };
  const call = { name: 'generate_image', arguments: { path: 'private/output.png', prompt: 'synthetic-private-prompt', endpoint_id: endpoint.id } };
  const denied = await executeGenerationCall(call, { workspacePath: 'D:/private-project' }); assert.equal(denied.success, false);
  const plan = approveGenerationPlan(prepareGenerationCall(call));
  const result = await executeGenerationCall(call, { workspacePath: 'D:/private-project', sessionId: 'private-session', approval: plan });
  assert.equal(result.success, true); assert.equal(result.result?.succeeded.length, 1);
  await log.flushExecutionLogs();
  assert.ok(entries.some(entry => entry.category === 'generation' && entry.operation === 'generate' && entry.phase === 'failure'));
  assert.ok(entries.some(entry => entry.category === 'generation' && entry.operation === 'generate' && entry.phase === 'success' && entry.count === 1));
  for (const privateValue of ['private/output.png', 'synthetic-private-prompt', 'synthetic-credential', 'private endpoint label']) assert.ok(!JSON.stringify(entries).includes(privateValue));
});
await check('并发状态读取合并，失败可以重试，修改目录丢弃迟到旧状态', async () => {
  holdStatus = true;
  const before = statusCalls;
  const pending = Array.from({ length: 20 }, () => log.getExecutionLogStatus());
  assert.equal(statusCalls - before, 1); releaseStatus!();
  assert.equal((await Promise.all(pending)).length, 20);
  holdStatus = true; const old = log.getExecutionLogStatus();
  await log.configureExecutionLog('D:/synthetic/new-directory'); releaseStatus!();
  assert.equal((await old).directory, 'D:/synthetic/new-directory');
  failStatus = true;
  const failures = await Promise.allSettled(Array.from({ length: 20 }, () => log.getExecutionLogStatus()));
  assert.ok(failures.every(result => result.status === 'rejected')); failStatus = false;
  assert.equal((await log.getExecutionLogStatus()).active, true);
});
await check('原生状态调用有超时，停止记录后不会继续捕获', async () => {
  hangStatus = true; await assert.rejects(log.getExecutionLogStatus(), /超时/); hangStatus = false;
  await new Promise(resolve => setTimeout(resolve, 300)); await log.flushExecutionLogs();
  dispose(); const before = entries.length;
  nativeWindow.dispatchEvent(Object.assign(new Event('error'), { message: 'should not be recorded' }));
  log.recordExecutionLog({ category: 'app', phase: 'info', operation: 'ready' }); await log.flushExecutionLogs();
  assert.equal(entries.length, before);
});
console.log(JSON.stringify({ status: 'passed', scope: '合成IPC/HTTP；无真实凭据、无付费外联', checks }, null, 2));
