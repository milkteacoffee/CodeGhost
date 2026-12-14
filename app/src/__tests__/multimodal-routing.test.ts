import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredModelOutputType, declaredModelOutputType, isModelOutputType, knownModelOutputType } from '../api/modelOutputTypes';
import { generationOnlyModelNotice, modelOutputProfile, readModelGenerationEndpoints } from '../api/modelOutput';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfigStore';
import { getFlagshipModel, saveModelRoutingConfig } from '../api/providerConfig';
import { providerById } from '../data/providers';
import { streamChatDetailed, streamUnsavedConfigurationProbe } from '../api/chat';
import { generationIntent, routeComposerGeneration } from '../api/generation/composerRouting';
import { generationEndpointsForTarget, providerGenerationDraft, providerGenerationTarget } from '../api/generation/connections';
import { getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { initialStudioDraft, readStudioCatalog } from '../api/generation/studioDefaults';
import { createGenerationStudio } from '../api/generation/studioController';
import type { GenerationEndpoint } from '../api/generation/types';
import { persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { installPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
const events: Event[] = [];
const calls: string[] = [];
let traceChecks = 0;
class FixtureCustomEvent extends Event { detail: unknown; constructor(name: string, options?: { detail?: unknown }) { super(name); this.detail = options?.detail; } }
Object.assign(globalThis, { CustomEvent: FixtureCustomEvent, localStorage: {
  getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: (event: Event) => { events.push(event); return true; },
  __TAURI_INTERNALS__: { invoke: async (command: string) => {
    if (command === 'model_trace_policy') { traceChecks++; return { mode: 'off', retentionDays: 30 }; }
    calls.push(command); throw new Error('禁止真实 IPC');
  } } } });
installPersistentKvFixture();
globalThis.fetch = async () => { calls.push('fetch'); throw new Error('禁止真实网络'); };
const providerId = 'oneapi-multimodal-test';
const origin = { workspacePath: 'D:/synthetic', sessionId: 'original', mode: 'work' as const };
const image: GenerationEndpoint = { id: 'routing-image', label: '图片合成组', kind: 'image', shape: 'openai-images',
  baseUrl: 'https://generation.example.test/v1', models: ['alias-image'], providerId, enabled: true, verified: false };
const speech: GenerationEndpoint = { ...image, id: 'routing-speech', label: '语音合成组', kind: 'audio-speech',
  shape: 'openai-speech', models: ['alias-speech'], limits: { voices: ['alloy'] } };
const video: GenerationEndpoint = { ...image, id: 'routing-video', label: '视频合成组', kind: 'video', shape: 'custom',
  models: ['alias-video'], custom: { route: '/make-video', auth: 'bearer', body: { model: '$model', prompt: '$prompt' },
    output: { encoding: 'base64', field: 'data.content' } } };
function reset(endpoints: GenerationEndpoint[] = [image, speech, video]) {
  saveGenerationEndpoints(endpoints);
  saveProviderOverride(providerId, { baseUrl: image.baseUrl, models: ['chat-model', 'alias-image', 'alias-video', 'alias-speech'],
    modelCapabilities: {}, catalogCapabilities: {}, enabled: true });
}
const selection = { providerId, model: 'chat-model' };

await test('模型输出类型与输入能力分离，专用名称、显式声明、无效数据与别名有界处理', () => {
  assert.equal(configuredModelOutputType('vision-chat', { vision: true, audioInput: true, tools: true }), 'text');
  assert.equal(configuredModelOutputType('alias', { outputType: 'video' }), 'video');
  assert.equal(declaredModelOutputType('alias', undefined, { outputType: 'audio-sfx' }), 'audio-sfx');
  assert.equal(configuredModelOutputType('alias', { outputType: 'invalid' as 'text' }), 'text');
  assert.equal(configuredModelOutputType('gpt-image-1', { outputType: 'text' }), 'image');
  assert.equal(knownModelOutputType('openai/gpt-4o-mini-tts'), 'audio-speech');
  assert.equal(knownModelOutputType('wan2.6-t2v'), 'video');
  assert.equal(knownModelOutputType('unverified-image-alias'), undefined);
  assert.equal(knownModelOutputType('constructor'), undefined); assert.equal(knownModelOutputType('__proto__'), undefined);
  assert.equal(isModelOutputType(undefined), false); assert.equal(isModelOutputType('audio-sfx'), true);
});
await test('生成配置识别严格按供应商与密钥分组，输入能力不推断输出，损坏生成配置不清空', () => {
  reset();
  assert.equal(modelOutputProfile(providerId, 'alias-video').type, 'video');
  assert.equal(modelOutputProfile(providerId + '-other-key', 'alias-video').type, 'text');
  assert.equal(modelOutputProfile(providerId, 'alias-image').source, 'endpoint');
  saveProviderOverride(providerId, { modelCapabilities: { 'alias-image': { outputType: 'text' }, 'chat-model': { vision: true } } });
  assert.equal(modelOutputProfile(providerId, 'alias-image').type, 'text');
  assert.equal(modelOutputProfile(providerId, 'chat-model').type, 'text');
  assert.equal(modelOutputProfile(providerId, 'gpt-image-1.5').source, 'declared');
  assert.equal(modelOutputProfile(providerId, 'tts-1').source, 'known');
  persistentStorage.setItem('codeghost.generation-endpoints.v1', '{');
  assert.deepEqual(readModelGenerationEndpoints(), []); assert.throws(getGenerationEndpoints, /损坏/);
  assert.equal(persistentStorage.getItem('codeghost.generation-endpoints.v1'), '{'); reset();
});
await test('所有模型类型持久化，默认聊天只选择文本；没有文本时返回空而非生成模型', async () => {
  reset([]);
  saveProviderOverride(providerId, { models: ['gpt-image-1', 'alias-video', 'chat-model'], flagshipModel: 'alias-video',
    modelCapabilities: { 'alias-video': { outputType: 'video' } } });
  await flushPersistentKv();
  assert.equal(getProviderOverride(providerId).modelCapabilities?.['alias-video'].outputType, 'video');
  assert.equal(getProviderOverride(providerId).flagshipModel, 'chat-model');
  assert.equal(getFlagshipModel(providerById(providerId)), 'chat-model');
  saveProviderOverride(providerId, { models: ['gpt-image-1', 'alias-video'] });
  assert.equal(getFlagshipModel(providerById(providerId)), '');
  reset([video]); saveProviderOverride(providerId, { models: ['alias-video'], flagshipModel: 'alias-video' });
  assert.equal(getFlagshipModel(providerById(providerId)), '');
  saveProviderOverride(providerId, { models: ['alias-video'], flagshipModel: '' });
  assert.equal(getProviderOverride(providerId).flagshipModel, '');
});
await test('直接的中英文图片、视频、语音、音效请求无需文本模型先调用工具', () => {
  reset();
  for (const [prompt, kind] of [['生成鹅骑自行车图片', 'image'], ['请帮我生成一张鹅骑自行车的图片', 'image'],
    ['帮我制作一段落日视频', 'video'], ['生成音频：你好世界', 'audio-speech'], ['朗读：欢迎使用', 'audio-speech'],
    ['生成一段雨声音效', 'audio-sfx'], ['帮我画一只骑自行车的鹅', 'image'], ['生成一张鹅的图片，不要文字', 'image'],
    ['Generate an image without text', 'image'], ['Create an image of a goose', 'image'], ['Generate a video of sunset', 'video'],
    ['Please synthesize speech: hello', 'audio-speech'], ['Generate background music', 'audio-sfx']]) {
    const route = routeComposerGeneration({ prompt, selection, origin });
    assert.equal(route.action, 'studio', prompt);
    if (route.action === 'studio') { assert.equal(route.launch.initialKind, kind); assert.equal(route.launch.initialTarget, undefined); }
  }
  const speechRoute = routeComposerGeneration({ prompt: '生成音频：你好世界', selection, origin });
  if (speechRoute.action === 'studio') { assert.equal(speechRoute.launch.prompt, '你好世界'); }
  const before = calls.length;
  const eventCount = events.length;
  const route = routeComposerGeneration({ prompt: '生成一段视频', selection, origin });
  assert.equal(route.action, 'studio'); assert.equal(calls.length, before);
  assert.equal(events.length, eventCount);
});
await test('否定、讨论、代码、问句、普通任务和仅含关键词不自动生成或收费', () => {
  reset();
  for (const prompt of ['', '修复生成图片功能', '如何生成图片', '请告诉我怎么生成视频', '不要生成图片',
    '生成图片的 API 如何配置', '生成一个图片上传组件的代码', '你支持生成音频吗？', '生成图片可以吗?',
    '```生成图片```', '引用：“生成视频”', 'Please do not generate an image', 'How to generate an image',
    '这张图片里有什么', '实现一个生成视频按钮', '列出生成图片的模型', '总结一下']) {
    assert.equal(generationIntent(prompt).direct, false, prompt);
    assert.equal(routeComposerGeneration({ prompt, selection, origin }).action, 'chat', prompt);
  }
});
await test('多个类型、附件、引用与超长输入停在发送前，不静默丢内容，不覆盖原文', () => {
  reset();
  for (const patch of [{ prompt: '生成图片和视频' }, { prompt: '生成图片和语音' }, { prompt: '生成图片', attachmentCount: 1 },
    { prompt: '生成视频', referenceCount: 1 }, { prompt: '生成图片' + '鹅'.repeat(4000) }]) {
    assert.equal(routeComposerGeneration({ selection, origin, ...patch }).action, 'hold');
  }
  assert.equal(routeComposerGeneration({ prompt: '生成图片' + '鹅'.repeat(3996), selection, origin }).action, 'studio');
  assert.equal(routeComposerGeneration({ prompt: '普通任务', selection, origin, attachmentCount: 1 }).action, 'chat');
});
await test('主动生成模型带入原始会话与精确分组，类型冲突不静默换模型', () => {
  reset();
  for (const endpoint of [image, speech, video]) {
    const route = routeComposerGeneration({ prompt: '骑自行车的鹅', selection: { providerId, model: endpoint.models[0] }, origin, explicit: true });
    assert.equal(route.action, 'studio');
    if (route.action === 'studio') {
      assert.equal(route.launch.sessionId, origin.sessionId); assert.equal(route.launch.mode, origin.mode);
      assert.deepEqual(route.launch.initialTarget, { providerId, model: endpoint.models[0], kind: endpoint.kind });
      const draft = initialStudioDraft(route.launch, readStudioCatalog());
      assert.equal(draft.input.endpointId, endpoint.id); assert.equal(draft.input.model, endpoint.models[0]);
    }
  }
  assert.equal(routeComposerGeneration({ prompt: '生成视频', selection: { providerId, model: 'alias-image' }, origin }).action, 'hold');
  assert.equal(routeComposerGeneration({ prompt: '普通任务', selection, origin, explicit: true }).action, 'chat');
  const auto = routeComposerGeneration({ prompt: '一只鹅', selection: { providerId, model: 'alias-image' }, origin });
  assert.equal(auto.action, 'studio');
});
await test('同模型多生成协议/密钥分组不选首项，未绑定服务只准备禁用且未授权的配置', () => {
  reset([image, { ...image, id: 'image-second-protocol' }]);
  const initialTarget = { providerId, model: 'alias-image', kind: 'image' as const };
  let draft = initialStudioDraft({ ...origin, initialTarget }, readStudioCatalog());
  assert.equal(draft.input.endpointId, ''); assert.equal(draft.configuring, false);
  assert.equal(generationEndpointsForTarget([image], { ...initialTarget, providerId: providerId + '-key2' }).length, 0);
  draft = initialStudioDraft({ ...origin, initialTarget: { providerId, model: 'missing-video', kind: 'video' } }, readStudioCatalog());
  assert.equal(draft.configuring, true); assert.equal(draft.kind, 'video'); assert.equal(draft.configuration?.shape, 'custom');
  assert.equal(draft.configuration?.providerId, undefined); assert.equal(draft.configuration?.enabled, false);
  assert.deepEqual(draft.configuration?.models, ['missing-video']);
  const copied = providerGenerationDraft(initialTarget, [image]); copied.models.push('mutation'); assert.equal(image.models.length, 1);
  assert.equal(providerGenerationDraft({ providerId, model: 'gpt-4o-mini-tts', kind: 'audio-speech' }, []).shape, 'openai-speech');
  assert.equal(providerGenerationDraft({ providerId }, []).shape, 'openai-images');
  assert.equal(providerGenerationDraft({ providerId: 'missing-provider', kind: 'video' }, []).enabled, false);
  const multiple = { ...image, models: ['first-model', 'alias-image'] };
  reset([multiple, { ...multiple, id: 'second-model-service' }]);
  const controller = createGenerationStudio({ ...origin, initialTarget });
  assert.equal(controller.getSnapshot().input.endpointId, ''); controller.selectEndpoint(multiple.id);
  assert.equal(controller.getSnapshot().input.model, 'alias-image'); controller.dispose();
});
await test('多类型绑定必须澄清，明确类型后才采用对应协议；转写端点不是素材输出', () => {
  reset([image, { ...video, models: image.models }]);
  const profile = modelOutputProfile(providerId, 'alias-image'); assert.equal(profile.ambiguous, true); assert.match(profile.label, /画图.*视频/);
  assert.equal(routeComposerGeneration({ prompt: '一只鹅', selection: { providerId, model: 'alias-image' }, origin, explicit: true }).action, 'hold');
  saveProviderOverride(providerId, { modelCapabilities: { 'alias-image': { outputType: 'video' } } });
  assert.equal(modelOutputProfile(providerId, 'alias-image').type, 'video');
  reset([{ ...speech, kind: 'audio-transcription', shape: 'openai-transcription', limits: { audioFormats: ['wav'] } }]);
  assert.equal(modelOutputProfile(providerId, 'alias-speech').type, 'text');
  assert.equal(providerGenerationTarget(null), undefined); assert.equal(providerGenerationTarget({ providerId, kind: 'text' }), undefined);
  assert.deepEqual(providerGenerationTarget({ providerId, model: 'alias-video', kind: 'video', configure: true }),
    { providerId, model: 'alias-video', kind: 'video', configure: true });
  assert.equal(providerGenerationTarget({ providerId })?.kind, undefined);
});
await test('图片/视频/音频生成模型在三种聊天协议与探测中零请求拒绝', async () => {
  reset(); const before = calls.length;
  for (const protocol of ['openai', 'responses', 'anthropic'] as const) {
    saveProviderOverride(providerId, { protocol });
    for (const model of ['alias-image', 'alias-video', 'alias-speech']) {
      assert.ok(generationOnlyModelNotice(providerId, model));
      await assert.rejects(streamChatDetailed(providerId, model, [], () => {}), /PROVIDER_CAPABILITY/);
      await assert.rejects(streamUnsavedConfigurationProbe({ providerId, baseUrl: image.baseUrl, protocol, apiKey: 'synthetic' }, model, [], []), /PROVIDER_CAPABILITY/);
    }
  }
  assert.equal(generationOnlyModelNotice(providerId, 'chat-model'), undefined);
  const cancel = new AbortController(); cancel.abort(new Error('fixture cancel'));
  await assert.rejects(streamChatDetailed(providerId, 'alias-video', [], () => {}, cancel.signal), /fixture cancel/);
  saveModelRoutingConfig({ failoverEnabled: true, providerOrder: [providerId], modelOrder: { [providerId]: ['alias-video'] }, strategy: 'standard' });
  assert.equal(calls.length, before);
});
await test('自动故障候选跳过自定义生成别名，继续原供应商文本候选，不试探其它密钥', async () => {
  reset();
  saveProviderOverride(providerId, { protocol: 'openai', models: ['missing-chat', 'alias-video', 'alias-speech', 'good-chat'] });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: [providerId, 'openai'],
    modelOrder: { [providerId]: ['missing-chat', 'alias-video', 'alias-speech', 'good-chat'] } });
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const model = JSON.parse(String(init?.body)).model; requested.push(model);
    return model === 'missing-chat' ? Response.json({ error: { message: 'model not found' } }, { status: 404 })
      : new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  };
  const before = calls.length;
  const beforeTrace = traceChecks;
  try {
    const result = await streamChatDetailed(providerId, 'missing-chat', [{ role: 'user', content: 'synthetic' }], () => {}, undefined, [], 'synthetic');
    assert.equal(result.model, 'good-chat'); assert.deepEqual(requested, ['missing-chat', 'good-chat']); assert.equal(calls.length, before);
    assert.equal(traceChecks - beforeTrace, requested.length);
  } finally {
    globalThis.fetch = originalFetch;
    saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [], modelOrder: {} });
  }
});
await test('对话识别只准备现有工作台，取消确认不执行，原会话与路径被冻结', async () => {
  reset([image]); let requests = 0;
  const route = routeComposerGeneration({ prompt: '生成鹅骑自行车图片', selection, origin });
  assert.equal(route.action, 'studio'); if (route.action !== 'studio') return;
  const controller = createGenerationStudio(route.launch, { execute: async () => { requests++; return { success: true }; } });
  await controller.generate(); assert.equal(requests, 0);
  controller.prepare(); assert.equal(requests, 0); assert.ok(controller.getSnapshot().review);
  controller.revise(); await controller.generate(); assert.equal(requests, 0);
  controller.prepare(); assert.equal(controller.getSnapshot().review?.workspacePath, origin.workspacePath);
  controller.dispose(); await controller.generate(); assert.equal(requests, 0);
});
await test('对话发送可直接准备费用确认，缺服务/目录不猜测；替换草稿后重新冻结确认', async () => {
  reset([image]); let executions = 0;
  const execute = async () => { executions++; return { success: true }; };
  const route = routeComposerGeneration({ prompt: '生成鹅骑自行车图片', selection, origin, requestReview: true });
  assert.equal(route.action, 'studio'); if (route.action !== 'studio') return;
  const controller = createGenerationStudio(route.launch, { execute });
  assert.ok(controller.getSnapshot().review); assert.equal(executions, 0);
  controller.revise(); await controller.generate(); assert.equal(executions, 0);
  controller.offerLaunch({ ...route.launch, prompt: '另一张图片' });
  assert.ok(controller.getSnapshot().pendingLaunch); controller.resolveLaunch(true);
  assert.equal(controller.getSnapshot().review?.plan.items[0].request.prompt, '另一张图片'); controller.dispose();
  for (const launch of [{ ...route.launch, workspacePath: '' }, { ...route.launch, prompt: '' }]) {
    const missing = createGenerationStudio(launch, { execute }); assert.equal(missing.getSnapshot().review, undefined); missing.dispose();
  }
  reset([]); const missing = createGenerationStudio(route.launch, { execute });
  assert.equal(missing.getSnapshot().review, undefined); assert.equal(executions, 0); missing.dispose();
});
await flushPersistentKv();
