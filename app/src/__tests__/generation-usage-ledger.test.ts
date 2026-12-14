import assert from 'node:assert/strict';
import { approveGenerationPlan, executeGenerationCall, prepareGenerationCall } from '../api/generation/pipeline';
import { approveTranscriptionPlan, executeTranscriptionPlan, prepareTranscriptionPlan } from '../api/generation/transcription';
import type { AttachmentData, AudioFormat } from '../api/audioAttachments';
import { AUDIO_MIME } from '../api/audioAttachments';
import { GENERATION_PRESETS, generationHealthKey, saveGenerationEndpoints } from '../api/generation/registry';
import type { GenerationEndpoint } from '../api/generation/types';
import { listGenerationUsage } from '../api/generation/usage';
import { accountGenerationLedger } from '../api/generation/usageAccounting';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfigStore';
import { clearEndpointHealth, getEndpointHealth } from '../api/providerHealth';
import { readUsageLedger, USAGE_LEDGER_KEY, type UsageEntry } from '../api/usageLedger';
import { USAGE_BUDGET_KEY } from '../api/usageBudget';
import { flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { installPersistentKvFixture } from './persistent-kv-fixture';

const checks: string[] = [];
const check = async (name: string, run: () => void | Promise<void>) => { await run(); checks.push(name); };

const preset = (id: string): GenerationEndpoint => ({ ...GENERATION_PRESETS.find(item => item.id === id)!,
  id: `fixture-${id}`, baseUrl: 'https://qwen.example.test', downloadHosts: ['cdn.example.test'], enabled: true });
const speech = preset('qwen-speech');
const speechCny = { ...speech, pricing: { currency: 'CNY' as const, amount: 0.2, unit: 'artifact' as const } };
const asr = { ...GENERATION_PRESETS.find(item => item.id === 'openai-transcription')!,
  id: 'fixture-asr', baseUrl: 'https://asr.example.test/v1', models: ['fixture-asr-model'], enabled: true,
  pricing: { currency: 'CNY' as const, amount: 0.25, unit: 'artifact' as const } };
const speechCall = { name: 'generate_audio', arguments: { mode: 'speech', path: 'assets/voice.wav', prompt: '你好，世界' } };
const wav = Buffer.alloc(46); wav.write('RIFF'); wav.writeUInt32LE(38, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2, 40);

function asrFixture(format: AudioFormat = 'wav'): AttachmentData {
  const bytes = Buffer.alloc(format === 'wav' ? 364 : 32);
  if (format === 'wav') {
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  } else { bytes.write('ID3'); }
  return { name: `合成.${format}`, path: `D:/fixture/合成.${format}`, kind: 'audio', mime: AUDIO_MIME[format], size: bytes.length, content: bytes.toString('base64') };
}

const requests: Array<{ url: string; init?: RequestInit }> = [];
const credentials: string[] = [];
let missingKey = false;
let respond: (url: string, init?: RequestInit) => Response | Promise<Response>;
const legacyStorage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => legacyStorage.get(key) ?? null, setItem: (key: string, value: string) => { legacyStorage.set(key, value); }, removeItem: (key: string) => { legacyStorage.delete(key); } },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true, __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === 'get_api_key') { const id = String(args.providerId); credentials.push(id); return missingKey ? '' : 'synthetic-generation-key'; }
      if (command === 'path_exists') return { success: true, data: false };
      if (command === 'write_binary_file') { assert.equal(args.workspacePath, 'D:/synthetic'); assert.equal(args.createOnly, true); return { success: true, data: { path: args.path, bytes: 0, sha256: 'sha256:synthetic' } }; }
      if (command === 'write_file') return { success: true };
      throw new Error(`Unexpected native mock ${command}`);
    },
  } },
});
installPersistentKvFixture();
const defaultRespond = (url: string): Response => {
  const host = new URL(url).hostname;
  if (host === 'asr.example.test') return Response.json({ text: '合成转写文本' });
  if (host === 'qwen.example.test') return Response.json({ output: { audio: { url: 'https://cdn.example.test/voice.wav' } } });
  if (host === 'cdn.example.test') return new Response(wav);
  throw new Error(`离线测试禁止访问真实供应商: ${host}`);
};
respond = defaultRespond;
globalThis.fetch = async (input, init) => { const url = String(input); assert.match(new URL(url).hostname, /\.example\.test$/); requests.push({ url, init }); return respond(url, init); };
const clearLedger = () => persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 }));
const generationEntries = (): UsageEntry[] => readUsageLedger().entries.filter(entry => entry.purpose === 'generation');
const resetAll = (endpoint: GenerationEndpoint) => {
  requests.length = 0; credentials.length = 0; missingKey = false; respond = defaultRespond;
  clearEndpointHealth(generationHealthKey(endpoint.id)); saveGenerationEndpoints([endpoint]);
};
const execute = (call = speechCall as { name: string; arguments: Record<string, unknown> }) =>
  executeGenerationCall(call, { workspacePath: 'D:/synthetic', approval: approveGenerationPlan(prepareGenerationCall(call)) });

await check('成功CNY媒体费用入总台账，不伪造输入输出Token', async () => {
  resetAll(speechCny); clearLedger();
  const result = await execute(speechCall);
  assert.equal(result.success, true);
  const entries = generationEntries();
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.equal(entry.requests, 1);
  assert.equal(entry.failures, 0);
  assert.equal(entry.cancelledRequests, 0);
  assert.equal(entry.cost, 0.2);
  assert.equal(entry.unpricedRequests, 0);
  assert.equal(entry.estimatedRequests, 1);
  assert.equal(entry.inputTokens, 0);
  assert.equal(entry.outputTokens, 0);
  assert.equal(entry.providerId, 'fixture-qwen-speech');
  assert.equal(entry.model, 'qwen3-tts-flash');
  assert.equal(entry.sessionIds.length, 0);
  assert.equal(listGenerationUsage().at(-1)?.currency, 'CNY');
});

await check('失败(已发送,可能计费)计入失败次数，不为其写入成本', async () => {
  resetAll(speech); clearLedger();
  respond = () => new Response('secret-upstream', { status: 429 });
  const result = await execute(speechCall);
  assert.equal(result.success, false);
  assert.equal(requests.length, 1);
  assert.equal(listGenerationUsage().at(-1)?.charged, 'possible');
  const entry = generationEntries()[0];
  assert.equal(entry.requests, 1);
  assert.equal(entry.failures, 1);
  assert.equal(entry.cost, 0);
  assert.equal(entry.unpricedRequests, 1);
  assert.equal(entry.estimatedRequests, 1);
});

await check('取消(已发送)计入取消次数而非失败', async () => {
  resetAll(speech); clearLedger();
  const controller = new AbortController();
  respond = (url, init) => { if (new URL(url).hostname === 'cdn.example.test') { controller.abort(); throw new DOMException('已取消', 'AbortError'); } return defaultRespond(url, init); };
  const result = await executeGenerationCall(speechCall, { workspacePath: 'D:/synthetic', approval: approveGenerationPlan(prepareGenerationCall(speechCall)), signal: controller.signal });
  assert.equal(result.success, false);
  const entry = generationEntries()[0];
  assert.equal(entry.requests, 1);
  assert.equal(entry.cancelledRequests, 1);
  assert.equal(entry.failures, 0);
});

await check('未发送(预算阻断)不记成本请求：台账无generation条目', async () => {
  resetAll(speech); clearLedger();
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
  try {
    const result = await execute(speechCall);
    assert.equal(result.success, false);
    assert.equal(requests.length, 0);
    assert.equal(generationEntries().length, 0);
    assert.equal(listGenerationUsage().at(-1)?.charged, 'not-requested');
  } finally { persistentStorage.setItem(USAGE_BUDGET_KEY, '{}'); }
});

await check('未发送(缺密钥)不记成本请求：台账无generation条目且未联网', async () => {
  resetAll(speech); clearLedger(); missingKey = true;
  try {
    const result = await execute(speechCall);
    assert.equal(result.success, false);
    assert.equal(requests.length, 0);
    assert.equal(generationEntries().length, 0);
  } finally { missingKey = false; }
});

await check('未知单价仍记次并标未定价/预估；GenerationUsage标记unknown', async () => {
  resetAll(speech); clearLedger();
  const result = await execute(speechCall);
  assert.equal(result.success, true);
  const entry = generationEntries()[0];
  assert.equal(entry.requests, 1);
  assert.equal(entry.unpricedRequests, 1);
  assert.equal(entry.estimatedRequests, 1);
  assert.equal(entry.cost, 0);
  assert.equal(result.result?.artifact?.costBasis, 'unknown');
});

await check('USD费用单独持久化，不混入人民币预算', async () => {
  resetAll({ ...speech, pricing: { currency: 'USD' as const, amount: 0.03, unit: 'artifact' as const } }); clearLedger();
  const result = await execute(speechCall);
  assert.equal(result.success, true);
  const entry = generationEntries()[0];
  assert.equal(entry.requests, 1);
  assert.equal(entry.cost, 0);
  assert.equal(entry.unpricedRequests, 1);
  assert.equal(result.result?.artifact?.currency, 'USD');
  assert.equal(entry.usdCost, 0.03);
  assert.notEqual(getEndpointHealth(generationHealthKey(speech.id)).status, 'open');
});

await check('会话归属：context.sessionId写入台账sessionIds', async () => {
  resetAll(speechCny); clearLedger();
  const result = await executeGenerationCall(speechCall, { workspacePath: 'D:/synthetic', approval: approveGenerationPlan(prepareGenerationCall(speechCall)), sessionId: 'gen-session-1' });
  assert.equal(result.success, true);
  const entry = generationEntries().find(item => item.sessionIds[0] === 'gen-session-1');
  assert.ok(entry, '应存在归属到 gen-session-1 的台账条目');
  assert.equal(entry!.sessionIds[0], 'gen-session-1');
  assert.equal(entry!.requests, 1);
});

await check('ASR成功入总台账：费用、预估与会话归属', async () => {
  resetAll(asr); clearLedger();
  const plan = await prepareTranscriptionPlan(asrFixture());
  const result = await executeTranscriptionPlan(approveTranscriptionPlan(plan), undefined, 'asr-session-1');
  assert.ok(result.success);
  const entry = generationEntries().find(item => item.sessionIds[0] === 'asr-session-1');
  assert.ok(entry, '应存在归属到 asr-session-1 的台账条目');
  assert.equal(entry!.requests, 1);
  assert.equal(entry!.cost, 0.25);
  assert.equal(entry!.unpricedRequests, 0);
  assert.equal(entry!.estimatedRequests, 1);
  assert.equal(entry!.providerId, 'fixture-asr');
  assert.equal(entry!.model, 'fixture-asr-model');
});

await check('ASR取消(已发送)计入取消次数，charged仍为possible', async () => {
  resetAll(asr); clearLedger();
  const controller = new AbortController();
  respond = () => { controller.abort(); return Response.json({ text: 'late' }); };
  const result = await executeTranscriptionPlan(approveTranscriptionPlan(await prepareTranscriptionPlan(asrFixture())), controller.signal);
  assert.ok(!result.success);
  assert.equal(result.charged, 'possible');
  assert.equal(requests.length, 1);
  const entry = generationEntries()[0];
  assert.equal(entry.requests, 1);
  assert.equal(entry.cancelledRequests, 1);
});

await check('ASR未发送(缺密钥)不记成本请求', async () => {
  resetAll(asr); clearLedger(); missingKey = true;
  try {
    const result = await executeTranscriptionPlan(approveTranscriptionPlan(await prepareTranscriptionPlan(asrFixture())));
    assert.ok(!result.success);
    assert.equal(result.charged, 'not-requested');
    assert.equal(requests.length, 0);
    assert.equal(generationEntries().length, 0);
  } finally { missingKey = false; }
});

await check('ASR未发送(预算阻断)不记成本请求', async () => {
  resetAll(asr); clearLedger();
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{"monthly":0}');
  try {
    const result = await executeTranscriptionPlan(approveTranscriptionPlan(await prepareTranscriptionPlan(asrFixture())));
    assert.ok(!result.success);
    assert.equal(result.charged, 'not-requested');
    assert.equal(requests.length, 0);
    assert.equal(generationEntries().length, 0);
  } finally { persistentStorage.setItem(USAGE_BUDGET_KEY, '{}'); }
});

await check('媒体明细写入失败仍记总费用且不重复请求', async () => {
  resetAll(speechCny); clearLedger();
  const originalSet = persistentStorage.setItem;
  persistentStorage.setItem = (key, value) => {
    if (key === 'codeghost.generation-usage.v1') throw new Error('synthetic-detail-write-failure');
    return originalSet.call(persistentStorage, key, value);
  };
  try {
    const result = await execute(speechCall);
    assert.equal(result.success, true);
    assert.equal(generationEntries()[0].cost, 0.2);
    assert.equal(requests.filter(request => new URL(request.url).hostname === 'qwen.example.test').length, 1);
  } finally { persistentStorage.setItem = originalSet; }
});

await check('CNY媒体扣本地估算余额，失败与USD不混扣', () => {
  clearLedger();
  saveProviderOverride('media-balance-fixture', { balance: 2, balanceCurrency: 'CNY' });
  const input = { providerId: 'media-balance-fixture', model: 'image', outcome: 'success' as const, estimate: 0.6, currency: 'CNY' };
  accountGenerationLedger(input);
  assert.equal(getProviderOverride(input.providerId).balance, 1.4);
  accountGenerationLedger({ ...input, outcome: 'failure' });
  accountGenerationLedger({ ...input, currency: 'USD', estimate: 0.2 });
  assert.equal(getProviderOverride(input.providerId).balance, 1.4);
  const entry = generationEntries()[0];
  assert.equal(entry.cost, 0.6); assert.equal(entry.usdCost, 0.2); assert.equal(entry.requests, 3);
});

await flushPersistentKv();
console.log(JSON.stringify({ status: 'passed', count: checks.length,
  boundary: 'HTTP与原生KV为显式Mock；仅验证生成/ASR已发送请求入统一成本台账(generation)的次数/状态/预估/未定价边界与未发送不记账，非付费供应商/桌面/正式包验收', checks }, null, 2));
