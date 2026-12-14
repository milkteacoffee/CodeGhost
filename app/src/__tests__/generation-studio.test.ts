import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { getGenerationEndpoints, saveGenerationEndpoints, generationHealthKey, validateGenerationEndpoint, supportsReference } from '../api/generation/registry';
import { defaultGenerationOutput, prepareStudioGeneration, executeStudioGeneration, studioArtifacts, type StudioInput } from '../api/generation/studio';
import { generateMultimodalImage } from '../api/generation/multimodalImage';
import { generationConnections, generationConnectionUrl } from '../api/generation/connections';
import { saveProviderOverride } from '../api/providerConfigStore';
import { clearEndpointHealth } from '../api/providerHealth';
import { probeGenerationConnection } from '../api/generation/probe';
import { flushPersistentKv } from '../api/persistentKv';
import type { GenerationEndpoint, PreparedGenerationItem } from '../api/generation/types';
import { readUsageLedger } from '../api/usageLedger';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
const files = new Map<string, Buffer>();
const requests: Array<{ url: string; init?: RequestInit }> = [];
const nativeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
const storage = new Map<string, string>();
const checks: string[] = [];
let credential = 'synthetic-generation-key';
let respond: (url: string, init?: RequestInit) => Response | Promise<Response> = () => geminiResponse();
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true, __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      nativeCalls.push({ command, args });
      if (command === 'get_api_key') return credential;
      if (command === 'path_exists') return { success: true, data: files.has(String(args.path)) };
      if (command === 'read_workspace_attachment') return { kind: 'image', path: args.path, name: 'reference.png', content: png.toString('base64'), size: png.length, mime: 'image/png' };
      if (command === 'write_binary_file') {
        assert.equal(args.workspacePath, 'D:/synthetic');
        assert.equal(args.createOnly, true); assert.ok(!files.has(String(args.path)));
        const bytes = Buffer.from(String(args.contentBase64), 'base64'); files.set(String(args.path), bytes);
        return { success: true, data: { path: args.path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
      }
      throw new Error(`Unexpected fixture IPC: ${command}`);
    },
  } },
});
installPersistentKvFixture();
globalThis.fetch = async (input, init) => {
  const url = String(input); assert.match(new URL(url).hostname, /\.example\.test$/);
  requests.push({ url, init }); return respond(url, init);
};
const gemini: GenerationEndpoint = { id: 'fixture-native-image', label: 'Gemini 离线协议夹具', kind: 'image', shape: 'gemini-content-image',
  baseUrl: 'https://generation.example.test/v1beta', models: ['fixture-image-model'], enabled: true, verified: false };
const router: GenerationEndpoint = { ...gemini, id: 'fixture-router', shape: 'openrouter-image', baseUrl: 'https://generation.example.test/api/v1' };
const input = (patch: Partial<StudioInput> = {}): StudioInput => ({ workspacePath: 'D:/synthetic', endpointId: gemini.id, model: gemini.models[0], prompt: '一只鹅骑自行车，动画电影质感', path: 'assets/goose.png', ...patch });
function geminiResponse() { return Response.json({ candidates: [{ content: { parts: [{ text: 'fixture' }, { inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }); }
function reset(endpoint = gemini) {
  files.clear(); requests.length = 0; nativeCalls.length = 0; credential = 'synthetic-generation-key';
  clearEndpointHealth(generationHealthKey(endpoint.id)); saveGenerationEndpoints([endpoint]); respond = () => geminiResponse();
}
async function check(label: string, run: () => void | Promise<void>) { await run(); checks.push(label); }
async function execute(patch: Partial<StudioInput> = {}) {
  return executeStudioGeneration(prepareStudioGeneration(input(patch)), new AbortController().signal);
}

await check('新协议仅用于图像，明确参考图与不支持的参数', () => {
  for (const endpoint of [gemini, router]) {
    assert.equal(supportsReference(endpoint), true);
    assert.equal(validateGenerationEndpoint({ ...endpoint, kind: 'image-edit' }).kind, 'image-edit');
    assert.throws(() => validateGenerationEndpoint({ ...endpoint, kind: 'video' }), /图像/);
    reset({ ...endpoint, limits: { sizes: ['1024x1024'] } });
    assert.throws(() => prepareStudioGeneration(input({ endpointId: endpoint.id, size: '1024x1024' })), /尺寸/);
  }
});
await check('准备只冻结确认，不读密钥、不发请求、不写文件', () => {
  reset(); const review = prepareStudioGeneration(input());
  assert.equal(review.call.name, 'generate_image'); assert.ok(review.plan.summary.includes('费用未知'));
  assert.ok(Object.isFrozen(review) && Object.isFrozen(review.call.arguments));
  assert.equal(nativeCalls.length, 0); assert.equal(requests.length, 0); assert.equal(files.size, 0);
});
await check('缺保存目录、端点、模型及转写用途均在请求前拒绝', () => {
  reset();
  for (const patch of [{ workspacePath: ' ' }, { endpointId: 'missing' }, { model: '' }, { path: '../escape.png' }, { prompt: '' }]) {
    assert.throws(() => prepareStudioGeneration(input(patch)));
  }
  saveGenerationEndpoints([{ ...gemini, enabled: false }]); assert.throws(() => prepareStudioGeneration(input()), /启用/);
  saveGenerationEndpoints([{ ...gemini, kind: 'audio-transcription', shape: 'openai-transcription' }]);
  assert.throws(() => prepareStudioGeneration(input()), /转写/); assert.equal(requests.length, 0);
});
await check('Gemini 原生生成并校验PNG，落盘素材与清单、成果可预览', async () => {
  reset(); const result = await execute(); assert.equal(result.success, true, JSON.stringify(result));
  assert.deepEqual(files.get('assets/goose.png'), png); assert.ok(files.has('assets/goose.png.generation.json'));
  const body = JSON.parse(String(requests[0].init?.body));
  assert.equal(requests[0].url, 'https://generation.example.test/v1beta/models/fixture-image-model:generateContent');
  assert.equal(new Headers(requests[0].init?.headers).get('x-goog-api-key'), credential);
  assert.deepEqual(body.generationConfig.responseModalities, ['TEXT', 'IMAGE']);
  assert.equal(body.contents[0].parts[0].text, input().prompt);
  assert.equal(studioArtifacts(result)[0].preview, 'image'); assert.equal(studioArtifacts({ success: false }).length, 0);
});
await check('逐模型Token价格审批后可真正生成，缓存与倍率记账；改价须重新审批', async () => {
  const endpoint = { ...gemini, providerId: 'oneapi-generation-pricing' };
  reset(endpoint);
  saveProviderOverride(endpoint.providerId, { pricing: { [endpoint.models[0]]: { currency: 'CNY', billingMode: 'tokens', inputPerMillion: 2, outputPerMillion: 6, cacheReadPerMillion: 0.2, multiplier: 2 } } });
  respond = () => Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, cachedContentTokenCount: 100 } });
  const result = await execute();
  assert.equal(result.success, true, JSON.stringify(result));
  const row = readUsageLedger().entries.find(entry => entry.providerId === endpoint.providerId)!;
  assert.equal(row.modelType, 'image'); assert.equal(row.inputTokens, 1000); assert.equal(row.outputTokens, 100);
  assert.ok(Math.abs(row.cost - 0.00484) < 1e-9);
  const review = prepareStudioGeneration(input({ path: 'assets/repriced.png' }));
  saveProviderOverride(endpoint.providerId, { pricing: { [endpoint.models[0]]: { currency: 'CNY', billingMode: 'request', requestPrice: 100 } } });
  const before = requests.length;
  assert.equal((await executeStudioGeneration(review, new AbortController().signal)).success, false);
  assert.equal(requests.length, before);
});
await check('参考图真正进入Gemini请求，snake_case响应也可读取', async () => {
  reset(); respond = () => Response.json({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: png.toString('base64') } }] } }] });
  const result = await execute({ referencePath: 'assets/reference.png' }); assert.equal(result.success, true);
  const parts = JSON.parse(String(requests[0].init?.body)).contents[0].parts;
  assert.deepEqual(parts[1], { inlineData: { mimeType: 'image/png', data: png.toString('base64') } });
});
await check('文本响应、空响应、错误MIME、坏base64不生成占位文件', async () => {
  for (const payload of [{}, { candidates: [{ content: { parts: [{ text: '未生成' }] } }] },
    { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'video/mp4', data: 'bad' } }] } }] },
    { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'bad' } }] } }] }]) {
    reset(); respond = () => Response.json(payload); const result = await execute();
    assert.equal(result.success, false); assert.equal(files.size, 0); assert.equal(requests.length, 1);
  }
});
await check('OpenRouter独立图片接口与参考图，Bearer只到配置地址', async () => {
  reset(router); respond = () => Response.json({ data: [{ b64_json: png.toString('base64') }] });
  const result = await execute({ endpointId: router.id, referencePath: 'assets/reference.png' });
  assert.equal(result.success, true); assert.equal(requests[0].url, 'https://generation.example.test/api/v1/images');
  const body = JSON.parse(String(requests[0].init?.body)); assert.equal(body.output_format, 'png');
  assert.deepEqual(body.input_references, [{ type: 'image', image_url: `data:image/png;base64,${png.toString('base64')}` }]);
  assert.equal(new Headers(requests[0].init?.headers).get('Authorization'), `Bearer ${credential}`);
});
await check('OpenRouter URL产物只允许白名单且下载不携带Key', async () => {
  reset(router); respond = url => url.endsWith('/images') ? Response.json({ data: [{ url: 'https://generation.example.test/fixture.png' }] }) : new Response(png);
  assert.equal((await execute({ endpointId: router.id })).success, true);
  assert.equal(requests[1].init?.headers, undefined); assert.equal(requests[1].init?.redirect, 'error');
  reset(router); respond = () => Response.json({ data: [{ url: 'https://not-allowed.example.test/fixture.png' }] });
  assert.equal((await execute({ endpointId: router.id })).success, false); assert.equal(requests.length, 1); assert.equal(files.size, 0);
});
await check('OpenRouter无产物及非图片协议失败，不盲目重试', async () => {
  reset(router); respond = () => Response.json({ data: [] });
  assert.equal((await execute({ endpointId: router.id })).success, false); assert.equal(requests.length, 1);
  const item: PreparedGenerationItem = { endpoint: { ...router, shape: 'custom' }, kind: 'image', request: { path: 'x.png', prompt: 'fixture', model: 'fixture' } };
  await assert.rejects(generateMultimodalImage(item, credential, new AbortController().signal), /协议/);
});
await check('401不泄露响应凭据、缺Key不发请求、已有文件不覆盖', async () => {
  reset(); respond = () => new Response(credential, { status: 401 }); const failed = await execute();
  assert.equal(failed.success, false); assert.ok(!JSON.stringify(failed).includes(credential)); assert.equal(files.size, 0);
  reset(); credential = ''; assert.equal((await execute()).success, false); assert.equal(requests.length, 0);
  reset(); files.set('assets/goose.png', Buffer.from('original')); assert.equal((await execute()).success, false);
  assert.equal(requests.length, 0); assert.equal(files.get('assets/goose.png')?.toString(), 'original');
});
await check('确认单次使用、取消前不发请求、配置变更要求重新确认', async () => {
  reset(); const review = prepareStudioGeneration(input()); const aborted = new AbortController(); aborted.abort();
  await assert.rejects(executeStudioGeneration(review, aborted.signal));
  assert.equal((await executeStudioGeneration(review, new AbortController().signal)).success, false); assert.equal(requests.length, 0);
  reset(); const changed = prepareStudioGeneration(input()); saveGenerationEndpoints([{ ...gemini, baseUrl: 'https://changed.example.test' }]);
  assert.match((await executeStudioGeneration(changed, new AbortController().signal)).error!, /变化/); assert.equal(requests.length, 0);
  reset(); const once = prepareStudioGeneration(input()); assert.equal((await executeStudioGeneration(once, new AbortController().signal)).success, true);
  assert.equal((await executeStudioGeneration(once, new AbortController().signal)).success, false); assert.equal(requests.length, 1);
});
await check('进行中取消传递到底层请求，不写文件或自动重发', async () => {
  reset(); const controller = new AbortController();
  respond = (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }); controller.abort(); });
  const result = await executeStudioGeneration(prepareStudioGeneration(input()), controller.signal);
  assert.equal(result.success, false); assert.equal(files.size, 0); assert.equal(requests.length, 1);
});
await check('语音音效视频参数通过原管线准备，不额外引入聊天请求', () => {
  for (const kind of ['audio-speech', 'audio-sfx', 'video'] as const) {
    const endpoint: GenerationEndpoint = { ...gemini, kind, shape: 'custom', limits: { voices: ['fixture'], maxSeconds: 10 },
      custom: { route: '/generate', auth: 'bearer', body: { prompt: '$prompt' }, output: { encoding: 'base64', field: 'result' } } };
    reset(endpoint); const review = prepareStudioGeneration(input({ path: kind === 'video' ? 'clip.mp4' : 'voice.mp3', seconds: 3, ...(kind === 'video' ? {} : { voice: 'fixture' }) }));
    assert.equal(review.call.name, kind === 'video' ? 'generate_video' : 'generate_audio');
    if (kind !== 'video') assert.equal(review.call.arguments.mode, kind === 'audio-sfx' ? 'sfx' : 'speech');
    assert.equal(review.call.arguments.seconds, 3);
  }
  assert.match(defaultGenerationOutput(gemini), /\.png$/); assert.match(defaultGenerationOutput({ ...gemini, kind: 'video' }), /\.mp4$/);
  assert.match(defaultGenerationOutput({ ...gemini, kind: 'audio-speech', shape: 'qwen-speech' }), /\.wav$/);
  assert.match(defaultGenerationOutput({ ...gemini, kind: 'audio-sfx' }), /\.mp3$/);
});
await check('密钥分组只读元数据；官方协议转换不更换域名', () => {
  reset(); saveProviderOverride('oneapi', { displayName: '夹具中转', baseUrl: 'https://relay.example.test/v1' });
  saveProviderOverride('oneapi-fixture-group', { parentProviderId: 'oneapi', groupName: '图片分组' });
  saveProviderOverride('oneapi-http', { baseUrl: 'http://localhost:9000/v1' });
  const connections = generationConnections(); const group = connections.find(entry => entry.providerId === 'oneapi-fixture-group')!;
  assert.match(group.label, /图片分组/); assert.equal(group.baseUrl, 'https://relay.example.test/v1');
  assert.equal(connections.find(entry => entry.providerId === 'oneapi-http')?.baseUrl, 'http://localhost:9000/v1');
  assert.equal(generationConnectionUrl('http://localhost:9000/v1', router.shape), 'http://localhost:9000/v1');
  assert.throws(() => generationConnectionUrl('http://remote.example.test/v1', router.shape));
  assert.equal(nativeCalls.length, 0);
  assert.equal(generationConnectionUrl('https://generativelanguage.googleapis.com/v1beta/openai', gemini.shape), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(generationConnectionUrl('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-wanx'), 'https://dashscope.aliyuncs.com');
  assert.equal(generationConnectionUrl(group.baseUrl, router.shape), group.baseUrl);
  assert.throws(() => generationConnectionUrl('https://127.0.0.1/v1', router.shape));
});
await check('Gemini目录探测采用Google认证而非Bearer，不生成素材', async () => {
  reset(); respond = () => Response.json({ models: [] }); const notice = await probeGenerationConnection(gemini);
  assert.match(notice, /未调用付费生成/); assert.equal(requests[0].init?.method, 'GET');
  assert.equal(new Headers(requests[0].init?.headers).get('x-goog-api-key'), credential); assert.equal(files.size, 0);
  assert.equal(getGenerationEndpoints()[0].verified, false);
});
await flushPersistentKv();
console.log(JSON.stringify({ status: 'passed', scope: '合成IPC/HTTP协议与落盘夹具；无真实凭据及外部请求', checks }, null, 2));
