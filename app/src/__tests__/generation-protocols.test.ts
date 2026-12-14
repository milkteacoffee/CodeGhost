import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfigStore';
import { streamChatDetailed, streamUnsavedConfigurationProbe } from '../api/chat';
import { generationProtocolLabel, generationProtocols, generationRequestPreview, generationRoute,
  imageOnlyModelNotice, normalizeGenerationBaseUrl } from '../api/generation/protocols';
import { generationConnections, generationConnectionUrl, imageEndpointForTarget, providerImageDraft,
  providerImageTarget } from '../api/generation/connections';
import { GENERATION_PRESETS, getGenerationEndpoints, saveGenerationEndpoints, validateGenerationEndpoint } from '../api/generation/registry';
import { generateImageBytes } from '../api/generation/image';
import { prepareGenerationCall } from '../api/generation/pipeline';
import type { GenerationEndpoint, GenerationShape } from '../api/generation/types';
import type { ModelProtocol } from '../api/providerConfig';
import { saveModelRoutingConfig } from '../api/providerConfig';

const storage = new Map<string, string>();
const requests: Array<{ url: string; init?: RequestInit }> = [];
const nativeCalls: string[] = [];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true,
    __TAURI_INTERNALS__: { invoke: async (command: string) => {
      if (command === 'model_trace_policy') return { mode: 'off', retentionDays: 7 };
      nativeCalls.push(command); throw new Error('未授权测试 IPC');
    } } },
});
installPersistentKvFixture();
globalThis.fetch = async (input, init) => {
  const url = String(input); assert.equal(new URL(url).hostname, 'generation.example.test');
  requests.push({ url, init }); return Response.json({ data: [{ b64_json: png.toString('base64') }] });
};
const base = 'https://generation.example.test/proxy/v1';
const image: GenerationEndpoint = { id: 'image-fixture', label: '合成生图端点', kind: 'image', shape: 'openai-images',
  baseUrl: base, models: ['gpt-image-1'], enabled: true, verified: false };

await test('协议选项按用途约束，区分原生多模态与专用生成真实接口', () => {
  const images = generationProtocols('image');
  assert.deepEqual(images.map(entry => entry.shape), ['openai-chat-image', 'openai-responses-image', 'openai-images', 'gemini-image', 'gemini-content-image',
    'openrouter-image', 'qwen-wanx', 'volc-visual', 'custom']);
  assert.ok(images.every(entry => entry.label !== entry.shape));
  assert.ok(!generationProtocols('image-edit').some(entry => entry.shape === 'gemini-image'));
  for (const kind of ['audio-speech', 'audio-sfx', 'video', 'audio-transcription'] as const) {
    assert.ok(generationProtocols(kind).every(entry => entry.shape === 'custom' || !images.some(image => image.shape === entry.shape)));
  }
});

await test('所有内置协议预览使用各自路径，图像编辑单独使用 edits', () => {
  const routes: Partial<Record<GenerationShape, string>> = {
    'openai-chat-image': '/chat/completions', 'openai-responses-image': '/responses', 'openai-chat-audio': '/chat/completions',
    'openai-images': '/images/generations', 'gemini-image': '/models/gpt-image-1:predict',
    'gemini-content-image': '/models/gpt-image-1:generateContent', 'openrouter-image': '/images',
    'qwen-wanx': '/api/v1/services/aigc/multimodal-generation/generation', 'volc-visual': '/images/generations',
    'openai-speech': '/audio/speech', 'openai-transcription': '/audio/transcriptions',
    'qwen-speech': '/api/v1/services/aigc/multimodal-generation/generation',
    'qwen-video': '/api/v1/services/aigc/video-generation/video-synthesis',
  };
  for (const [shape, route] of Object.entries(routes)) {
    const endpoint = { ...image, shape: shape as GenerationShape };
    assert.equal(generationRequestPreview(endpoint), 'POST ' + base + route);
    assert.ok(generationProtocolLabel(endpoint.shape));
    assert.equal(normalizeGenerationBaseUrl(base + route, endpoint.shape), base);
  }
  assert.equal(generationRoute(image, true), '/images/edits');
  assert.equal(generationRequestPreview(image, true), 'POST ' + base + '/images/edits');
  assert.match(generationRoute({ ...image, shape: 'gemini-content-image', models: [] }), /%7Bmodel%7D/);
  assert.match(generationRoute({ ...image, shape: 'gemini-image', models: ['provider/model'] }), /provider%2Fmodel/);
});

await test('完整接口地址保存后只拼接一次，不损失版本和反向代理前缀', () => {
  for (const suffix of ['/images/generations', '/images/edits', '/images/generations/']) {
    const endpoint = validateGenerationEndpoint({ ...image, baseUrl: base + suffix });
    assert.equal(endpoint.baseUrl, base);
    assert.equal(generationRequestPreview(endpoint), 'POST ' + base + '/images/generations');
  }
  saveGenerationEndpoints([{ ...image, baseUrl: base + '/images/generations', providerId: 'oneapi-picture' }]);
  assert.equal(getGenerationEndpoints()[0].baseUrl, base);
  assert.equal(getGenerationEndpoints()[0].providerId, 'oneapi-picture');
  assert.deepEqual(getGenerationEndpoints()[0].models, ['gpt-image-1']);
  assert.deepEqual(GENERATION_PRESETS[0].models, ['gpt-image-1.5']);
});

await test('错误协议、地址和夹带凭据在本地拒绝，不尝试其它接口', () => {
  for (const suffix of ['/responses', '/messages', '/chat/completions', '/audio/speech', '/images']) {
    assert.throws(() => validateGenerationEndpoint({ ...image, baseUrl: base + suffix }), /协议不匹配/);
  }
  for (const url of ['http://generation.example.test/v1', base + '?key=synthetic', base + '#fragment',
    'https://user:synthetic@generation.example.test/v1']) {
    assert.throws(() => normalizeGenerationBaseUrl(url, image.shape), /HTTPS/);
  }
  assert.throws(() => validateGenerationEndpoint({ ...image, baseUrl: 'https://127.0.0.1/v1' }));
});

await test('旧配置中错误协议地址仍能编辑，不清空配置，生成前在本地拒绝', () => {
  const legacy = { ...image, baseUrl: base + '/responses' };
  persistentStorage.setItem('codeghost.generation-endpoints.v1', JSON.stringify([legacy]));
  assert.equal(getGenerationEndpoints()[0].baseUrl, legacy.baseUrl);
  assert.throws(() => prepareGenerationCall({ name: 'generate_image', arguments: {
    path: 'assets/fixture.png', prompt: 'synthetic', endpoint_id: legacy.id, model: 'gpt-image-1',
  } }), /协议不匹配/);
  assert.throws(() => saveGenerationEndpoints([legacy]), /协议不匹配/);
  assert.equal(getGenerationEndpoints()[0].baseUrl, legacy.baseUrl);
  saveGenerationEndpoints([image]);
  assert.equal(getGenerationEndpoints()[0].baseUrl, base);
});

await test('自定义协议保留显式映射，缺映射时预览提示而非猜路径', () => {
  const endpoint: GenerationEndpoint = { ...image, shape: 'custom', custom: { route: '/create', auth: 'bearer',
    body: { model: '$model', prompt: '$prompt' }, output: { encoding: 'base64', field: 'data.0.b64_json' } } };
  assert.equal(generationRequestPreview(endpoint), 'POST ' + base + '/create');
  assert.match(generationRequestPreview({ ...endpoint, custom: undefined }), /请填写/);
  assert.equal(normalizeGenerationBaseUrl(base + '/responses', 'custom'), base + '/responses');
});

await test('仅拦截明确的生图专用系列，不按任意 image 字样猜测供应商能力', () => {
  for (const model of ['gpt-image-1', 'gpt-image-1.5', 'openai/gpt-image-1', 'dall-e-2', 'dall-e-3', 'imagen-4.0-generate-001']) {
    assert.match(imageOnlyModelNotice(model)!, /生成协议/);
  }
  for (const model of ['', 'gpt-4.1', 'gemini-2.5-flash-image', 'custom-image-chat', 'gpt-image']) {
    assert.equal(imageOnlyModelNotice(model), undefined);
  }
});

await test('三种聊天协议与未保存配置探测均零请求拒绝生图专用模型', async () => {
  const before = requests.length;
  for (const protocol of ['openai', 'responses', 'anthropic'] as ModelProtocol[]) {
    saveProviderOverride('oneapi-protocol-fixture', { baseUrl: base, protocol, models: ['gpt-image-1'] });
    await assert.rejects(streamChatDetailed('oneapi-protocol-fixture', 'gpt-image-1', [], () => {}), /PROVIDER_CAPABILITY.*图片生成专用/);
    await assert.rejects(streamUnsavedConfigurationProbe({ providerId: 'oneapi-protocol-fixture', baseUrl: base,
      protocol, apiKey: 'synthetic' }, 'gpt-image-1', [], []), /PROVIDER_CAPABILITY/);
  }
  assert.equal(requests.length, before); assert.deepEqual(nativeCalls, []);
  const controller = new AbortController(); controller.abort(new Error('fixture cancellation'));
  await assert.rejects(streamChatDetailed('oneapi', 'gpt-image-1', [], () => {}, controller.signal), /fixture cancellation/);
});

await test('聊天自动候选中的生图专用模型也被跳过，不读取密钥或额外付费试探', async () => {
  saveProviderOverride('deepseek', { baseUrl: base, enabled: true, models: ['fixture-missing', 'gpt-image-1', 'fixture-chat'],
    flagshipModel: 'fixture-missing' });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'oneapi-protocol-fixture'],
    modelOrder: { deepseek: ['fixture-missing', 'gpt-image-1', 'fixture-chat'] } });
  const original = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const model = JSON.parse(String(init?.body)).model; requested.push(model);
    if (model === 'fixture-missing') {
      return new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404 });
    }
    return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  };
  try {
    const result = await streamChatDetailed('deepseek', 'fixture-missing', [{ role: 'user', content: 'synthetic' }],
      () => {}, undefined, [], 'synthetic');
    assert.equal(result.model, 'fixture-chat'); assert.deepEqual(requested, ['fixture-missing', 'fixture-chat']);
    assert.deepEqual(nativeCalls, []);
  } finally {
    globalThis.fetch = original;
    saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [], modelOrder: {} });
  }
});

await test('跨界面入口只接受明确的供应商标识、有限模型名和布尔配置标记', () => {
  for (const value of [undefined, null, false, [], '', {}, { providerId: 1 }, { providerId: '../secrets' }]) {
    assert.equal(providerImageTarget(value), undefined);
  }
  assert.deepEqual(providerImageTarget({ providerId: 'oneapi-picture', model: 'gpt-image-1', configure: true }),
    { providerId: 'oneapi-picture', model: 'gpt-image-1', configure: true });
  assert.deepEqual(providerImageTarget({ providerId: 'oneapi', model: 1, configure: 'true' }),
    { providerId: 'oneapi', model: undefined, configure: false });
  assert.equal(providerImageTarget({ providerId: 'oneapi', model: 'a'.repeat(170) })?.model?.length, 160);
});

await test('供应商生图配置严格绑定密钥子分组，不自动引用或启用，不覆盖已有端点', () => {
  saveProviderOverride('oneapi', { baseUrl: base, protocol: 'responses', displayName: '合成供应商' });
  saveProviderOverride('oneapi-picture', { parentProviderId: 'oneapi', groupName: '图片组' });
  const target = { providerId: 'oneapi-picture', model: 'gpt-image-1' };
  const draft = providerImageDraft(target, []);
  assert.equal(draft.providerId, undefined); assert.equal(draft.enabled, false);
  assert.equal(draft.baseUrl, base); assert.deepEqual(draft.models, ['gpt-image-1']);
  assert.ok(draft.label.includes('图片组')); assert.notEqual(providerImageDraft(target, []).id, draft.id);
  assert.deepEqual(providerImageDraft({ providerId: target.providerId, model: 'gpt-4.1' }, []).models, []);
  assert.deepEqual(providerImageDraft({ providerId: target.providerId }, []).models, []);
  const saved = { ...draft, providerId: target.providerId };
  assert.equal(imageEndpointForTarget([saved], target), saved);
  assert.equal(imageEndpointForTarget([saved], { providerId: 'oneapi' }), undefined);
  assert.equal(imageEndpointForTarget([saved], { ...target, model: 'other-model' }), undefined);
  assert.equal(imageEndpointForTarget([{ ...saved, kind: 'video' }], target), undefined);
  assert.equal(imageEndpointForTarget([saved], { providerId: target.providerId }), saved);
  const copied = providerImageDraft(target, [saved]); copied.models.push('another');
  assert.deepEqual(saved.models, ['gpt-image-1']);
  assert.equal(getProviderOverride(target.providerId).protocol, 'responses');
  assert.ok(generationConnections().some(connection => connection.providerId === target.providerId));
  assert.equal(generationConnectionUrl(base, 'openai-images'), base);
  assert.equal(generationConnectionUrl('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-image'),
    'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(generationConnectionUrl('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-wanx'),
    'https://dashscope.aliyuncs.com');
});

await test('OpenAI Images 文生图为 JSON，参考图为 multipart，预览与实际地址一致', async () => {
  const signal = new AbortController().signal;
  const item = { endpoint: image, request: { model: 'gpt-image-1', path: 'assets/fixture.png', prompt: '合成鹅骑车', size: '1024x1024' }, kind: 'image' as const };
  requests.length = 0;
  assert.deepEqual(await generateImageBytes(item, 'synthetic', signal), new Uint8Array(png));
  assert.equal('POST ' + requests[0].url, generationRequestPreview(image));
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), { model: 'gpt-image-1', prompt: '合成鹅骑车',
    n: 1, size: '1024x1024', output_format: 'png' });
  await generateImageBytes(item, 'synthetic', signal, { kind: 'image', path: 'assets/ref.png', name: 'ref.png',
    mime: 'image/png', content: png.toString('base64'), size: png.length });
  assert.equal('POST ' + requests[1].url, generationRequestPreview(image, true));
  const form = requests[1].init?.body as FormData;
  assert.ok(form instanceof FormData); assert.equal(form.get('model'), 'gpt-image-1'); assert.ok(form.get('image') instanceof Blob);
  assert.equal(new Headers(requests[1].init?.headers).get('Content-Type'), null);
  assert.equal(requests.length, 2);
});

await test('取消和错误响应不会自动切换协议或重发付费请求', async () => {
  const controller = new AbortController(); controller.abort();
  const item = { endpoint: image, request: { model: 'gpt-image-1', path: 'assets/fixture.png', prompt: '合成测试' }, kind: 'image' as const };
  const before = requests.length;
  await assert.rejects(generateImageBytes(item, 'synthetic', controller.signal));
  assert.equal(requests.length, before);
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return new Response('private upstream detail', { status: 400 }); };
  try {
    await assert.rejects(generateImageBytes(item, 'synthetic', new AbortController().signal), error => {
      assert.match(String(error), /API_400/); assert.ok(!String(error).includes('private upstream detail')); return true;
    });
    assert.equal(requests.length, before + 1);
  } finally { globalThis.fetch = original; }
});

await flushPersistentKv();
persistentStorage.removeItem('codeghost.generation-endpoints.v1');
console.log('generation protocol fixtures completed; real provider: not_run');
