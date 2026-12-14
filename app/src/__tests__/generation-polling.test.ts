import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { approveGenerationPlan, executeGenerationCall, prepareGenerationCall } from '../api/generation/pipeline';
import { pollGeneratedVideo, validateGenerationPolling } from '../api/generation/polling';
import { generationHealthKey, listGenerationEndpoints, saveGenerationEndpoints, validateGenerationEndpoint } from '../api/generation/registry';
import type { GenerationEndpoint, GenerationPolling, PreparedGenerationItem } from '../api/generation/types';
import { generateVideoBytes } from '../api/generation/video';
import { clearEndpointHealth } from '../api/providerHealth';
import { flushPersistentKv } from '../api/persistentKv';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { listGenerationUsage } from '../api/generation/usage';

const checks: string[] = [];
async function check(label: string, operation: () => void | Promise<void>) {
  await operation(); checks.push(label);
}
const polling: GenerationPolling = { taskIdField: 'job.id', route: '/tasks/$task_id', statusField: 'state',
  pending: ['queued', 'running'], succeeded: ['succeeded'], failed: ['failed', 'cancelled'], intervalMs: 1000, maxPolls: 2 };
const endpoint: GenerationEndpoint = { id: 'fixture-video', label: '异步视频离线夹具', kind: 'video', shape: 'custom',
  baseUrl: 'https://video.example.test/v1', models: ['fixture-video-model'], enabled: true, verified: false,
  limits: { maxSeconds: 4 }, pricing: { currency: 'CNY', amount: 0.3, unit: 'artifact' },
  custom: { route: '/videos', auth: 'bearer', body: { model: '$model', prompt: '$prompt', seconds: '$seconds' },
    output: { encoding: 'base64', field: 'result.video' }, polling } };
const mp4 = Buffer.alloc(24); mp4.writeUInt32BE(24); mp4.write('ftypisom', 4);
const success = () => Response.json({ state: 'succeeded', result: { video: mp4.toString('base64') } });
const call = { name: 'generate_video', arguments: { path: 'assets/video.mp4', prompt: 'synthetic test video', seconds: 2 } };
const prepared: PreparedGenerationItem = { endpoint, kind: 'video', request: { ...call.arguments, model: 'fixture-video-model' } };
const requests: Array<{ url: string; init?: RequestInit }> = [];
const nativeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
const files = new Map<string, Buffer>();
const storage = new Map<string, string>();
let respond: (url: string, init?: RequestInit) => Response | Promise<Response> = () => success();
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true, __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      nativeCalls.push({ command, args });
      if (command === 'get_api_key') { assert.equal(args.providerId, 'gen::fixture-video'); return 'synthetic-video-key'; }
      if (command === 'path_exists') return { success: true, data: files.has(String(args.path)) };
      if (command === 'write_binary_file') {
        assert.equal(args.workspacePath, 'D:/synthetic');
        assert.ok(!args.createOnly || !files.has(String(args.path)));
        const bytes = Buffer.from(String(args.contentBase64), 'base64'); files.set(String(args.path), bytes);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return { success: true, data: { path: args.path, bytes: bytes.length, sha256, fingerprint: `sha256:${sha256}` } };
      }
      if (command === 'write_generated_video') {
        assert.equal(args.workspacePath, 'D:/synthetic');
        assert.ok(!files.has(String(args.path)), 'native generated-video write must be create-only');
        const bytes = Buffer.from(String(args.contentBase64), 'base64');
        assert.ok(bytes.length >= 12 && bytes.subarray(4, 8).toString() === 'ftyp');
        files.set(String(args.path), bytes);
        return { path: args.path, mime: 'video/mp4', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      }
      if (command === 'write_file') { files.set(String(args.path), Buffer.from(String(args.content))); return { success: true }; }
      throw new Error(`Unexpected native mock ${command}`);
    },
  } },
});
installPersistentKvFixture();
globalThis.fetch = async (input, init) => {
  const url = String(input); assert.match(new URL(url).hostname, /\.example\.test$/);
  requests.push({ url, init }); return respond(url, init);
};
const reset = () => {
  requests.length = 0; nativeCalls.length = 0; files.clear(); clearEndpointHealth(generationHealthKey(endpoint.id)); saveGenerationEndpoints([endpoint]);
  respond = (_url, init) => init?.method === 'POST' ? Response.json({ job: { id: 'task-123' } }) : success();
};
const execute = () => executeGenerationCall(call, { workspacePath: 'D:/synthetic', approval: approveGenerationPlan(prepareGenerationCall(call)) });

await check('轮询配置必须显式安全路径、状态集合与有限次数/等待', () => {
  assert.deepEqual(validateGenerationPolling(polling), polling);
  for (const patch of [{ taskIdField: '' }, { taskIdField: '__proto__.id' }, { taskIdField: 'job..id' },
    { statusField: 'constructor' }, { statusField: 123 }, { route: '/tasks' }, { route: '//foreign/$task_id' },
    { route: 'https://foreign.example.test/$task_id' }, { route: '/../tasks/$task_id' }, { route: '/tasks/$task_id?key=secret' },
    { route: '/$task_id/$task_id' }, { route: '/tasks/prefix$task_id' }, { route: '/tasks/$task_id#fragment' },
    { pending: [] }, { succeeded: ['x', 'x'] }, { failed: ['queued'] }, { succeeded: ['not valid'] }, { pending: 'running' },
    { pending: Array.from({ length: 17 }, (_, index) => String(index)) }, { failed: [null] },
    { intervalMs: 999 }, { intervalMs: 30001 }, { intervalMs: 1000.5 }, { maxPolls: 0 }, { maxPolls: 61 },
    { intervalMs: 30000, maxPolls: 6 }, { maxPolls: Infinity }]) {
    assert.throws(() => validateGenerationPolling({ ...polling, ...patch } as GenerationPolling));
  }
  assert.throws(() => validateGenerationPolling(null as unknown as GenerationPolling));
  const valid = validateGenerationPolling({ ...polling, intervalMs: 30000, maxPolls: 5, route: '/$task_id/status' });
  assert.equal(valid.maxPolls, 5);
  valid.pending.push('extra'); assert.ok(!polling.pending.includes('extra'));
});

await check('异步映射只允许视频，产物不能是未经声明的二进制或文本', () => {
  assert.ok(validateGenerationEndpoint(endpoint).custom?.polling);
  for (const kind of ['image', 'image-edit', 'audio-sfx'] as const) {
    assert.throws(() => validateGenerationEndpoint({ ...endpoint, kind }), /异步轮询仅用于/);
  }
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, custom: { ...endpoint.custom!, output: { encoding: 'binary' } } }), /异步轮询仅用于/);
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, custom: { ...endpoint.custom!, polling: null as unknown as GenerationPolling } }), /任务ID/);
  assert.throws(() => validateGenerationEndpoint({ ...endpoint, custom: { ...endpoint.custom!, polling: false as unknown as GenerationPolling } }), /任务ID/);
});

await check('审批冻结完整轮询计划，未审批不创建远端任务', async () => {
  reset(); const plan = prepareGenerationCall(call);
  assert.match(plan.summary, /GET最多2次.*1000毫秒.*180秒/);
  assert.match(plan.summary, /取消仅停止本地等待.*仍可能计费/);
  assert.throws(() => { plan.items[0].endpoint.custom!.polling!.maxPolls = 60; }, TypeError);
  assert.throws(() => { plan.items[0].endpoint.custom!.polling!.pending.push('unexpected'); }, TypeError);
  assert.equal(listGenerationEndpoints()[0].asynchronous, true);
  assert.equal((await executeGenerationCall(call, { workspacePath: 'D:/synthetic' })).success, false);
  assert.equal(requests.length, 0); assert.equal(files.size, 0);
});

await check('一次创建+同源GET直到成功，真实字节经原有清单路径落盘', async () => {
  reset(); let gets = 0;
  respond = (_url, init) => init?.method === 'POST' ? Response.json({ job: { id: 'task-123' } })
    : ++gets === 1 ? Response.json({ state: 'running' }) : success();
  const result = await execute(); assert.equal(result.success, true);
  assert.deepEqual(requests.map(request => request.init?.method), ['POST', 'GET', 'GET']);
  assert.deepEqual(requests.slice(1).map(request => request.url), Array(2).fill('https://video.example.test/v1/tasks/task-123'));
  assert.ok(requests.every(request => request.init?.redirect === 'error'));
  assert.ok(requests.every(request => new Headers(request.init?.headers).get('authorization') === 'Bearer synthetic-video-key'));
  assert.deepEqual(files.get(call.arguments.path), mp4);
  assert.ok(nativeCalls.some(entry => entry.command === 'write_generated_video' && entry.args.path === call.arguments.path));
  assert.ok(!nativeCalls.some(entry => entry.command === 'write_binary_file' && entry.args.path === call.arguments.path));
  const manifest = JSON.parse(files.get(`${call.arguments.path}.generation.json`)!.toString());
  assert.equal(manifest.items[0].status, 'done'); assert.match(manifest.notice, /不等于取消供应商任务/);
  assert.equal(result.result?.artifact?.bytes, mp4.length);
  assert.equal(listGenerationUsage().at(-1)?.costBasis, 'configured-estimate');
});

await check('URL产物按白名单无鉴权下载，不继承轮询凭据', async () => {
  reset(); const configured: GenerationEndpoint = { ...endpoint, downloadHosts: ['cdn.example.test'], custom: {
    ...endpoint.custom!, auth: 'x-api-key', output: { encoding: 'url', field: 'result.url' },
  } }; saveGenerationEndpoints([configured]);
  respond = (url, init) => init?.method === 'POST' ? Response.json({ job: { id: 'task_abc' } })
    : url.includes('/tasks/') ? Response.json({ state: 'succeeded', result: { url: 'https://cdn.example.test/video.mp4' } })
      : new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
  const result = await execute(); assert.ok(result.success);
  assert.equal(new Headers(requests[1].init?.headers).get('x-api-key'), 'synthetic-video-key');
  assert.equal(new Headers(requests[2].init?.headers).get('x-api-key'), null);
  assert.equal(new Headers(requests[2].init?.headers).get('authorization'), null);
  assert.equal(requests[2].init?.credentials, 'omit');
  assert.equal(requests.filter(request => request.init?.method === 'POST').length, 1);
});

await check('创建响应ID必须有界安全值，拒绝URL/路径注入且不重放POST', async () => {
  for (const id of [null, 5, '', '../private', 'https://outside.example.test/job', 'task?key=secret', 'a'.repeat(129), 'x%2Fy']) {
    reset(); respond = () => Response.json({ job: { id } });
    const result = await execute(); assert.ok(!result.success);
    assert.equal(requests.length, 1); assert.ok(!files.has(call.arguments.path));
    assert.equal(result.result?.failed[0].charged, 'possible');
    assert.match(result.result?.failed[0].error || '', /任务ID无效/);
  }
});

await check('创建响应HTTP/JSON/大小异常不泄露正文，记录可能计费', async () => {
  for (const response of [() => new Response('secret-body', { status: 500 }), () => new Response('secret-body'),
    () => new Response(new Uint8Array([0xff])), () => new Response('small', { headers: { 'content-length': String(1024 * 1024 + 1) } })]) {
    reset(); respond = response;
    const result = await execute(); assert.ok(!result.success); assert.equal(requests.length, 1);
    assert.ok(!JSON.stringify(result).includes('secret-body')); assert.equal(result.result?.failed[0].charged, 'possible');
    assert.ok(!files.has(call.arguments.path));
  }
});

await check('失败、未知状态、坏JSON、空产物或429不会伪造成功或自动重试', async () => {
  for (const response of [() => Response.json({ state: 'failed' }), () => Response.json({ state: 'cancelled' }),
    () => Response.json({ state: 'undeclared' }), () => Response.json({ state: null }), () => Response.json({}),
    () => Response.json({ state: 'succeeded' }), () => new Response('secret-body'),
    () => new Response('secret-body', { status: 429 })]) {
    reset(); respond = (_url, init) => init?.method === 'POST' ? Response.json({ job: { id: 'task-123' } }) : response();
    const result = await execute(); assert.ok(!result.success); assert.equal(requests.length, 2);
    assert.ok(!files.has(call.arguments.path)); assert.ok(!JSON.stringify(result).includes('secret-body'));
    assert.match(result.result?.failed[0].error || '', /远端任务ID task-123/);
    assert.match(result.result?.failed[0].error || '', /未重复创建/);
  }
});

await check('达到次数上限停止；不会再创建新任务，保留ID与未知费用提示', async () => {
  reset(); saveGenerationEndpoints([{ ...endpoint, custom: { ...endpoint.custom!, polling: { ...polling, maxPolls: 1 } } }]);
  respond = (_url, init) => init?.method === 'POST' ? Response.json({ job: { id: 'task-123' } }) : Response.json({ state: 'queued' });
  const result = await execute(); assert.ok(!result.success); assert.equal(requests.length, 2);
  assert.match(result.result?.failed[0].error || '', /轮询次数上限.*本地停止不代表/);
  assert.equal(listGenerationUsage().at(-1)?.charged, 'possible');
});

await check('取消等待会清除定时器；不发后续GET或远端取消请求', async () => {
  reset(); const controller = new AbortController();
  respond = (_url, init) => {
    if (init?.method === 'POST') return Response.json({ job: { id: 'task-123' } });
    setTimeout(() => controller.abort(), 20); return Response.json({ state: 'running' });
  };
  await assert.rejects(() => generateVideoBytes(prepared, 'synthetic-video-key', controller.signal), /本地等待已取消.*未发送远端取消请求/);
  assert.deepEqual(requests.map(request => request.init?.method), ['POST', 'GET']);
  reset(); const stopped = new AbortController(); stopped.abort();
  await assert.rejects(() => generateVideoBytes(prepared, 'synthetic-video-key', stopped.signal), /abort/i);
  assert.equal(requests.length, 0);
});

await check('轮询异常不支持继续猜测；接口错误和非Error拒绝均可见', async () => {
  reset(); respond = () => { throw new Error('synthetic transport failure'); };
  await assert.rejects(() => pollGeneratedVideo(Response.json({ job: { id: 'job-1' } }), endpoint, 'key', new AbortController().signal), /transport failure.*未重复创建/);
  reset(); respond = () => { throw 'synthetic failure'; };
  await assert.rejects(() => pollGeneratedVideo(Response.json({ job: { id: 'job-1' } }), endpoint, 'key', new AbortController().signal), /异步视频轮询失败/);
  assert.equal(requests.length, 1);
});

await check('外联下载仍受公开HTTPS域名约束；同步旧映射不受影响', async () => {
  reset(); saveGenerationEndpoints([{ ...endpoint, custom: { ...endpoint.custom!, output: { encoding: 'url', field: 'url' } } }]);
  respond = (_url, init) => init?.method === 'POST' ? Response.json({ job: { id: 'task-123' } })
    : Response.json({ state: 'succeeded', url: 'https://unexpected.example.test/video' });
  const failed = await execute(); assert.ok(!failed.success); assert.equal(requests.length, 2);
  assert.match(failed.result?.failed[0].error || '', /下载域名未授权/);
  reset(); const synchronous: GenerationEndpoint = { ...endpoint, custom: { ...endpoint.custom!, polling: undefined } };
  saveGenerationEndpoints([synchronous]); respond = success;
  const result = await execute(); assert.ok(result.success); assert.equal(requests.length, 1);
  assert.equal(listGenerationEndpoints()[0].asynchronous, false);
  await assert.rejects(() => generateVideoBytes({ ...prepared, endpoint: { ...endpoint, shape: 'openai-images' } }, 'key', new AbortController().signal), /显式配置/);
});

await flushPersistentKv();
console.log(JSON.stringify({ status: 'passed', count: checks.length,
  evidence: '原生文件与HTTP显式Mock；验证真实生成编排、轮询状态机与权限边界，不是供应商或桌面验收', checks }, null, 2));
