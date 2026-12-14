import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { persistentStorage, flushPersistentKv } from '../src/api/persistentKv.ts';
import { GENERATION_PRESETS, getGenerationEndpoints, saveGenerationEndpoints, validateGenerationEndpoint, generationHealthKey, listGenerationEndpoints } from '../src/api/generation/registry.ts';
import { prepareGenerationCall, approveGenerationPlan, executeGenerationCall, generationTargets, generationResultHasChanges, listGenerationUsage } from '../src/api/generation/pipeline.ts';
import { boundedResponseBytes, downloadGeneratedOutput } from '../src/api/generation/transport.ts';
import { decodeGeneratedBase64, inspectGeneratedMedia } from '../src/api/generation/media.ts';
import { renderGenerationTemplate } from '../src/api/generation/custom.ts';
import { getEndpointHealth, clearEndpointHealth } from '../src/api/providerHealth.ts';
import { isMutatingTool, executeTool } from '../src/api/tools.ts';
import { checkpointTargets, requiresWorkspaceVerification } from '../src/api/agentCommandPolicy.ts';
import { AGENT_TOOL_DEFINITIONS } from '../src/api/toolSchemas.ts';
import { toolsForHeadless } from '../src/api/headless.ts';
import { providerFetch } from '../src/api/chat.ts';
import { probeGenerationConnection } from '../src/api/generation/probe.ts';

const storage = new Map();
const nativeStorage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key), clear: () => storage.clear() };
const files = new Map();
const invocations = [];
let credential = 'synthetic-test-credential';
const invoke = async (command, args) => {
  invocations.push({ command, args });
  if (command === 'get_api_key') return credential;
  if (command === 'path_exists') return { success: true, data: files.has(args.path) };
  if (command === 'write_binary_file') {
    if (args.createOnly && files.has(args.path)) return { success: false, error: '目标已存在' };
    const bytes = Buffer.from(args.contentBase64, 'base64'); files.set(args.path, bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return { success: true, data: { path: args.path, bytes: bytes.length, sha256, fingerprint: `sha256:${sha256}` } };
  }
  if (command === 'write_generated_video') {
    if (files.has(args.path)) throw new Error('生成目标已存在');
    const bytes = Buffer.from(args.contentBase64, 'base64');
    const valid = args.path.toLowerCase().endsWith('.mp4') ? bytes.length >= 12 && bytes.subarray(4, 8).toString() === 'ftyp'
      : args.path.toLowerCase().endsWith('.webm') && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    if (!valid || !bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error('invalid generated video fixture');
    files.set(args.path, bytes);
    return { path: args.path, mime: args.path.toLowerCase().endsWith('.mp4') ? 'video/mp4' : 'video/webm', bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  if (command === 'write_file') { files.set(args.path, Buffer.from(args.content)); return { success: true }; }
  if (command === 'read_workspace_attachment') {
    const bytes = files.get(args.path);
    if (!bytes) throw new Error('参考图不存在');
    return { kind: 'image', path: args.path, name: 'reference.png', content: bytes.toString('base64'), size: bytes.length, mime: 'image/png' };
  }
  if (command === 'persistent_kv_get') return nativeStorage.get(args.key) ?? null;
  if (command === 'persistent_kv_set') { nativeStorage.set(args.key, args.value); return; }
  if (command === 'persistent_kv_remove') { nativeStorage.delete(args.key); return; }
  if (command === 'persistent_kv_compare_exchange') { nativeStorage.set(args.key, args.value); return { swapped: true, currentValue: args.value }; }
  throw new Error(`Unexpected native mock ${command}`);
};
globalThis.window = { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke }, setTimeout, clearTimeout, dispatchEvent: () => true };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yFxsAAAAASUVORK5CYII=', 'base64');
const endpoint = { ...GENERATION_PRESETS[0], id: 'fixture-image', baseUrl: 'https://generation.example.test/v1', enabled: true, limits: { sizes: ['1x1', '2x2'] }, pricing: { amount: 0.1, unit: 'artifact', currency: 'CNY' } };
const call = (path = 'assets/cat.png', overrides = {}) => ({ name: 'generate_image', arguments: { path, prompt: 'a cat', ...overrides } });
let requests = [];
let respond = () => Response.json({ data: [{ b64_json: png.toString('base64') }] });
globalThis.fetch = async (url, init) => { requests.push({ url, init }); return respond(url, init, requests.length); };
const execute = (tool, context = {}) => executeGenerationCall(tool, { workspacePath: 'D:/synthetic', approval: approveGenerationPlan(prepareGenerationCall(tool)), ...context });
const reset = () => { files.clear(); requests = []; invocations.length = 0; credential = 'synthetic-test-credential'; clearEndpointHealth(generationHealthKey(endpoint.id)); saveGenerationEndpoints([endpoint]); respond = () => Response.json({ data: [{ b64_json: png.toString('base64') }] }); };

saveGenerationEndpoints([]);
assert.throws(() => prepareGenerationCall(call()), /未配置/);
assert.equal((await executeGenerationCall(call(), { workspacePath: 'D:/synthetic' })).success, false);
assert.equal(files.size, 0); assert.equal(requests.length, 0);
assert.ok(GENERATION_PRESETS.every(preset => preset.verified === false && preset.enabled === false));
for (const baseUrl of ['http://example.com', 'https://127.0.0.1', 'https://192.168.2.3', 'https://user:key@example.com', 'https://example.com?key=secret']) assert.throws(() => validateGenerationEndpoint({ ...endpoint, baseUrl }));
for (const patch of [{ models: [] }, { id: '../x' }, { kind: 'audio-sfx' }, { limits: { maxBatch: 25 } }, { pricing: { amount: -1, currency: 'CNY', unit: 'artifact' } }]) assert.throws(() => validateGenerationEndpoint({ ...endpoint, ...patch }));
assert.throws(() => saveGenerationEndpoints([endpoint, endpoint]), /重复/);
reset();
for (const path of ['../x.png', '/tmp/x.png', 'C:/x.png', '.git/config', 'assets/a.png ', 'assets/CON:.png']) assert.throws(() => prepareGenerationCall(call(path)));
for (const overrides of [{ size: 'unknown' }, { voice: 'unknown' }, { model: 'unknown' }, { transparent: 'yes' }, { seconds: 1 }]) assert.throws(() => prepareGenerationCall(call('x.png', overrides)));
assert.throws(() => prepareGenerationCall({ name: 'generate_audio', arguments: { prompt: 'x', path: 'x.mp3' } }), /模式/);
assert.throws(() => generationTargets({ name: 'generate_asset_batch', arguments: { items: [{ path: 'A.png' }, { path: 'a.png' }] } }), /重复/);
assert.throws(() => generationTargets({ name: 'generate_asset_batch', arguments: { items: Array.from({ length: 25 }, (_, index) => ({ path: `${index}.png` })) } }), /24/);
const prepared = prepareGenerationCall(call());
assert.match(prepared.summary, /CNY 0.1000/); assert.match(prepared.summary, /不是账单实际费用/); assert.ok(Object.isFrozen(prepared.items[0].endpoint));
assert.deepEqual(generationTargets(call()), ['assets/cat.png', 'assets/cat.png.generation.json']);
assert.deepEqual(checkpointTargets(call()), generationTargets(call()));
assert.ok(isMutatingTool('generate_image')); assert.ok(!isMutatingTool('list_generation_endpoints')); assert.ok(requiresWorkspaceVerification('generate_asset_batch'));
assert.ok(!toolsForHeadless({ allowWrite: true }).includes('generate_image'), '一般写权限不等于生成费用授权');
assert.equal(AGENT_TOOL_DEFINITIONS.filter(tool => tool.name === 'generate_image').length, 1);
assert.equal((await executeTool(call())).success, false);
assert.deepEqual(listGenerationEndpoints()[0].models, endpoint.models);
const ok = await execute(call());
assert.equal(ok.success, true, JSON.stringify(ok));
assert.deepEqual(files.get('assets/cat.png'), png); assert.equal(ok.result.artifact.bytes, png.length);
assert.deepEqual(ok.result.artifact.dimensions, { width: 1, height: 1 }); assert.equal(ok.result.artifact.costBasis, 'configured-estimate');
assert.ok(!JSON.stringify(ok).includes(png.toString('base64'))); assert.ok(JSON.stringify(ok).length < 2000);
assert.equal(JSON.parse(files.get('assets/cat.png.generation.json')).items[0].status, 'done');
assert.equal(requests.length, 1); assert.equal(requests[0].init.redirect, 'error');
assert.equal(invocations.find(entry => entry.command === 'get_api_key').args.providerId, 'gen::fixture-image');
const token = approveGenerationPlan(prepareGenerationCall(call('other.png')));
assert.equal((await executeGenerationCall(call('changed.png'), { workspacePath: 'D:/synthetic', approval: token })).success, false);
assert.equal((await executeGenerationCall(call('other.png'), { workspacePath: 'D:/synthetic', approval: token })).success, false);
reset(); credential = '';
assert.match((await execute(call())).error, /凭据/); assert.equal(requests.length, 0); assert.equal(files.size, 0);
reset(); files.set('assets/cat.png', Buffer.from('original'));
assert.match((await execute(call())).error, /已存在/); assert.equal(requests.length, 0); assert.equal(files.get('assets/cat.png').toString(), 'original');
reset(); respond = () => new Response('provider error with private details', { status: 500 });
const failed = await execute(call()); assert.equal(failed.success, false); assert.equal(files.size, 0); assert.equal(requests.length, 1); assert.ok(!JSON.stringify(failed).includes('private details'));
assert.equal(getEndpointHealth('text-provider').consecutiveFailures, 0); assert.equal(getEndpointHealth(generationHealthKey(endpoint.id)).consecutiveFailures, 1);
reset(); respond = () => new Response('unauthorized', { status: 401 });
await execute(call()); assert.equal(getEndpointHealth(generationHealthKey(endpoint.id)).status, 'open');
await execute(call('retry.png')); assert.equal(requests.length, 1, '冷却时不继续付费');
reset(); respond = () => Response.json({ data: [{ b64_json: '!' }] });
assert.equal((await execute(call())).success, false); assert.equal(files.size, 0);
reset(); assert.equal((await execute(call('wrong-size.png', { size: '2x2' }))).success, false); assert.equal(files.size, 0);
reset(); const stopped = new AbortController(); stopped.abort();
assert.equal((await execute(call(), { signal: stopped.signal })).success, false); assert.equal(requests.length, 0);
reset(); respond = (_url, _init, count) => count === 2 ? new Response('fail', { status: 500 }) : Response.json({ data: [{ b64_json: png.toString('base64') }] });
const batchCall = { name: 'generate_asset_batch', arguments: { style: 'pixel art', items: ['one', 'two', 'three'].map(name => ({ path: `assets/${name}.png`, prompt: name })) } };
const batch = await execute(batchCall);
assert.equal(batch.success, false); assert.equal(batch.result.succeeded.length, 2); assert.equal(batch.result.failed.length, 1); assert.match(batch.result.summary, /1项失败/);
assert.equal(generationResultHasChanges(batch), true, '部分失败后仍必须重新验证工作区，不能保留旧的通过状态');
assert.equal(generationResultHasChanges(failed), false);
assert.ok(files.has('assets/one.png')); assert.ok(!files.has('assets/two.png')); assert.ok(files.has('assets/three.png'));
assert.deepEqual(JSON.parse(files.get('assets/素材清单.json')).items.map(item => item.status), ['done', 'failed', 'done']);
assert.equal(JSON.parse(files.get('assets/素材清单.json')).referenceImage, 'assets/one.png');
assert.equal(batch.result.succeeded[1].referencePath, 'assets/one.png');
assert.ok(requests[1].url.endsWith('/images/edits'));
assert.ok(requests[1].init.body instanceof FormData);
assert.match(prepareGenerationCall(batchCall).summary, /首张真实生成图片/);
assert.ok(JSON.parse(requests[0].init.body).prompt.startsWith('pixel art\n')); assert.equal(listGenerationUsage().at(-1).costBasis, 'configured-estimate');
reset(); respond = () => new Response('failed first anchor', { status: 400 });
const anchorFailure = await execute(batchCall);
assert.equal(anchorFailure.result.failed.length, 3);
assert.equal(requests.length, 1, '首图失败不得付费生成没有锚点的依赖项');
assert.ok(anchorFailure.result.failed.slice(1).every(item => item.charged === 'not-requested'));
reset(); saveGenerationEndpoints([{ ...endpoint, shape: 'gemini-image' }]);
const noAnchor = prepareGenerationCall(batchCall);
assert.match(noAnchor.summary, /2项端点不支持风格锚定/);
assert.ok(noAnchor.items.every(item => !item.request.reference_path));
reset(); const longPrompt = await execute(call('long.png', { prompt: '猫'.repeat(180) }));
assert.equal(longPrompt.result.artifact.promptOmittedCharacters, 20);
assert.equal(longPrompt.result.artifact.prompt.length, 160);
assert.equal(JSON.parse(files.get('long.png.generation.json')).items[0].prompt.length, 180);
reset(); saveGenerationEndpoints([{ ...endpoint, pricing: undefined }]); assert.match(prepareGenerationCall(call()).summary, /费用未知/);
reset(); saveGenerationEndpoints([{ ...endpoint, providerId: 'explicit-text-reference' }]); await execute(call());
assert.equal(invocations.find(entry => entry.command === 'get_api_key').args.providerId, 'explicit-text-reference');
reset(); files.set('reference.png', png); const referenceResult = await execute(call('edited.png', { reference_path: 'reference.png' }));
assert.equal(referenceResult.success, true); assert.ok(requests[0].url.endsWith('/images/edits')); assert.ok(requests[0].init.body instanceof FormData);

for (const shape of ['gemini-image', 'qwen-wanx', 'volc-visual', 'custom']) {
  reset(); const custom = shape === 'custom' ? { route: '/produce', auth: 'x-api-key', body: { prompt: '$prompt', model: '$model' }, output: { encoding: 'base64', field: 'bytes' } } : undefined;
  saveGenerationEndpoints([{ ...endpoint, shape, custom, downloadHosts: ['cdn.example.test'] }]);
  respond = (_url, init) => init.method === 'GET' ? new Response(png) : Response.json(shape === 'gemini-image' ? { predictions: [{ bytesBase64Encoded: png.toString('base64') }] }
    : shape === 'qwen-wanx' ? { output: { choices: [{ message: { content: [{ image: 'https://cdn.example.test/cat.png?signature=synthetic' }] } }] } }
    : shape === 'custom' ? { bytes: png.toString('base64') } : { data: [{ b64_json: png.toString('base64') }] });
  const generated = await execute(call()); assert.equal(generated.success, true, `${shape}: ${JSON.stringify(generated)}`);
  if (shape === 'qwen-wanx') assert.equal(requests[1].init.headers, undefined, '下载不得携带供应商凭据');
}
reset(); saveGenerationEndpoints([{ ...endpoint, id: 'speech', kind: 'audio-speech', shape: 'openai-speech', models: ['tts-fixture'], limits: { voices: ['alloy'] } }]);
const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(24)]); respond = () => new Response(audio);
assert.equal((await execute({ name: 'generate_audio', arguments: { prompt: 'hello', path: 'hello.mp3', mode: 'speech' } })).success, true);
assert.deepEqual(files.get('hello.mp3'), audio);
reset(); saveGenerationEndpoints([{ ...endpoint, kind: 'video', shape: 'custom', custom: { route: '/video', auth: 'bearer', body: { text: '$prompt' }, output: { encoding: 'binary' } } }]);
respond = () => new Response(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypisom'), Buffer.alloc(20)]));
const videoResult = await execute({ name: 'generate_video', arguments: { path: 'clip.mp4', prompt: 'orbit' } });
assert.equal(videoResult.success, true);
assert.ok(invocations.some(entry => entry.command === 'write_generated_video' && entry.args.path === 'clip.mp4' && entry.args.workspacePath === 'D:/synthetic'));
assert.ok(!invocations.some(entry => entry.command === 'write_binary_file' && entry.args.path === 'clip.mp4'), 'generated video must not use the generic binary writer');
assert.equal(videoResult.result.artifact.mime, 'video/mp4');
for (const value of ['!', 'Zh==', '', 'data:image/png;base64,AA==']) assert.throws(() => decodeGeneratedBase64(value));
assert.throws(() => inspectGeneratedMedia(Buffer.from('not an image'), 'x.png'), /类型/);
assert.throws(() => renderGenerationTemplate({ prompt: '$missing' }, {}), /未知/);
await assert.rejects(() => downloadGeneratedOutput('https://127.0.0.1/a.png', new AbortController().signal), /私有|本机/);
await assert.rejects(() => downloadGeneratedOutput('https://unexpected.example.test/a.png', new AbortController().signal, endpoint), /域名未授权/);
await assert.rejects(() => boundedResponseBytes(new Response(png, { headers: { 'content-length': '999' } }), 20), /上限/);
await assert.rejects(() => boundedResponseBytes(new Response(png), 20), /上限/);
reset(); respond = () => new Response(null, { status: 404 });
assert.match(await probeGenerationConnection(endpoint), /未调用付费生成/); assert.equal(requests[0].init.method, 'GET'); assert.equal(getEndpointHealth(generationHealthKey(endpoint.id)).consecutiveFailures, 0);

await flushPersistentKv();
window.__CODEGHOST_TEST__ = false;
let nativeRequests = 0;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (command === 'plugin:http|fetch') { nativeRequests++; assert.equal(args.clientConfig.maxRedirections, 0); throw new Error('synthetic transport failure'); }
  throw new Error(`不得回放或调用curl: ${command}`);
};
await assert.rejects(() => providerFetch('https://generation.example.test', { method: 'POST', body: '{}', redirect: 'error' }, { binary: true, replay: false }), /transport/);
assert.equal(nativeRequests, 1);
window.__CODEGHOST_TEST__ = true; window.__TAURI_INTERNALS__.invoke = invoke;
const agent = readFileSync(new URL('../src/api/agent.ts', import.meta.url), 'utf8');
assert.match(agent, /if \(generationPlan \|\| policyAsks/); assert.match(agent, /generationPlan\?\.summary/); assert.match(agent, /if \(generationPlan \|\| permissionVerdict !== 'allow' \|\| policyAsks\)/);
assert.match(agent, /generationPlan \|\| \['batch_replace'/); assert.match(agent, /generationApproval: generationPlan/);
assert.match(agent, /generationResultHasChanges\(result\)/);
const ui = readFileSync(new URL('../src/components/GenerationSettings.tsx', import.meta.url), 'utf8');
for (const label of ['生成单价', '生成独立密钥', '生成种类', '生成模型', '生成尺寸', '连接探测（不生成）', '未完成真实验收']) assert.ok(ui.includes(label));
assert.ok(!JSON.stringify(getGenerationEndpoints()).includes(credential));
persistentStorage.setItem('codeghost.generation-endpoints.v1', '{}');
assert.throws(() => getGenerationEndpoints(), /损坏/);
saveGenerationEndpoints([]);
console.log('PASS 生成配置/适配器/审批令牌/无回放/凭据隔离/费用未知/检查点目标/部分失败/取消/原生重定向策略/设置接线（Mock网络与文件，不代表真实供应商或桌面验收）');
