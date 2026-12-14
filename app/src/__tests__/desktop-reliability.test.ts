import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionWriteQueue } from '../api/sessionWriteQueue';
import { createSessionSerializer, serializeSessionStorage } from '../api/sessionPersistence';
import { retryFileRead } from '../api/fileReadRetry';
import { readCommandTarget, successfulReadTargets } from '../api/readRecovery';
import { createCommandFailureGuard } from '../api/progressGuard';
import { projectTaskCompletion } from '../api/taskOutcome';
import { parsePricingDraft, priceTokenUsage, toPricingDraft } from '../api/modelPricing';
import { generationAccountedCost } from '../api/generation/usageAccounting';
import { captureGenerationUsage, observeGenerationUsage } from '../api/generation/usageCapture';
import { appendUsage, parseUsageLedger } from '../api/usageLedger';
import { filterUsageLedger, usageModelKey, usageModelType } from '../api/usageFilters';
import { summarizeUsage } from '../api/usageSummary';
import { exportUsage } from '../api/usageExport';
import { resolveGenerationPricing } from '../api/modelGenerationConfig';
import { saveProviderOverride } from '../api/providerConfigStore';
import type { Session } from '../data/types';
import type { ToolCall } from '../api/tools';
import type { GenerationEndpoint } from '../api/generation/types';
import { estimateUsageReservation } from '../api/usageReservationPolicy';
import { parseUsageReservations } from '../api/usageReservationState';

const storage = new Map<string, string>();
(globalThis as { window?: unknown }).window = globalThis;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

test('高频会话写入只保存最新快照，显式flush和立即保存不会丢数据', async () => {
  const writes: number[] = [];
  const queue = createSessionWriteQueue<number>(value => writes.push(value), () => assert.fail(), 10);
  for (let count = 0; count < 100; count++) queue.enqueue(count);
  assert.deepEqual(writes, []);
  await wait(30);
  assert.deepEqual(writes, [99]);
  queue.enqueue(100); queue.flush();
  queue.enqueue(101); queue.writeNow(102);
  await wait(30);
  assert.deepEqual(writes, [99, 100, 102]);
});

test('会话写入失败保留最新快照，用户重试可恢复而不返回假成功', () => {
  let fail = true; let persisted = 0; let failures = 0;
  const queue = createSessionWriteQueue<number>(value => { if (fail) throw new Error('disk'); persisted = value; }, () => failures++);
  queue.enqueue(3);
  assert.throws(queue.flush, /disk/);
  assert.equal(failures, 1); assert.equal(persisted, 0);
  fail = false; queue.flush();
  assert.equal(persisted, 3);
});

test('增量会话序列化与原脱敏合同一致，不修改内存、不重复处理未变化历史', () => {
  const history = { id: 'history', messages: [{ t: 'user', text: 'synthetic fixture' }], status: 'done' } as Session;
  const current = { id: 'current', messages: [{ t: 'text', text: 'Bearer sk-synthetic-credential-1234567890' }], status: 'run' } as Session;
  const input = { work: [history, current] };
  const encode = createSessionSerializer();
  assert.deepEqual(JSON.parse(encode(input)), JSON.parse(serializeSessionStorage(input)));
  const old = encode(input);
  const next = { work: [history, { ...current, status: 'done' as const }] };
  assert.notEqual(old, encode(next));
  assert.deepEqual(JSON.parse(encode(next)), JSON.parse(serializeSessionStorage(next)));
  assert.match(current.messages[0].text!, /sk-synthetic/);
});

test('只读文件瞬时故障重试一次，权限/缺失不重试，停止及时取消', async () => {
  let attempts = 0;
  assert.equal(await retryFileRead(async () => { if (++attempts === 1) throw new Error('EBUSY'); return 'ok'; }), 'ok');
  assert.equal(attempts, 2);
  for (const message of ['EACCES permission denied', 'not found', 'EINTR permission denied']) {
    attempts = 0;
    await assert.rejects(retryFileRead(async () => { attempts++; throw new Error(message); }));
    assert.equal(attempts, 1);
  }
  attempts = 0;
  await assert.rejects(retryFileRead(async () => { attempts++; throw new Error('EBUSY'); }));
  assert.equal(attempts, 2);
  const controller = new AbortController();
  attempts = 0;
  const pending = retryFileRead(async () => { attempts++; throw new Error('EBUSY'); }, controller.signal);
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending);
  assert.equal(attempts, 1);
});

test('同文件完整读取恢复失败查询；无关成功、片段和副作用命令不清除失败', () => {
  const root = 'D:/fixture/project';
  const command: ToolCall = { name: 'exec_command', arguments: { cmd: 'Get-Content', args: ['-Raw', 'src/main.ts'], cwd: root } };
  const failed = { success: false, error: 'synthetic command failure', result: { success: false, exit_code: 1 } };
  const guard = createCommandFailureGuard([], root);
  guard.observe(command, failed);
  guard.observe({ name: 'read_file', arguments: { path: 'src/other.ts' } }, { success: true, result: 'other' });
  guard.observe({ name: 'read_file', arguments: { path: 'src/main.ts' } }, { success: true, result: { next_read: { start_line: 20 } } });
  assert.equal(guard.incomplete(), true);
  guard.observe({ name: 'read_files', arguments: { files: [{ path: 'src/main.ts' }] } }, { success: true, result: { files: [{ path: 'src/main.ts', success: true, result: 'complete' }] } });
  assert.equal(guard.incomplete(), false);
  assert.equal(projectTaskCompletion({ commandIncomplete: guard.incomplete(), rejectedCalls: 0 }, 3).status, 'done');
  guard.observe({ name: 'exec_command', arguments: { cmd: 'npm', args: ['publish'], cwd: root } }, failed);
  guard.observe({ name: 'read_file', arguments: { path: 'src/main.ts' } }, { success: true, result: 'complete' });
  assert.equal(guard.incomplete(), true);
  // 完成投影现由独立的未知副作用标志阻断，普通已知失败仅保留指令警告。
  assert.equal(projectTaskCompletion({ commandIncomplete: true, operationOutcomeUnknown: true, rejectedCalls: 0 }, 4).status, 'pending');
  const restored = createCommandFailureGuard(guard.snapshot(), root);
  assert.equal(restored.incomplete(), true);
});

test('所有模型保留四种Token单价和倍率，按次和按量不重复收费', () => {
  const price = parsePricingDraft({ ...toPricingDraft(), billingMode: 'tokens', inputPerMillion: '2', outputPerMillion: '6', cacheReadPerMillion: '0.2', cacheWritePerMillion: '3', multiplier: '2', mediaAmount: '0.5', requestPrice: '0.1' })!;
  const usage = { inputTokens: 1000000, outputTokens: 100000, cacheReadTokens: 100000, cacheWriteTokens: 200000 };
  const expected = (0.7 * 2 + 0.1 * 6 + 0.1 * 0.2 + 0.2 * 3) * 2;
  assert.ok(Math.abs(generationAccountedCost(price, usage, 99, 'USD').estimate! - expected) < 1e-9);
  assert.equal(generationAccountedCost(price, undefined, 99, 'USD').estimate, undefined);
  assert.equal(priceTokenUsage(usage, { ...price, billingMode: 'request' }).cost, 0.2);
  assert.equal(generationAccountedCost({ ...price, billingMode: 'media' }, usage, 0.5, 'USD').estimate, 0.5);
  assert.equal(toPricingDraft(price).cacheWritePerMillion, '3');
  assert.throws(() => parsePricingDraft({ ...toPricingDraft(), requestPrice: '-1' }));
  const endpoint: GenerationEndpoint = { id: 'fixture', providerId: 'oneapi-reliability', kind: 'image', shape: 'openai-images', label: 'fixture', enabled: true, verified: false, baseUrl: 'https://example.test/v1', models: ['gpt-image-1'] };
  saveProviderOverride('oneapi-reliability', { pricing: { 'gpt-image-1': price } });
  const frozen = resolveGenerationPricing(endpoint, 'gpt-image-1');
  saveProviderOverride('oneapi-reliability', { pricing: { 'gpt-image-1': { currency: 'CNY', requestPrice: 90, billingMode: 'request' } } });
  assert.equal(frozen.modelPricing?.inputPerMillion, 2);
});

test('生成用量按请求隔离，解析OpenAI、兼容网关、Gemini的返回，缺失字段保持未知', () => {
  for (const payload of [
    { usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 10 } } },
    { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } } },
    { usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, cachedContentTokenCount: 10 } },
  ]) {
    const signal = new AbortController().signal;
    const usage = captureGenerationUsage(signal);
    observeGenerationUsage(signal, payload);
    assert.deepEqual(usage(), { inputTokens: 100, outputTokens: 20, cacheReadTokens: 10 });
  }
  const signal = new AbortController().signal;
  const usage = captureGenerationUsage(signal);
  for (const payload of [{}, { usage: { input_tokens: 100 } }, { usage: { input_tokens: -1, output_tokens: 2 } }, { usage: { input_tokens: 1, output_tokens: 2, input_tokens_details: { cached_tokens: 3 } } }]) observeGenerationUsage(signal, payload);
  assert.equal(usage(), undefined);
  observeGenerationUsage(new AbortController().signal, { usage: { input_tokens: 1, output_tokens: 2 } });
  assert.equal(usage(), undefined);
});

test('模型类型与供应商模型筛选在汇总和导出一致，旧媒体类型未知不猜成文本', () => {
  const now = Date.now();
  let ledger = parseUsageLedger(null);
  for (const [providerId, model, modelType] of [['relay-a', 'alias', 'image'], ['relay-b', 'alias', 'video'], ['relay-a', 'chat', 'text']] as const) {
    ledger = appendUsage(ledger, { providerId, model, modelType, probe: false, outcome: 'success', durationMs: 1, usage: { inputTokens: 100, outputTokens: 20 } }, modelType === 'text' ? 'chat' : 'generation', undefined, { billingMode: 'request', requestPrice: 0.1 }, now);
  }
  const filtered = filterUsageLedger(ledger, { modelType: 'image', modelKey: usageModelKey({ providerId: 'relay-a', model: 'alias' }) });
  assert.equal(summarizeUsage(filtered, 'model', 7, now).total.requests, 1);
  const report = JSON.parse(exportUsage(filtered, 'json', 7, now));
  assert.equal(report.rows.length, 1); assert.equal(report.rows[0].modelType, 'image');
  assert.equal(filterUsageLedger(ledger, { modelType: 'image', providerId: 'relay-b' }).entries.length, 0);
  assert.equal(usageModelType({ ...ledger.entries[0], model: 'historical-alias', purpose: 'generation', modelType: undefined }), 'unknown');
});


test('只读恢复严格检查操作类型、路径与工作区，不借成功结果抹除安全失败', () => {
  const root = 'D:/fixture/project';
  const call = (cmd: string, args: unknown, cwd?: string): ToolCall => ({ name: 'exec_command', arguments: { cmd, args, cwd } });
  const read = call('cat', ['./source.ts']);
  assert.equal(readCommandTarget(read, root), 'd:/fixture/project/source.ts');
  assert.equal(readCommandTarget(call('type', ['D:\\fixture\\project\\source.ts']), root), 'd:/fixture/project/source.ts');
  assert.equal(readCommandTarget(call('cat', ['source.ts'], root), root), 'd:/fixture/project/source.ts');
  assert.equal(readCommandTarget(call('cat', ['/fixture/project/source.ts']), '/fixture/project'), '/fixture/project/source.ts');
  for (const invalid of [
    { name: 'read_file', arguments: { path: 'source.ts' } } as ToolCall,
    { ...read, arguments: { ...read.arguments, verification: true } },
    call('rm', ['source.ts']), call('cat', null), call('cat', [3]),
    call('cat', ['first.ts', 'second.ts']), call('cat', ['-unsafe']),
    call('cat', ['source.ts'], 'D:/elsewhere'), call('cat', ['../source.ts']),
    call('cat', ['D:/elsewhere/source.ts']), call('cat', ['source.ts;echo x']), call('cat', [' ']),
  ]) assert.equal(readCommandTarget(invalid, root), undefined);
  assert.equal(readCommandTarget(read, ''), undefined);
  assert.deepEqual(successfulReadTargets({ name: 'read_file', arguments: { path: 4 } }, { success: true, result: 'body' }, root), []);
  assert.deepEqual(successfulReadTargets({ name: 'read_file', arguments: { path: 'source.ts' } }, { success: false, error: 'denied' }, root), []);
  assert.deepEqual(successfulReadTargets(read, { success: true, result: 'not a native read' }, root), []);
  const guard = createCommandFailureGuard([], root);
  guard.observe(read, { success: false, error: 'EACCES permission denied' });
  guard.observe({ name: 'read_file', arguments: { path: 'source.ts' } }, { success: true, result: 'body' });
  assert.equal(guard.incomplete(), true);
});

test('读取开始前的取消不触盘，错误对象代码可恢复，普通错误不重放', async () => {
  const controller = new AbortController();
  controller.abort();
  let attempts = 0;
  await assert.rejects(retryFileRead(async () => { attempts++; return 'body'; }, controller.signal));
  assert.equal(attempts, 0);
  assert.equal(await retryFileRead(async () => {
    if (++attempts === 1) throw { code: 'EINTR' };
    return 'body';
  }), 'body');
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(retryFileRead(async () => { attempts++; throw 'synthetic ordinary failure'; }));
  assert.equal(attempts, 1);
});

test('延时存储失败继续保留待写数据，下一次flush可恢复', async () => {
  let fail = true;
  let stored = 0;
  const queue = createSessionWriteQueue<number>(value => {
    if (fail) throw new Error('synthetic disk failure');
    stored = value;
  }, () => {}, 5);
  queue.flush();
  queue.enqueue(7);
  await wait(20);
  assert.equal(stored, 0);
  fail = false;
  queue.flush();
  assert.equal(stored, 7);
});

test('按次计费冻结请求价与倍率，预算快照重读不退回Token计价', () => {
  const reserved = estimateUsageReservation([], [], { currency: 'CNY', billingMode: 'request', requestPrice: 0.25, multiplier: 3 });
  assert.equal(reserved.amount, 0.75);
  const snapshot = parseUsageReservations(JSON.stringify({ version: 1, tasks: [], history: [], requests: [{
    id: 'fixture-request', day: '2026-11-05', providerId: 'fixture-provider', model: 'fixture-chat', createdAt: 1, updatedAt: 1, reserved: reserved.amount, cost: 0,
    status: 'reserved', pricing: reserved.pricing, maxOutputTokens: reserved.maxOutputTokens, audits: [],
  }] }));
  assert.equal(priceTokenUsage({ inputTokens: 99999, outputTokens: 99999 }, snapshot.requests[0].pricing).cost, 0.75);
  assert.throws(() => estimateUsageReservation([], [], { currency: 'CNY', billingMode: 'request' }));
  assert.throws(() => estimateUsageReservation([], [], { currency: 'CNY', billingMode: 'media', inputPerMillion: 1, outputPerMillion: 2 }));
});
