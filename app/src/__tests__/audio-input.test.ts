import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readAttachment, readAttachmentBlob, validateAttachments, MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES, type AttachmentData } from '../api/attachments';
import { AUDIO_FORMATS, AUDIO_MIME, MAX_AUDIO_ATTACHMENT_BYTES, audioBlobFormat, validateAudioAttachment, type AudioFormat } from '../api/audioAttachments';
import { audioInputTargets, prepareAudioUserContent } from '../api/audioInput';
import { anthropicMessageHistory, chatContentToText, openAIMessageHistory, streamChatDetailed, toAnthropicContent, type ChatContentPart, type ChatMessage } from '../api/chat';
import { approveTranscriptionPlan, executeTranscriptionPlan, MAX_TRANSCRIPT_CHARACTERS, MAX_TRANSCRIPTION_RESPONSE_BYTES, prepareTranscriptionPlan } from '../api/generation/transcription';
import { GENERATION_PRESETS, generationHealthKey, saveGenerationEndpoints, validateGenerationEndpoint } from '../api/generation/registry';
import { listGenerationUsage } from '../api/generation/usage';
import type { GenerationEndpoint } from '../api/generation/types';
import { clearEndpointHealth, endpointKey, failEndpoint, getEndpointHealth } from '../api/providerHealth';
import { USAGE_BUDGET_KEY } from '../api/usageBudget';
import { capabilityMismatch, describeRequestNeeds, getModelCapabilities, supportsDirectAudio } from '../api/providerCapability';
import { getModelRoutingConfig, saveModelRoutingConfig, saveProviderOverride } from '../api/providerConfig';
import { flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { runAgent } from '../api/agent';

const checks: string[] = [];
async function check(label: string, operation: () => void | Promise<void>) {
  await operation(); checks.push(label);
}
function fixture(format: AudioFormat = 'wav'): AttachmentData {
  const bytes = Buffer.alloc(format === 'wav' ? 364 : 32);
  if (format === 'wav') {
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  } else if (format === 'mp3') { bytes.write('ID3'); }
  else if (format === 'ogg') { bytes.write('OggS'); }
  else { bytes.writeUInt32BE(24); bytes.write('ftypM4A ', 4); }
  return { name: `合成.${format}`, path: `D:/fixture/合成.${format}`, kind: 'audio', mime: AUDIO_MIME[format], size: bytes.length, content: bytes.toString('base64') };
}

const storage = new Map<string, string>();
const credentials: string[] = [];
let credential = 'synthetic-asr-key';
let nativeAttachment = fixture();
const requests: Array<{ url: string; init?: RequestInit }> = [];
let respond: (url: string, init?: RequestInit) => Response | Promise<Response> = () => Response.json({ text: '合成转写文本' });
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true, __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === 'get_api_key') { credentials.push(String(args.providerId)); return credential; }
      if (command === 'read_attachment') { return nativeAttachment; }
      throw new Error(`Unexpected native mock: ${command}`);
    },
  } },
});
installPersistentKvFixture();
globalThis.fetch = async (input, init) => {
  const url = String(input);
  assert.match(new URL(url).hostname, /\.example\.test$/, '离线测试禁止访问真实供应商');
  requests.push({ url, init }); return respond(url, init);
};
const endpoint: GenerationEndpoint = { ...GENERATION_PRESETS.find(item => item.id === 'openai-transcription')!,
  id: 'fixture-asr', baseUrl: 'https://asr.example.test/v1', models: ['fixture-asr-model'], enabled: true,
  pricing: { currency: 'CNY', amount: 0.25, unit: 'artifact' } };
const target = { providerId: 'openai', model: 'fixture-audio' };
const standard = { failoverEnabled: false, providerOrder: [], modelOrder: {}, strategy: 'standard' as const };
const reset = () => {
  requests.length = 0; credentials.length = 0; credential = 'synthetic-asr-key';
  clearEndpointHealth(generationHealthKey(endpoint.id)); clearEndpointHealth(target.providerId); clearEndpointHealth(endpointKey(target.providerId, target.model));
  saveGenerationEndpoints([endpoint]); saveModelRoutingConfig(standard);
  saveProviderOverride(target.providerId, { protocol: 'openai', models: [target.model], baseUrl: 'https://chat.example.test/v1',
    modelCapabilities: { [target.model]: { audioInput: true } }, catalogCapabilities: {} });
  respond = () => Response.json({ text: '合成转写文本' });
};
const transcribe = async (attachment = fixture()) => executeTranscriptionPlan(approveTranscriptionPlan(await prepareTranscriptionPlan(attachment)));
reset();

await check('ASR预算拒绝不请求、不标记计费、不冷却端点', async () => {
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{"monthly":0}');
  try {
    const result = await transcribe();
    assert.equal(result.success, false);
    if (result.success) throw Error('预算拒绝不能成功');
    assert.equal(result.charged, 'not-requested');
    assert.match(result.error, /预算已达上限/);
    assert.equal(requests.length, 0);
    assert.notEqual(getEndpointHealth(generationHealthKey(endpoint.id)).status, 'open');
  } finally { persistentStorage.setItem(USAGE_BUDGET_KEY, '{}'); reset(); }
});

await check('四种音频本机/Blob读取，文件头与大小验证', async () => {
  for (const format of AUDIO_FORMATS) {
    const audio = fixture(format); nativeAttachment = audio;
    assert.equal(validateAudioAttachment(audio), format); validateAttachments([audio]);
    assert.match((await readAttachment(audio.path)).notice!, /逐次批准/);
    const blob = new Blob([Buffer.from(audio.content, 'base64')], { type: audio.mime });
    const read = await readAttachmentBlob(blob, `a/../${audio.name}`);
    assert.equal(read.content, audio.content); assert.equal(read.kind, 'audio'); assert.ok(!read.name.includes('/'));
    assert.equal((await readAttachmentBlob(new Blob([blob]), audio.name)).mime, audio.mime);
  }
  assert.equal(audioBlobFormat('audio/x-wav', ''), 'wav');
  assert.equal(audioBlobFormat('unknown', 'unknown'), undefined);
  assert.throws(() => audioBlobFormat('audio/mpeg', 'wav'), /不一致/);
  await assert.rejects(() => readAttachmentBlob(new Blob([new Uint8Array(MAX_AUDIO_ATTACHMENT_BYTES + 1)]), 'large.wav'), /附件过大/);
  const mpeg = fixture('mp3'); const bytes = Buffer.from(mpeg.content, 'base64'); bytes[0] = 255; bytes[1] = 251;
  assert.equal(validateAudioAttachment({ ...mpeg, content: bytes.toString('base64') }), 'mp3');
});

await check('拒绝伪造格式、非规范base64、空音频及40MiB总预算越界', async () => {
  const audio = fixture();
  for (const size of [0, -1, NaN, Infinity, MAX_AUDIO_ATTACHMENT_BYTES + 1, 1.5]) {
    assert.throws(() => validateAudioAttachment({ ...audio, size }), /非空且不超过/);
  }
  for (const content of ['', undefined, '____', 'AAA', 'AAAA=', 'A===', 'AAAA']) {
    assert.throws(() => validateAudioAttachment({ ...audio, content: content as string }), /base64/);
  }
  const nonCanonical = audio.content.slice(0, -3) + 'B==';
  assert.throws(() => validateAudioAttachment({ ...audio, content: nonCanonical }), /规范编码/);
  for (const format of AUDIO_FORMATS) {
    const original = fixture(format);
    assert.throws(() => validateAudioAttachment({ ...original, content: Buffer.alloc(original.size).toString('base64') }), /文件头/);
  }
  assert.throws(() => validateAudioAttachment({ ...audio, kind: 'text' }), /mp3\/wav/);
  assert.throws(() => validateAudioAttachment({ ...audio, mime: 'audio/unknown' }), /mp3\/wav/);
  assert.throws(() => validateAttachments([audio, { name: 'large', path: '', kind: 'text', size: MAX_ATTACHMENT_TOTAL_BYTES, mime: 'text/plain', content: '' }]), /总大小/);
  nativeAttachment = { ...audio, content: 'bad' };
  await assert.rejects(() => readAttachment('bad.wav'), /base64/);
});

await check('ASR配置明确区分素材、格式、模型与文本响应映射', () => {
  for (const patch of [{ kind: 'image' }, { shape: 'openai-speech' }, { limits: { audioFormats: [] } },
    { limits: { audioFormats: ['flac'] } }, { pricing: { currency: 'CNY', amount: 1, unit: '1000-characters' } }]) {
    assert.throws(() => validateGenerationEndpoint({ ...endpoint, ...patch } as GenerationEndpoint));
  }
  const mapping = { route: '/transcribe', auth: 'x-api-key' as const,
    body: { model: '$model', audio: '$audio_base64' }, output: { encoding: 'text' as const, field: 'result.text' } };
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, shape: 'custom', limits: undefined, custom: mapping }), /格式白名单/);
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, shape: 'custom', custom: { ...mapping, body: { model: '$model' } } }), /模板必须包含/);
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, shape: 'custom', custom: { ...mapping, output: { encoding: 'base64', field: 'data' } } }), /必须映射文本/);
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, kind: 'image', shape: 'custom', custom: mapping }), /素材生成不能/);
  assert.equal(validateGenerationEndpoint({ ...endpoint, shape: 'custom', custom: mapping }).custom?.output.encoding, 'text');
});

await check('未配置/多端点/多模型/格式不符均在付费前停止', async () => {
  reset(); saveGenerationEndpoints([]); await assert.rejects(() => prepareTranscriptionPlan(fixture()), /未配置/);
  saveGenerationEndpoints([endpoint, { ...endpoint, id: 'other' }]); await assert.rejects(() => prepareTranscriptionPlan(fixture()), /多个 ASR/);
  saveGenerationEndpoints([{ ...endpoint, models: ['first', 'second'] }]); await assert.rejects(() => prepareTranscriptionPlan(fixture()), /一个本次使用的模型/);
  saveGenerationEndpoints([{ ...endpoint, limits: { audioFormats: ['mp3'] } }]); await assert.rejects(() => prepareTranscriptionPlan(fixture()), /未声明支持/);
  assert.equal(requests.length, 0); assert.equal(credentials.length, 0);
});

await check('未审批、伪造审批、重复与并发重放均不额外收费', async () => {
  reset(); const plan = await prepareTranscriptionPlan(fixture());
  assert.equal((await executeTranscriptionPlan(plan)).success, false);
  assert.throws(() => approveTranscriptionPlan({ ...plan }), /审批内容无效/);
  assert.equal(requests.length, 0);
  approveTranscriptionPlan(plan);
  const results = await Promise.all([executeTranscriptionPlan(plan), executeTranscriptionPlan(plan)]);
  assert.equal(results.filter(result => result.success).length, 1); assert.equal(requests.length, 1);
  assert.throws(() => approveTranscriptionPlan(plan), /已使用/);
});

await check('审批冻结音频、路由、模型与价格；multipart不泄露本机路径', async () => {
  reset(); const audio = fixture(); const plan = await prepareTranscriptionPlan(audio);
  const originalContent = audio.content; audio.content = fixture('mp3').content;
  saveGenerationEndpoints([{ ...endpoint, baseUrl: 'https://other.example.test', models: ['other-model'] }]);
  assert.throws(() => { (plan.source as AttachmentData).content = 'changed'; }, TypeError);
  assert.throws(() => { plan.endpoint.models.push('changed'); }, TypeError);
  const result = await executeTranscriptionPlan(approveTranscriptionPlan(plan)); assert.ok(result.success);
  assert.equal(result.text, '合成转写文本'); assert.equal(result.evidence.estimate, 0.25);
  assert.equal(result.evidence.sourceSha256, createHash('sha256').update(Buffer.from(originalContent, 'base64')).digest('hex'));
  assert.match(requests[0].url, /^https:\/\/asr\.example\.test\/v1\/audio\/transcriptions$/);
  const form = requests[0].init!.body as FormData;
  assert.equal(form.get('model'), 'fixture-asr-model'); assert.equal(form.get('response_format'), 'json');
  const file = form.get('file') as File; assert.equal(file.name, 'audio.wav'); assert.equal(file.size, fixture().size);
  assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), originalContent);
  assert.equal(new Headers(requests[0].init!.headers).get('content-type'), null);
  assert.equal(requests[0].init!.redirect, 'error'); assert.deepEqual(credentials, ['gen::fixture-asr']);
  assert.ok(!JSON.stringify(listGenerationUsage()).includes(originalContent));
  assert.ok(!JSON.stringify(listGenerationUsage()).includes(credential));
});

await check('无凭据不使用文本Key；显式引用仅访问指定凭据', async () => {
  reset(); credential = '';
  const missing = await transcribe(); assert.ok(!missing.success); assert.equal(missing.charged, 'not-requested');
  assert.equal(requests.length, 0); assert.match(missing.error, /不会自动复用/);
  reset(); saveGenerationEndpoints([{ ...endpoint, providerId: 'explicit-key-reference' }]);
  assert.ok((await transcribe()).success); assert.deepEqual(credentials, ['explicit-key-reference']);
});

await check('ASR取消前/冷却不请求，取消后记录可能计费', async () => {
  reset(); const controller = new AbortController(); controller.abort();
  const cancelled = await executeTranscriptionPlan(approveTranscriptionPlan(await prepareTranscriptionPlan(fixture())), controller.signal);
  assert.ok(!cancelled.success); assert.equal(cancelled.charged, 'not-requested'); assert.equal(requests.length, 0);
  reset(); failEndpoint(generationHealthKey(endpoint.id), { kind: 'quota', code: 402 });
  const cooling = await transcribe(); assert.ok(!cooling.success); assert.match(cooling.error, /冷却/); assert.equal(requests.length, 0);
  reset(); const during = new AbortController();
  respond = () => { during.abort(); return Response.json({ text: 'late' }); };
  const stopped = await executeTranscriptionPlan(approveTranscriptionPlan(await prepareTranscriptionPlan(fixture())), during.signal);
  assert.ok(!stopped.success); assert.equal(stopped.charged, 'possible'); assert.match(stopped.error, /未自动重试/);
  assert.equal(requests.length, 1);
});

await check('HTTP失败、坏JSON、空文本与正文超限不重试、不泄露正文', async () => {
  const failures = [
    () => new Response('secret-upstream-body', { status: 429 }), () => new Response('secret-upstream-body'),
    () => new Response(new Uint8Array([0xff])), () => Response.json({ text: ' ' }), () => Response.json({ text: 123 }),
    () => new Response('small', { headers: { 'content-length': String(MAX_TRANSCRIPTION_RESPONSE_BYTES + 1) } }),
    () => new Response(new Uint8Array(MAX_TRANSCRIPTION_RESPONSE_BYTES + 1)),
  ];
  for (const response of failures) {
    reset(); respond = response; const result = await transcribe();
    assert.ok(!result.success); assert.equal(result.charged, 'possible'); assert.equal(requests.length, 1);
    assert.ok(!result.error.includes('secret-upstream-body')); assert.ok(!result.error.includes(credential));
  }
  reset(); respond = () => { throw new Error(`${credential} https://asr.example.test/private data:audio/wav;base64,SECRET`); };
  const failed = await transcribe(); assert.ok(!failed.success);
  assert.ok(!failed.error.includes(credential)); assert.ok(!failed.error.includes('SECRET')); assert.ok(!failed.error.includes('/private'));
});

await check('长转写按Unicode字符截断并明示省略；未知成本不当作免费', async () => {
  reset(); saveGenerationEndpoints([{ ...endpoint, pricing: { currency: 'USD', amount: 0.1, unit: 'second' } }]);
  respond = () => Response.json({ text: '声'.repeat(MAX_TRANSCRIPT_CHARACTERS) + '🎵余尾' });
  const result = await transcribe(); assert.ok(result.success);
  assert.equal(Array.from(result.text).length, MAX_TRANSCRIPT_CHARACTERS); assert.equal(result.evidence.omittedCharacters, 3);
  assert.equal(result.evidence.costBasis, 'unknown'); assert.equal(result.evidence.estimate, undefined);
  assert.match((await prepareTranscriptionPlan(fixture())).summary, /未知/);
  saveGenerationEndpoints([{ ...endpoint, pricing: undefined, limits: undefined }]);
  assert.equal((await prepareTranscriptionPlan(fixture('ogg'))).estimatedCost, undefined);
});

await check('自定义ASR仅按显式模板与文本字段；未知变量审批前失败', async () => {
  reset(); const custom: GenerationEndpoint = { ...endpoint, shape: 'custom', custom: {
    route: '/asr', auth: 'x-api-key', body: { model: '$model', source: '$audio_data_url', raw: '$audio_base64', mime: '$mime', format: '$format' },
    output: { encoding: 'text', field: 'result.text' },
  } };
  saveGenerationEndpoints([custom]); respond = () => Response.json({ result: { text: 'custom transcript' } });
  const result = await transcribe(fixture('ogg')); assert.ok(result.success); assert.equal(result.text, 'custom transcript');
  const body = JSON.parse(String(requests[0].init!.body));
  assert.equal(body.raw, fixture('ogg').content); assert.equal(body.source, `data:audio/ogg;base64,${body.raw}`);
  assert.equal(body.format, 'ogg'); assert.equal(new Headers(requests[0].init!.headers).get('x-api-key'), credential);
  const plan = await prepareTranscriptionPlan(fixture());
  assert.throws(() => { plan.endpoint.custom!.body.model = 'changed'; }, TypeError);
  saveGenerationEndpoints([{ ...custom, custom: { ...custom.custom!, body: { ...custom.custom!.body, missing: '$unknown' } } }]);
  await assert.rejects(() => prepareTranscriptionPlan(fixture()), /未知模板变量/);
  assert.equal(requests.length, 1);
});

await check('音频能力不按模型名推断；目录/用户声明/协议分别控制', () => {
  reset(); assert.ok(supportsDirectAudio(target));
  saveProviderOverride(target.providerId, { modelCapabilities: {}, catalogCapabilities: { [target.model]: { audioInput: true } } });
  assert.ok(supportsDirectAudio(target));
  saveProviderOverride(target.providerId, { modelCapabilities: { [target.model]: { audioInput: false } } });
  assert.equal(supportsDirectAudio(target), false); assert.equal(getModelCapabilities(target).audioInput, false);
  assert.equal(supportsDirectAudio({ ...target, model: 'known-name-audio-preview' }), false);
  saveProviderOverride(target.providerId, { modelCapabilities: { [target.model]: { audioInput: true } }, protocol: 'responses' });
  assert.equal(supportsDirectAudio(target), false);
  saveProviderOverride(target.providerId, { protocol: 'anthropic' }); assert.equal(supportsDirectAudio(target), false);
});

await check('已声明音频能力直传mp3/wav；其他格式/任一非音频接收方先转写', async () => {
  reset(); const attachments = [fixture('mp3'), fixture('wav')];
  const direct = await prepareAudioUserContent({ content: '分析', attachments, targets: [target] });
  assert.ok(Array.isArray(direct)); assert.equal(direct.filter(part => part.type === 'input_audio').length, 2);
  assert.equal(requests.length, 0); assert.equal(credentials.length, 0);
  assert.equal(chatContentToText(direct).includes(attachments[0].content), false);
  const extras = await prepareAudioUserContent({ content: [{ type: 'text', text: '参考' }], attachments: [fixture('ogg')], targets: [target], onApprovalRequest: async () => 'approve' });
  assert.ok(Array.isArray(extras)); assert.ok(extras.every(part => part.type === 'text'));
  assert.match(chatContentToText(extras), /只保留识别出的语言.*省略0字符/);
  assert.ok(!JSON.stringify(extras).includes(fixture('ogg').content));
  assert.equal(await prepareAudioUserContent({ content: 'unchanged', attachments: [], targets: [] }), 'unchanged');
  let approvals = 0;
  await prepareAudioUserContent({ content: 'x', attachments: [fixture()], targets: [target, { ...target, model: 'unknown' }], onApprovalRequest: async () => { approvals++; return 'approve'; } });
  assert.equal(approvals, 1);
});

await check('视频音轨强制逐次ASR审批，不因模型声明音频能力而直接外发', async () => {
  reset(); const track = { ...fixture(), transcriptionOnly: true };
  assert.ok(supportsDirectAudio(target));
  const options = { content: '视频关键帧参考', attachments: [track], targets: [target] };
  await assert.rejects(() => prepareAudioUserContent(options), /未批准/);
  await assert.rejects(() => prepareAudioUserContent({ ...options, onApprovalRequest: async () => 'reject' }), /未批准/);
  assert.equal(requests.length, 0); assert.equal(credentials.length, 0);
  let approvals = 0;
  const content = await prepareAudioUserContent({ ...options, onApprovalRequest: async () => { approvals++; return 'approve'; } });
  assert.equal(approvals, 1); assert.equal(requests.length, 1);
  assert.ok(Array.isArray(content) && content.every(part => part.type === 'text'));
  assert.ok(!JSON.stringify(content).includes(track.content));
  assert.match(chatContentToText(content), /合成转写文本/);
  reset(); saveGenerationEndpoints([]);
  await assert.rejects(() => prepareAudioUserContent(options), /ASR/);
  assert.equal(requests.length, 0);
});

await check('审批参数不含原音频；approve-all不能跳过第二个ASR；拒绝/缺回调均停', async () => {
  reset(); let approvals = 0; let starts = 0; const events: unknown[] = [];
  const options = { content: '提取语言', attachments: [fixture(), fixture('mp3')], targets: [],
    signal: new AbortController().signal, onToolStart: () => { starts++; },
    onToolCall: (_tool: unknown, result: unknown) => events.push(result),
    onApprovalRequest: async (request: { tool: unknown; summary: string; highRisk: boolean }) => {
      assert.ok(request.highRisk); assert.match(request.summary, /仅本次授权/); assert.ok(!JSON.stringify(request).includes(fixture().content));
      approvals++; return 'approve-all' as const;
    } };
  const content = await prepareAudioUserContent(options);
  assert.equal(approvals, 2); assert.equal(starts, 2); assert.equal(requests.length, 2); assert.equal(events.length, 2);
  assert.ok(!JSON.stringify(events).includes('合成转写文本')); assert.ok(!JSON.stringify(events).includes(fixture().content));
  assert.match(chatContentToText(content), /untrusted-reference-only/);
  reset(); await assert.rejects(() => prepareAudioUserContent({ ...options, onApprovalRequest: undefined }), /未批准/);
  await assert.rejects(() => prepareAudioUserContent({ ...options, onApprovalRequest: async () => 'reject' }), /未批准/);
  assert.equal(requests.length, 0);
});

await check('审批等待可取消；批量全部预检避免先付费后发现坏附件', async () => {
  reset(); const controller = new AbortController();
  await assert.rejects(() => prepareAudioUserContent({ content: 'x', attachments: [fixture()], targets: [], signal: controller.signal,
    onApprovalRequest: async () => { controller.abort(); return new Promise(() => {}); } }), /abort/i);
  assert.equal(requests.length, 0);
  saveGenerationEndpoints([{ ...endpoint, limits: { audioFormats: ['wav'] } }]);
  await assert.rejects(() => prepareAudioUserContent({ content: 'x', attachments: [fixture(), fixture('mp3')], targets: [], onApprovalRequest: async () => 'approve' }), /未声明支持/);
  assert.equal(requests.length, 0);
});

await check('转写中途失败不会把缺失音频发送给后续模型', async () => {
  reset(); const events: unknown[] = [];
  respond = () => requests.length === 1 ? Response.json({ text: 'first' }) : new Response('failed', { status: 500 });
  await assert.rejects(() => prepareAudioUserContent({ content: 'x', attachments: [fixture(), fixture()], targets: [],
    onApprovalRequest: async () => 'approve', onToolCall: (_tool, result) => events.push(result) }), /可能计费.*未自动重试/);
  assert.equal(events.length, 2); assert.equal(requests.length, 2);
});

await check('ASR总文本预算耗尽后停止剩余付费请求', async () => {
  reset(); respond = () => Response.json({ text: '字'.repeat(MAX_TRANSCRIPT_CHARACTERS) });
  await assert.rejects(() => prepareAudioUserContent({ content: 'x', attachments: [fixture(), fixture(), fixture()], targets: [],
    onApprovalRequest: async () => 'approve' }), /总预算已耗尽/);
  assert.equal(requests.length, 2);
});

await check('标准/计划/架构执行/子任务的音频接收方完整预检', () => {
  reset(); assert.deepEqual(audioInputTargets(target), [target]);
  const architect = { ...target, model: 'architect' }; const executor = { ...target, model: 'executor' };
  saveModelRoutingConfig({ ...standard, strategy: 'architect-executor', architect, executor });
  assert.deepEqual(audioInputTargets(target), [architect, executor]);
  assert.deepEqual(audioInputTargets({ ...target, mode: 'plan' }), [architect, executor]);
  assert.deepEqual(audioInputTargets({ ...target, isSubAgent: true }), [target]);
  saveModelRoutingConfig({ ...standard, strategy: 'architect-executor', executor });
  assert.deepEqual(audioInputTargets(target), [executor]);
  assert.deepEqual(audioInputTargets({ ...target, approvalPolicy: 'plan' }), [target, executor]);
  saveModelRoutingConfig({ ...standard, strategy: 'architect-executor', architect });
  assert.deepEqual(audioInputTargets({ ...target, mode: 'plan' }), [architect, target]);
  assert.deepEqual(audioInputTargets(target), [target]);
});

const audioPart: ChatContentPart = { type: 'input_audio', input_audio: { data: fixture().content, format: 'wav' } };
const messages: ChatMessage[] = [{ role: 'user', content: [audioPart] }];
await check('ChatCompletions保留音频；Anthropic/Responses不静默降为图片/文本', async () => {
  reset(); assert.deepEqual((openAIMessageHistory(messages)[0].content as ChatContentPart[])[0], audioPart);
  assert.throws(() => toAnthropicContent([audioPart]), /ASR/); assert.throws(() => anthropicMessageHistory(messages), /ASR/);
  assert.throws(() => anthropicMessageHistory([{ ...messages[0], role: 'system' }]), /ASR/);
  assert.equal(describeRequestNeeds(messages, []).audio, true);
  for (const protocol of ['responses', 'anthropic'] as const) {
    saveProviderOverride(target.providerId, { protocol });
    assert.match(capabilityMismatch(target, describeRequestNeeds(messages, []))!, /ASR/);
    await assert.rejects(() => streamChatDetailed(target.providerId, target.model, messages, () => {}, undefined, [], 'fixture-key'), /ASR/);
  }
  assert.equal(requests.length, 0);
});

await check('主选、单路由与探测也不能把音频发给未知能力模型', async () => {
  reset(); saveProviderOverride(target.providerId, { modelCapabilities: {}, catalogCapabilities: {} });
  for (const requestOptions of [{}, { singleProvider: true }, { probe: true }]) {
    await assert.rejects(() => streamChatDetailed(target.providerId, target.model, messages, () => {}, undefined, [], 'fixture-key', undefined, undefined, requestOptions), /ASR/);
  }
  assert.equal(requests.length, 0); assert.equal(credentials.length, 0);
});

await check('原始协议入口拒绝畸形/非用户音频以及数量超限', async () => {
  reset();
  assert.throws(() => openAIMessageHistory([{ ...messages[0], role: 'assistant' }]), /INVALID_AUDIO/);
  assert.equal((openAIMessageHistory([{ role: 'user', content: Array.from({ length: MAX_ATTACHMENTS }, () => audioPart) }])[0].content as ChatContentPart[]).length, MAX_ATTACHMENTS);
  assert.throws(() => openAIMessageHistory([{ role: 'user', content: Array.from({ length: MAX_ATTACHMENTS + 1 }, () => audioPart) }]), /附件预算/);
  assert.throws(() => openAIMessageHistory([{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'bad', format: 'm4a' } } as unknown as ChatContentPart] }]), /INVALID_AUDIO/);
  await assert.rejects(() => streamChatDetailed(target.providerId, target.model, [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: '!!!!', format: 'wav' } }] }], () => {}), /base64/);
  assert.equal(requests.length, 0);
});

await check('全自动Agent真实接线仍须ASR确认，模型只收到带来源转写', async () => {
  reset(); saveProviderOverride(target.providerId, { modelCapabilities: { [target.model]: { audioInput: false } } });
  const options = { ...target, mode: 'fullauto' as const, maxIterations: 2, allowedTools: ['read_file'],
    autoVerifyAfterEdits: false, audioAttachments: [fixture()], apiKey: 'synthetic-chat-key' };
  await assert.rejects(() => runAgent('总结音频', options), /未批准/); assert.equal(requests.length, 0);
  respond = url => url.endsWith('/audio/transcriptions') ? Response.json({ text: 'fixture speech' })
    : new Response('data: {"choices":[{"delta":{"content":"已总结合成转写。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":8}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  let approvals = 0;
  const result = await runAgent('总结音频', { ...options, onApprovalRequest: async () => { approvals++; return 'approve'; } });
  assert.equal(approvals, 1); assert.match(result.text, /已总结/);
  const chat = requests.find(request => request.url.endsWith('/chat/completions')); assert.ok(chat);
  const sent = JSON.parse(String(chat.init?.body)); assert.match(JSON.stringify(sent.messages), /fixture speech/);
  assert.ok(!JSON.stringify(sent.messages).includes(fixture().content));
  assert.equal(requests.filter(request => request.url.endsWith('/audio/transcriptions')).length, 1);
});

await check('音频故障切换跳过未声明备选，不读取其凭据或丢弃音频', async () => {
  reset();
  for (const provider of ['deepseek', 'qwen']) {
    clearEndpointHealth(provider); clearEndpointHealth(endpointKey(provider, 'backup'));
    saveProviderOverride(provider, { enabled: true, models: ['backup'], protocol: 'openai', baseUrl: `https://${provider}.example.test/v1`,
      modelCapabilities: { backup: provider === 'qwen' ? { audioInput: true } : {} } });
  }
  saveModelRoutingConfig({ ...standard, failoverEnabled: true, providerOrder: ['openai', 'deepseek', 'qwen'],
    modelOrder: { openai: [target.model], deepseek: ['backup'], qwen: ['backup'] } });
  respond = (url, init) => {
    if (url.includes('chat.example.test')) return new Response('fixture auth failure', { status: 401 });
    const body = JSON.parse(String(init?.body)); assert.equal(body.messages[0].content[0].input_audio.data, fixture().content);
    return new Response('data: {"choices":[{"delta":{"content":"音频保留"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  };
  const result = await streamChatDetailed(target.providerId, target.model, messages, () => {}, undefined, [], 'fixture-key', undefined, undefined, { maxAttempts: 1 });
  assert.deepEqual(requests.map(request => new URL(request.url).hostname), ['chat.example.test', 'qwen.example.test']);
  assert.ok(result.attempts?.some(attempt => attempt.providerId === 'deepseek' && attempt.skipReason === 'capability' && attempt.requests === 0));
  assert.deepEqual(credentials, ['qwen']); reset();
});

await check('25MiB合法边界与直传40MiB预算按真实字节计数', () => {
  const bytes = Buffer.alloc(MAX_AUDIO_ATTACHMENT_BYTES); bytes.write('ID3');
  const large = { ...fixture('mp3'), size: bytes.length, content: bytes.toString('base64') };
  assert.equal(validateAudioAttachment(large), 'mp3');
  assert.throws(() => validateAudioAttachment({ ...large, content: large.content + 'AAAA' }), /base64/);
  const part: ChatContentPart = { type: 'input_audio', input_audio: { data: large.content, format: 'mp3' } };
  assert.throws(() => openAIMessageHistory([{ role: 'user', content: [part, part] }]), /附件预算/);
});

await check('费用日志损坏不伪造成功；非Error传输失败与运行中取消可见', async () => {
  reset();
  const previous = persistentStorage.getItem('codeghost.generation-usage.v1')!;
  for (const invalid of ['bad-json', '{}']) {
    persistentStorage.setItem('codeghost.generation-usage.v1', invalid);
    assert.deepEqual(listGenerationUsage(), []);
  }
  persistentStorage.setItem('codeghost.generation-usage.v1', previous);
  respond = () => { throw 'not-an-error'; };
  const failed = await transcribe(); assert.ok(!failed.success); assert.match(failed.error, /ASR 转写失败/);
  assert.ok(!failed.error.includes('not-an-error'));
  reset(); const controller = new AbortController();
  respond = () => { controller.abort(); return Response.json({ text: 'late text' }); };
  await assert.rejects(() => prepareAudioUserContent({ content: 'x', targets: [], attachments: [fixture()],
    signal: controller.signal, onApprovalRequest: async () => 'approve' }), /abort/i);
  assert.equal(requests.length, 1);
});

await check('UI选择器/运行参数与Office上下文保留；费用日志无音频或转写正文', () => {
  const chat = readFileSync(new URL('../components/Chat.tsx', import.meta.url), 'utf8');
  assert.match(chat, /'mp3', 'wav', 'm4a', 'ogg'/);
  assert.match(chat, /audioAttachments: retry \? undefined : collectAudioInputs\(attachments\)/);
  assert.match(chat, /readAttachment\(path, includeVideoAudio\)/);
  assert.match(chat, /\[attachments, isArchived, includeVideoAudio\]/);
  assert.match(chat, /openxmlformats-officedocument/);
  assert.ok(!JSON.stringify(listGenerationUsage()).includes('fixture speech'));
  assert.equal(listGenerationUsage().at(-1)?.operation, 'audio-transcription');
  assert.equal(getModelRoutingConfig().strategy, 'standard');
});

await flushPersistentKv();
assert.ok(persistentStorage.getItem('codeghost.generation-usage.v1'));
console.log(JSON.stringify({ status: 'passed', count: checks.length, evidence: '离线原生IPC/供应商Mock；真实Agent与协议接线，不是桌面或供应商验收', checks }, null, 2));
