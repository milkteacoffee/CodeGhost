import assert from 'node:assert/strict';
import test from 'node:test';
import { requestGenerationResponse, GENERATION_CONNECT_TIMEOUT_MS, IMAGE_GENERATION_TIMEOUT_MS, generationTimeoutMs } from '../api/generation/request';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args), clearTimeout } });

try {
  await test('图片和编辑独立等待十分钟，其他媒体仍有明确边界', () => {
    assert.equal(generationTimeoutMs('image'), 600_000);
    assert.equal(generationTimeoutMs('image-edit'), 600_000);
    for (const kind of ['video', 'audio-speech', 'audio-sfx', 'audio-transcription'] as const) assert.equal(generationTimeoutMs(kind), 120_000);
  });
  await test('超过旧两分钟边界仍只发一次请求，并能接收图片响应', async context => {
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let requests = 0;
    globalThis.fetch = async () => { requests++; return new Promise(resolve => setTimeout(() => resolve(new Response('{"data":[{"b64_json":"fixture"}]}')), 180_000)); };
    const pending = requestGenerationResponse('https://fixture.invalid/v1/images/generations', { method: 'POST' }, 'image');
    await flush(); context.mock.timers.tick(120_001); await flush();
    assert.equal(requests, 1);
    context.mock.timers.tick(60_000);
    assert.equal((await (await pending).json()).data[0].b64_json, 'fixture');
    assert.equal(requests, 1);
    context.mock.timers.tick(IMAGE_GENERATION_TIMEOUT_MS);
  });
  await test('响应头之后正文卡住仍按同一整体时限终止且不重试', async context => {
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let requests = 0; let cancelled = 0;
    globalThis.fetch = async () => { requests++; return new Response(new ReadableStream({ cancel() { cancelled++; } })); };
    const response = await requestGenerationResponse('https://fixture.invalid/generate', {}, 'image');
    const failure = assert.rejects(response.text(), /GENERATION_TIMEOUT.*10分钟/);
    context.mock.timers.tick(IMAGE_GENERATION_TIMEOUT_MS + 1);
    await failure; await flush();
    assert.equal(requests, 1); assert.equal(cancelled, 1);
  });
  await test('头部未返回时超时立即结束，晚到响应丢弃且不留下正文', async context => {
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let deliver: (response: Response) => void = () => {};
    let cancelled = 0; let started = false;
    globalThis.fetch = () => new Promise(resolve => { started = true; deliver = resolve; });
    const failure = assert.rejects(requestGenerationResponse('https://fixture.invalid/generate', {}, 'image'), /GENERATION_TIMEOUT/);
    await flush(); assert.equal(started, true);
    context.mock.timers.tick(IMAGE_GENERATION_TIMEOUT_MS + 1); await failure;
    deliver(new Response(new ReadableStream({ cancel() { cancelled++; } })));
    await flush(); assert.equal(cancelled, 1);
  });
  await test('用户取消在响应头前后均生效，不冒充供应商超时', async () => {
    for (const stage of ['headers', 'body']) {
      const controller = new AbortController();
      globalThis.fetch = stage === 'headers' ? () => new Promise(() => {})
        : async () => new Response(new ReadableStream());
      const pending = requestGenerationResponse('https://fixture.invalid/generate', { signal: controller.signal }, 'image');
      const failure = stage === 'headers' ? assert.rejects(pending, { name: 'AbortError' })
        : assert.rejects((await pending).text(), { name: 'AbortError' });
      controller.abort(); await failure;
    }
  });
  await test('桌面真实HTTP插件桥使用独立连接时限，不在两分钟切换或重放', async context => {
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let requests = 0; let reads = 0;
    Object.assign(window, { __CODEGHOST_TEST__: false, __TAURI_INTERNALS__: {
      async invoke(command: string, args: { clientConfig?: { connectTimeout: number; maxRedirections: number } }) {
        if (command === 'plugin:http|fetch') {
          requests++; assert.equal(args.clientConfig?.connectTimeout, GENERATION_CONNECT_TIMEOUT_MS);
          assert.equal(args.clientConfig?.maxRedirections, 0); return 1;
        }
        if (command === 'plugin:http|fetch_send') return new Promise(resolve => setTimeout(() => resolve({ status: 200, statusText: 'OK', url: 'https://fixture.invalid/generate', headers: [], rid: 2 }), 180_000));
        if (command === 'plugin:http|fetch_read_body') return reads++ === 0 ? [...new TextEncoder().encode('{"ok":true}'), 0] : [1];
        return null;
      },
    } });
    globalThis.fetch = async () => { throw new Error('不得旁路桌面桥'); };
    try {
      const pending = requestGenerationResponse('https://fixture.invalid/generate', { method: 'POST', redirect: 'error' }, 'image');
      await flush(); context.mock.timers.tick(120_001); await flush();
      assert.equal(requests, 1); context.mock.timers.tick(60_000); await flush();
      assert.deepEqual(await (await pending).json(), { ok: true }); assert.equal(requests, 1);
    } finally { Object.assign(window, { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: undefined }); }
  });
  await test('预先取消不发请求，网络失败与HTTP失败保持原状且不重试', async () => {
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('synthetic network failure'); };
    await assert.rejects(requestGenerationResponse('https://fixture.invalid/generate', { signal: AbortSignal.abort() }, 'image'), { name: 'AbortError' });
    assert.equal(requests, 0);
    await assert.rejects(requestGenerationResponse('https://fixture.invalid/generate', {}, 'image'), /synthetic network failure/);
    assert.equal(requests, 1);
    globalThis.fetch = async () => { requests++; return new Response('synthetic rejection', { status: 503, headers: { 'retry-after': '30' } }); };
    const rejected = await requestGenerationResponse('https://fixture.invalid/generate', {}, 'image');
    assert.equal(rejected.status, 503); assert.equal(rejected.headers.get('retry-after'), '30');
    await rejected.body?.cancel(); assert.equal(requests, 2);
    globalThis.fetch = async () => new Response(null, { status: 204 });
    assert.equal((await requestGenerationResponse('https://fixture.invalid/generate', {}, 'image')).body, null);
  });
  await test('正文读取失败保留原始错误，成功结束后取消不会影响已收到的结果', async () => {
    const failure = new Error('synthetic body failure');
    globalThis.fetch = async () => new Response(new ReadableStream({ pull(controller) { controller.error(failure); } }));
    await assert.rejects((await requestGenerationResponse('https://fixture.invalid/generate', {}, 'image')).text(), failure);
    const controller = new AbortController();
    globalThis.fetch = async () => new Response('complete');
    const response = await requestGenerationResponse('https://fixture.invalid/generate', { signal: controller.signal }, 'image');
    assert.equal(await response.text(), 'complete'); controller.abort();
    await flush();
  });
} finally { globalThis.fetch = originalFetch; Object.assign(globalThis, { window: originalWindow }); }
