import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { saveProviderOverride, type ModelCapabilities } from '../api/providerConfigStore';
import { modelOutputProfile, generationOnlyModelNotice } from '../api/modelOutput';
import { routeComposerGeneration } from '../api/generation/composerRouting';
import { getGenerationEndpoints, saveGenerationEndpoints, generationCredentialId, supportsReference, validateGenerationEndpoint } from '../api/generation/registry';
import { generationRequestPreview } from '../api/generation/protocols';
import { generateImageBytes } from '../api/generation/image';
import { generateAudioBytes } from '../api/generation/audio';
import { mergeModelGenerationEndpoints } from '../api/modelGenerationConfig';
import { executeStudioGeneration, prepareStudioGeneration } from '../api/generation/studio';
import { nativeModelGenerationShape, withNativeModelEndpoints } from '../api/generation/nativeEndpoints';
import { generateNativeImage } from '../api/generation/nativeGeneration';
import { captureGenerationUsage } from '../api/generation/usageCapture';
import { captureGenerationHeaders, generationConnectionHeaders } from '../api/generation/connectionHeaders';
import type { GenerationEndpoint, GenerationShape, PreparedGenerationItem } from '../api/generation/types';

const storage = new Map<string, string>();
const requests: Array<{ url: string; init?: RequestInit }> = [];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
let respond = () => Response.json({ choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${png}` } }] } }] });
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true,
  __TAURI_INTERNALS__: { invoke: async () => { throw new Error('禁止真实IPC'); } } } });
installPersistentKvFixture();
globalThis.fetch = async (input, init) => {
  const url = String(input); assert.match(new URL(url).hostname, /\.example\.test$/);
  requests.push({ url, init }); return respond();
};
const providerId = 'oneapi-native-fixture';
const model = 'native-mixed-alias';
const capability = { outputTypes: ['text', 'image'], tools: true } as ModelCapabilities;
function reset(protocol: 'openai' | 'responses' | 'anthropic' = 'openai', capabilities = capability) {
  persistentStorage.removeItem('codeghost.provider-config.v1');
  saveGenerationEndpoints([]); requests.length = 0;
  saveProviderOverride(providerId, { protocol, baseUrl: 'https://native.example.test/v1', models: [model],
    catalogCapabilities: { [model]: capabilities }, enabled: true });
  respond = () => Response.json({ choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${png}` } }] } }] });
}
function item(shape: string, kind: 'image' | 'audio-speech' = 'image'): PreparedGenerationItem {
  const endpoint: GenerationEndpoint = { id: 'native-request', providerId, label: '原生模型夹具', kind,
    shape: shape as GenerationShape, baseUrl: 'https://native.example.test/v1', models: [model], enabled: true, verified: false };
  return { endpoint, kind, request: { model, prompt: '画一只鹅', path: kind === 'image' ? 'assets/goose.png' : 'assets/speech.wav' } };
}

await test('一个模型同时保留文本和图片能力，普通聊天不被当作纯生图模型拦截', () => {
  reset();
  const profile = modelOutputProfile(providerId, model);
  assert.deepEqual(profile.types, ['text', 'image']); assert.equal(profile.type, 'text');
  assert.equal(profile.ambiguous, false); assert.equal(generationOnlyModelNotice(providerId, model), undefined);
  const selection = { providerId, model }; const origin = { workspacePath: 'D:/synthetic', sessionId: 'native-session' };
  assert.equal(routeComposerGeneration({ prompt: '解释这段代码', selection, origin }).action, 'chat');
  const route = routeComposerGeneration({ prompt: '生成图片：一只鹅', selection, origin });
  assert.equal(route.action, 'studio');
  if (route.action === 'studio') assert.deepEqual(route.launch.initialTarget, { providerId, model, kind: 'image' });
  assert.equal(requests.length, 0);
});

await test('已知原生模型兼容旧目录单类型，不覆盖用户明确的能力修正', () => {
  reset();
  const legacyModel = 'gemini-2.5-flash-image';
  saveProviderOverride(providerId, { models: [legacyModel], catalogCapabilities: { [legacyModel]: { outputType: 'image' } } });
  assert.deepEqual(modelOutputProfile(providerId, legacyModel).types, ['text', 'image']);
  assert.equal(getGenerationEndpoints()[0].shape, 'openai-chat-image');
  saveProviderOverride(providerId, { modelCapabilities: { [legacyModel]: { outputType: 'image' } } });
  assert.deepEqual(modelOutputProfile(providerId, legacyModel).types, ['image']);
});

await test('只配置供应商和模型即可推导原生生成路由，不需要另存端点或密钥', () => {
  reset();
  const [endpoint] = getGenerationEndpoints(); assert.ok(endpoint);
  assert.equal(endpoint.providerId, providerId); assert.deepEqual(endpoint.models, [model]);
  assert.equal(endpoint.shape, 'openai-chat-image'); assert.equal(endpoint.enabled, true);
  assert.equal(generationCredentialId(endpoint), providerId);
  assert.equal(generationRequestPreview(endpoint), 'POST https://native.example.test/v1/chat/completions');
  assert.equal(supportsReference(endpoint), true);
  assert.equal(getGenerationEndpoints()[0].id, endpoint.id);
  assert.equal(persistentStorage.getItem('codeghost.generation-endpoints.v1'), '[]');
  assert.equal(requests.length, 0);
});

await test('主动生成使用唯一媒体能力，多类型需澄清，不支持的协议明确阻断', () => {
  reset();
  const input = { prompt: '一只鹅', selection: { providerId, model }, origin: { workspacePath: 'D:/synthetic' }, explicit: true };
  const route = routeComposerGeneration(input); assert.equal(route.action, 'studio');
  if (route.action === 'studio') assert.equal(route.launch.initialKind, 'image');
  assert.equal(routeComposerGeneration({ ...input, prompt: '生成视频：一只鹅' }).action, 'hold');
  reset('openai', { outputTypes: ['text', 'image', 'audio-speech'] });
  assert.equal(routeComposerGeneration(input).action, 'hold');
  assert.equal(routeComposerGeneration({ ...input, prompt: '生成图片：一只鹅' }).action, 'studio');
  reset('anthropic'); assert.equal(routeComposerGeneration({ ...input, prompt: '生成图片：一只鹅' }).action, 'hold');
  assert.equal(requests.length, 0);
});

await test('保存原生模型不落盘派生端点，也不删除用户显式旧配置', () => {
  reset();
  const legacy = { ...item('openai-images').endpoint, id: 'saved-old', enabled: false };
  const merged = mergeModelGenerationEndpoints({ providerId, models: [model], nativeModels: [model], outputType: () => 'text',
    baseUrl: legacy.baseUrl, drafts: {}, endpoints: [...getGenerationEndpoints(), legacy] });
  assert.deepEqual(merged, [legacy]);
  saveGenerationEndpoints(merged);
  assert.equal(getGenerationEndpoints().find(endpoint => endpoint.providerId === providerId)?.id, legacy.id);
  assert.equal(requests.length, 0);
});

await test('原生Responses沿用同一模型协议，看图输入不推断生图输出', () => {
  reset('responses'); assert.equal(getGenerationEndpoints()[0]?.shape, 'openai-responses-image');
  reset('openai', { vision: true, tools: true }); assert.deepEqual(getGenerationEndpoints(), []);
  reset('anthropic'); assert.deepEqual(getGenerationEndpoints(), []);
});

await test('原生路由保留协议地址和Google原生路径，非法地址与禁用模型不猜测', () => {
  reset('responses'); saveProviderOverride(providerId, { protocolBaseUrls: { responses: 'https://responses.example.test/proxy/v1/responses' } });
  assert.equal(getGenerationEndpoints()[0].baseUrl, 'https://responses.example.test/proxy/v1');
  reset(); saveProviderOverride(providerId, { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' });
  assert.equal(getGenerationEndpoints()[0].shape, 'gemini-content-image');
  assert.equal(getGenerationEndpoints()[0].baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
  reset(); saveProviderOverride(providerId, { enabled: false }); assert.deepEqual(getGenerationEndpoints(), []);
  reset(); saveProviderOverride(providerId, { baseUrl: 'invalid-url' }); assert.deepEqual(getGenerationEndpoints(), []);
  reset(); saveProviderOverride(providerId, { baseUrl: 'https://native.example.test/v1/messages' }); assert.deepEqual(getGenerationEndpoints(), []);
  reset(); saveProviderOverride(providerId, { catalogCapabilities: {}, models: ['gemini-2.5-flash-image'] });
  assert.equal(getGenerationEndpoints()[0].shape, 'openai-chat-image');
  for (const kind of ['video', 'audio-sfx']) assert.equal(nativeModelGenerationShape('https://native.example.test/v1', 'openai', kind), undefined);
});

await test('派生路由碰撞或总数超限明确失败，不覆盖显式端点', () => {
  reset(); const native = getGenerationEndpoints()[0];
  assert.throws(() => withNativeModelEndpoints([{ ...native, managedByModel: undefined, providerId: 'another-fixture' }]), /身份冲突/);
  assert.throws(() => withNativeModelEndpoints(Array.from({ length: 32 }, (_, index) => ({ ...native,
    id: 'legacy-' + index, providerId: 'another-fixture', managedByModel: undefined }))), /最多32/);
  reset(); persistentStorage.setItem('codeghost.provider-config.v1', JSON.stringify({ providers: { [providerId]: { enabled: true } }, updatedAt: 'synthetic' }));
  assert.deepEqual(getGenerationEndpoints(), []);
});

await test('同供应商不同密钥组生成身份隔离，显式禁用与旧自定义协议不被自动覆盖', () => {
  reset(); const original = getGenerationEndpoints()[0]; assert.ok(original);
  saveProviderOverride(providerId + '-group', { parentProviderId: providerId, models: [model], catalogCapabilities: { [model]: capability }, enabled: true });
  const endpoints = getGenerationEndpoints(); assert.equal(endpoints.length, 2); assert.notEqual(endpoints[0].id, endpoints[1].id);
  assert.equal(endpoints[1].providerId, providerId + '-group');
  const legacy: GenerationEndpoint = { ...item('openai-images').endpoint, id: 'explicit-old', enabled: false };
  saveGenerationEndpoints([legacy]);
  assert.equal(getGenerationEndpoints().find(endpoint => endpoint.providerId === providerId)?.id, legacy.id);
  assert.equal(getGenerationEndpoints().find(endpoint => endpoint.id === legacy.id)?.enabled, false);
  persistentStorage.setItem('codeghost.generation-endpoints.v1', 'bad-json');
  assert.throws(() => getGenerationEndpoints(), /损坏/);
});

await test('原生Chat生图发送原模型和messages，解析内联图片而不调用images接口', async () => {
  reset(); const target = item('openai-chat-image');
  const result = await generateImageBytes(target, 'synthetic-key', new AbortController().signal);
  assert.equal(Buffer.from(result).toString('base64'), png); assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://native.example.test/v1/chat/completions');
  const body = JSON.parse(String(requests[0].init?.body));
  assert.equal(body.model, model); assert.deepEqual(body.modalities, ['text', 'image']);
  assert.equal(body.messages[0].content[0].text, target.request.prompt);
  assert.equal(body.stream, false); assert.equal(body.prompt, undefined);
});

await test('原生Responses生图携带image_generation并读取原生输出项', async () => {
  reset('responses'); respond = () => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }, { type: 'image_generation_call', status: 'completed', result: png }] });
  const result = await generateImageBytes(item('openai-responses-image'), 'synthetic-key', new AbortController().signal);
  assert.equal(Buffer.from(result).toString('base64'), png); assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://native.example.test/v1/responses');
  const body = JSON.parse(String(requests[0].init?.body));
  assert.equal(body.model, model); assert.deepEqual(body.tools, [{ type: 'image_generation' }]);
  assert.equal(body.input[0].content[0].type, 'input_text');
});

await test('原生音频模型沿用Chat协议，不被强行转到独立TTS接口', async () => {
  reset('openai', { outputTypes: ['text', 'audio-speech'] } as ModelCapabilities);
  const endpoint = getGenerationEndpoints()[0]; assert.equal(endpoint?.shape, 'openai-chat-audio');
  const audio = Buffer.from('RIFFsynthetic-wave').toString('base64');
  respond = () => Response.json({ choices: [{ message: { audio: { data: audio } } }] });
  const result = await generateAudioBytes(item('openai-chat-audio', 'audio-speech'), 'synthetic-key', new AbortController().signal);
  assert.equal(Buffer.from(result).toString('base64'), audio);
  const body = JSON.parse(String(requests[0].init?.body));
  assert.equal(body.model, model); assert.equal(body.audio.format, 'wav');
  assert.deepEqual(body.modalities, ['text', 'audio']); assert.match(requests[0].url, /chat\/completions$/);
});

await test('原生生成权限失败或仅返回文本时明确失败，不回退其它付费接口', async () => {
  reset(); respond = () => new Response('denied', { status: 403 });
  await assert.rejects(generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal), /API_403/);
  assert.equal(requests.length, 1);
  requests.length = 0; respond = () => Response.json({ choices: [{ message: { content: '无法生成' } }] });
  await assert.rejects(generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal), /没有.*图片|未返回.*图片/);
  assert.equal(requests.length, 1);
});

await test('原生图片校验MIME、参考图与下载域名，不访问任意返回地址', async () => {
  reset(); respond = () => Response.json({ choices: [{ message: { images: [{ image_url: { url: 'data:text/html;base64,YWJj' } }] } }] });
  await assert.rejects(generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal), /图片类型|图片数据/);
  respond = () => Response.json({ choices: [{ message: { images: [{ image_url: { url: 'https://other.example.test/output.png' } }] } }] });
  await assert.rejects(generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal), /未授权/);
  assert.equal(requests.length, 2);
  assert.throws(() => validateGenerationEndpoint({ ...item('openai-chat-image').endpoint, kind: 'video' }), /种类|图像|视频/);
});

await test('复用分组自定义请求头，但认证始终使用当前所选密钥', async () => {
  reset(); saveProviderOverride(providerId, { headers: { 'X-Workspace': 'synthetic-group', authorization: 'wrong-synthetic-key', 'Content-Type': 'text/html' } });
  await generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal);
  const headers = new Headers(requests[0].init?.headers);
  assert.equal(headers.get('X-Workspace'), 'synthetic-group'); assert.equal(headers.get('Authorization'), 'Bearer synthetic-key');
  assert.equal(headers.get('Content-Type'), 'application/json');
});

await test('请求头随审批冻结，配置变化在网络请求前阻断', async () => {
  reset(); const target = item('openai-chat-image');
  saveProviderOverride(providerId, { headers: { 'X-Workspace': 'original-synthetic' } });
  captureGenerationHeaders(target.endpoint);
  assert.deepEqual(generationConnectionHeaders(target.endpoint), { 'X-Workspace': 'original-synthetic' });
  saveProviderOverride(providerId, { headers: { 'X-Workspace': 'changed-synthetic' } });
  await assert.rejects(generateImageBytes(target, 'synthetic-key', new AbortController().signal), /请求头配置已变化/);
  assert.equal(requests.length, 0);
});

await test('原生生成回执的真实Token用量继续进入原有计量，不伪造零Token', async () => {
  reset('responses'); const controller = new AbortController(); const usage = captureGenerationUsage(controller.signal);
  respond = () => Response.json({ output: [{ type: 'image_generation_call', status: 'completed', result: png }],
    usage: { input_tokens: 100, output_tokens: 200, input_tokens_details: { cached_tokens: 25 } } });
  await generateImageBytes(item('openai-responses-image'), 'synthetic-key', controller.signal);
  assert.equal(usage()?.inputTokens, 100); assert.equal(usage()?.outputTokens, 200); assert.equal(usage()?.cacheReadTokens, 25);
});

await test('参考图随原模型发送，Responses不完整与多图不伪装成单图成功', async () => {
  reset(); const reference = { kind: 'image' as const, path: 'reference.png', name: 'reference.png', mime: 'image/png', content: png, size: 68 };
  await generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal, reference);
  assert.equal(JSON.parse(String(requests[0].init?.body)).messages[0].content[1].image_url.url, 'data:image/png;base64,' + png);
  reset('responses'); respond = () => Response.json({ status: 'incomplete', output: [{ type: 'image_generation_call', status: 'completed', result: png }] });
  await assert.rejects(generateImageBytes(item('openai-responses-image'), 'synthetic-key', new AbortController().signal, reference), /未完成/);
  assert.equal(JSON.parse(String(requests[0].init?.body)).input[0].content[1].image_url, 'data:image/png;base64,' + png);
  respond = () => Response.json({ output: [{ type: 'image_generation_call', status: 'completed', result: png }, { type: 'image_generation_call', status: 'completed', result: png }] });
  await assert.rejects(generateImageBytes(item('openai-responses-image'), 'synthetic-key', new AbortController().signal), /单张/);
});

await test('取消与不支持参数本地拒绝，不发送额外请求', async () => {
  reset(); const controller = new AbortController(); controller.abort();
  await assert.rejects(generateImageBytes(item('openai-chat-image'), 'synthetic-key', controller.signal), /abort/i);
  const target = item('openai-chat-image'); target.request.size = '1024x1024';
  await assert.rejects(generateImageBytes(target, 'synthetic-key', new AbortController().signal), /不支持/);
  assert.equal(requests.length, 0);
});

await test('原生图片内容项与获准下载正常解析，缺失数据和未完成状态明确失败', async () => {
  reset(); respond = () => Response.json({ choices: [{ message: { content: [{ type: 'text', text: '完成' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + png } }] } }] });
  assert.equal(Buffer.from(await generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal)).toString('base64'), png);
  respond = () => requests.at(-1)?.url.endsWith('/output.png') ? new Response(Buffer.from(png, 'base64'))
    : Response.json({ choices: [{ message: { images: [{ image_url: { url: 'https://native.example.test/output.png' } }] } }] });
  assert.equal(Buffer.from(await generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal)).toString('base64'), png);
  respond = () => Response.json({ choices: [{ message: { images: [{}] } }] });
  await assert.rejects(generateImageBytes(item('openai-chat-image'), 'synthetic-key', new AbortController().signal), /没有返回图片/);
  await assert.rejects(generateNativeImage(item('openai-images'), 'synthetic-key', new AbortController().signal), /不是原生/);
  respond = () => Response.json({ output: [{ type: 'image_generation_call', status: 'in_progress', result: png }] });
  await assert.rejects(generateImageBytes(item('openai-responses-image'), 'synthetic-key', new AbortController().signal), /已完成图片/);
  respond = () => Response.json({});
  await assert.rejects(generateImageBytes(item('openai-responses-image'), 'synthetic-key', new AbortController().signal), /已完成图片/);
  respond = () => Response.json({ output: [{ type: 'image_generation_call', result: png }] });
  const target = item('openai-responses-image'); target.request.size = '1024x1024'; target.request.transparent = true;
  await generateImageBytes(target, 'synthetic-key', new AbortController().signal);
  assert.equal(JSON.parse(String(requests.at(-1)?.init?.body)).tools[0].background, 'transparent');
});

await test('原生语音保留显式音色并按输出扩展名生成格式', async () => {
  reset(); respond = () => Response.json({ choices: [{ message: { audio: { data: Buffer.from('synthetic-audio').toString('base64') } } }] });
  const target = item('openai-chat-audio', 'audio-speech'); target.request.path = 'assets/speech.mp3'; target.request.voice = 'nova';
  await generateAudioBytes(target, 'synthetic-key', new AbortController().signal);
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)).audio, { voice: 'nova', format: 'mp3' });
});

await test('确认生成后模型连接发生变化须重新审批，不请求模型也不写文件', async () => {
  reset(); const endpoint = getGenerationEndpoints()[0];
  const review = prepareStudioGeneration({ workspacePath: 'D:/synthetic', endpointId: endpoint.id, model, prompt: '一只鹅', path: 'assets/goose.png' });
  saveProviderOverride(providerId, { baseUrl: 'https://changed.example.test/v1' });
  const result = await executeStudioGeneration(review, new AbortController().signal);
  assert.equal(result.success, false); assert.match(result.error ?? '', /配置已变化/);
  assert.equal(requests.length, 0);
});

await flushPersistentKv();
