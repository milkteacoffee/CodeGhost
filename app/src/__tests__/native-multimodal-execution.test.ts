import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { saveProviderOverride } from '../api/providerConfigStore';
import { getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { executeStudioGeneration, prepareStudioGeneration, studioArtifacts } from '../api/generation/studio';
import { readUsageLedger } from '../api/usageLedger';

const storage = new Map<string, string>();
const files = new Map<string, Buffer>();
const requests: Array<{ url: string; init?: RequestInit }> = [];
const nativeCalls: string[] = [];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
const providerId = 'oneapi-native-execution';
let respond = () => Response.json({});
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true, __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      nativeCalls.push(command);
      if (command === 'get_api_key') { assert.equal(args.providerId, providerId); return 'synthetic-native-key'; }
      if (command === 'path_exists') return { success: true, data: files.has(String(args.path)) };
      if (command === 'write_binary_file') {
        assert.equal(args.workspacePath, 'D:/synthetic'); assert.equal(args.createOnly, true);
        assert.equal(files.has(String(args.path)), false);
        const bytes = Buffer.from(String(args.contentBase64), 'base64'); files.set(String(args.path), bytes);
        return { success: true, data: { path: args.path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
      }
      throw new Error('禁止未声明的夹具IPC：' + command);
    },
  } },
});
installPersistentKvFixture();
globalThis.fetch = async (input, init) => {
  const url = String(input); assert.equal(new URL(url).hostname, 'native.example.test');
  assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-native-key');
  requests.push({ url, init }); return respond();
};

for (const [protocol, kind, shape] of [
  ['openai', 'image', 'openai-chat-image'], ['responses', 'image', 'openai-responses-image'],
  ['openai', 'audio-speech', 'openai-chat-audio'],
] as const) await test(shape + '无需独立端点完成审批、生成、落盘、预览与计量', async () => {
  persistentStorage.removeItem('codeghost.provider-config.v1'); saveGenerationEndpoints([]);
  files.clear(); requests.length = 0; nativeCalls.length = 0;
  const model = 'native-' + shape;
  saveProviderOverride(providerId, { enabled: true, protocol, baseUrl: 'https://native.example.test/v1', models: [model],
    catalogCapabilities: { [model]: { outputTypes: ['text', kind] } },
    pricing: { [model]: { billingMode: 'request', requestPrice: 0.25, multiplier: 2 } } });
  const endpoint = getGenerationEndpoints()[0]; assert.equal(endpoint.shape, shape);
  respond = () => Response.json({ ...(shape === 'openai-responses-image'
    ? { output: [{ type: 'image_generation_call', status: 'completed', result: png }] }
    : { choices: [{ message: kind === 'image' ? { images: [{ image_url: { url: 'data:image/png;base64,' + png } }] }
      : { audio: { data: Buffer.from('ID3synthetic-audio').toString('base64') } } }] }),
    usage: { input_tokens: 10, output_tokens: 20 } });
  const path = kind === 'image' ? 'assets/goose.png' : 'assets/speech.mp3';
  const review = prepareStudioGeneration({ workspacePath: 'D:/synthetic', endpointId: endpoint.id, model, prompt: '合成生成提示词', path });
  assert.equal(requests.length, 0); assert.equal(files.size, 0);
  const result = await executeStudioGeneration(review, new AbortController().signal);
  assert.equal(result.success, true, JSON.stringify(result)); assert.equal(requests.length, 1);
  assert.equal(JSON.parse(String(requests[0].init?.body)).model, model);
  assert.equal(files.has(path), true); assert.equal(files.size, 2);
  assert.equal(result.result?.artifact?.model, model); assert.equal(result.result?.artifact?.cost, 0.5);
  assert.equal(studioArtifacts(result)[0].preview, kind === 'image' ? 'image' : 'audio');
  const usage = readUsageLedger().entries.find(entry => entry.model === model);
  assert.ok(usage); assert.equal(usage.inputTokens, 10); assert.equal(usage.outputTokens, 20);
  assert.equal(usage.modelType, kind); assert.equal(usage.providerId, providerId);
  const second = await executeStudioGeneration(review, new AbortController().signal);
  assert.equal(second.success, false); assert.equal(requests.length, 1);
});

await test('请求头审批后变化在任何文件或付费模型操作前阻断', async () => {
  const endpoint = getGenerationEndpoints()[0]; assert.ok(endpoint);
  const review = prepareStudioGeneration({ workspacePath: 'D:/synthetic', endpointId: endpoint.id, model: endpoint.models[0], prompt: '合成提示词', path: 'assets/changed.mp3' });
  saveProviderOverride(providerId, { headers: { 'X-Workspace': 'changed-synthetic' } });
  requests.length = 0; nativeCalls.length = 0;
  const result = await executeStudioGeneration(review, new AbortController().signal);
  assert.equal(result.success, false); assert.match(result.error ?? '', /请求头配置已变化/);
  assert.equal(requests.length, 0); assert.deepEqual(nativeCalls, []);
});

await flushPersistentKv();
