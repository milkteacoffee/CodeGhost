import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { approveGenerationPlan, executeGenerationCall, prepareGenerationCall } from '../api/generation/pipeline';
import { generateAudioBytes } from '../api/generation/audio';
import { generateVideoBytes } from '../api/generation/video';
import { generationVideoMapping, validateGenerationPolling } from '../api/generation/polling';
import { GENERATION_PRESETS, generationHealthKey, listGenerationEndpoints,
  saveGenerationEndpoints, validateGenerationEndpoint } from '../api/generation/registry';
import type { GenerationEndpoint, PreparedGenerationItem } from '../api/generation/types';
import { listGenerationUsage } from '../api/generation/usage';
import { clearEndpointHealth, getEndpointHealth } from '../api/providerHealth';
import { flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { USAGE_BUDGET_KEY } from '../api/usageBudget';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { GENERATION_TOOL_DEFINITIONS } from '../api/generation/schemas';

const checks: string[] = [];
const check = async (name: string, run: () => void | Promise<void>) => { await run(); checks.push(name); };
const preset = (id: string): GenerationEndpoint => ({ ...GENERATION_PRESETS.find(item => item.id === id)!,
  id: `fixture-${id}`, baseUrl: 'https://qwen.example.test', downloadHosts: ['cdn.example.test'], enabled: true });
const speech = preset('qwen-speech');
const video = preset('qwen-video');
const speechCall = { name: 'generate_audio', arguments: { mode: 'speech', path: 'assets/voice.wav', prompt: '你好，世界' } };
const videoCall = { name: 'generate_video', arguments: { path: 'assets/clip.mp4', prompt: '离线协议夹具', seconds: 5, size: '1280x720' } };
const wav = Buffer.alloc(46); wav.write('RIFF'); wav.writeUInt32LE(38, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2, 40);
const mp4 = Buffer.alloc(24); mp4.writeUInt32BE(24); mp4.write('ftypisom', 4);
const requests: Array<{ url: string; init?: RequestInit }> = [];
const credentials: string[] = [];
const files = new Map<string, Buffer>();
const storage = new Map<string, string>();
let respond: (url: string, init?: RequestInit) => Response | Promise<Response>;
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, setTimeout, clearTimeout, dispatchEvent: () => true, __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === 'get_api_key') {
        const id = String(args.providerId); assert.match(id, /^gen::fixture-qwen-(speech|video)$/);
        credentials.push(id); return 'synthetic-generation-key';
      }
      if (command === 'path_exists') return { success: true, data: files.has(String(args.path)) };
      if (command === 'write_binary_file') {
        assert.equal(args.workspacePath, 'D:/synthetic'); assert.equal(args.createOnly, true);
        assert.ok(!files.has(String(args.path))); const bytes = Buffer.from(String(args.contentBase64), 'base64');
        files.set(String(args.path), bytes); const sha256 = createHash('sha256').update(bytes).digest('hex');
        return { success: true, data: { path: args.path, bytes: bytes.length, sha256, fingerprint: `sha256:${sha256}` } };
      }
      if (command === 'write_generated_video') {
        assert.equal(args.workspacePath, 'D:/synthetic');
        assert.ok(!files.has(String(args.path)));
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
const reset = (endpoint: GenerationEndpoint = speech) => {
  requests.length = 0; credentials.length = 0; files.clear();
  clearEndpointHealth(generationHealthKey(endpoint.id)); saveGenerationEndpoints([endpoint]);
  respond = (url, init) => new URL(url).hostname === 'cdn.example.test' ? new Response(endpoint.kind === 'video' ? mp4 : wav)
    : endpoint.kind !== 'video' ? Response.json({ output: { audio: { url: 'https://cdn.example.test/voice.wav' } } })
      : init?.method === 'POST' ? Response.json({ output: { task_id: 'task-123', task_status: 'PENDING' } })
        : Response.json({ output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.example.test/clip.mp4' } });
};
const execute = (call = speechCall as { name: string; arguments: Record<string, unknown> }) =>
  executeGenerationCall(call, { workspacePath: 'D:/synthetic', approval: approveGenerationPlan(prepareGenerationCall(call)) });

await check('预算拒绝生成不请求、不标记计费、不冷却端点', async () => {
  reset();
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
  try {
    const result = await execute();
    assert.equal(result.success, false);
    assert.equal(requests.length, 0);
    assert.equal(files.size, 0);
    assert.equal(listGenerationUsage().at(-1)?.charged, 'not-requested');
    assert.notEqual(getEndpointHealth(generationHealthKey(speech.id)).status, 'open');
    assert.match(JSON.stringify(result), /预算已达上限/);
  } finally { persistentStorage.setItem(USAGE_BUDGET_KEY, '{}'); }
});

await check('内置端点默认关闭未验证，不复用文本凭据，不混用语音/音效/视频', () => {
  const definition = GENERATION_TOOL_DEFINITIONS.find(item => item.name === 'generate_video')!;
  assert.match(definition.description, /显式自定义异步轮询.*百炼wan2.6-t2v/);
  assert.ok(!definition.description.includes('不支持异步'));
  for (const id of ['qwen-speech', 'qwen-video']) {
    const configured = GENERATION_PRESETS.find(item => item.id === id)!;
    assert.equal(configured.enabled, false); assert.equal(configured.verified, false); assert.equal(configured.providerId, undefined);
    assert.equal(validateGenerationEndpoint(configured).shape, configured.shape);
  }
  for (const [endpoint, kind] of [[speech, 'audio-sfx'], [speech, 'image'], [video, 'image'], [video, 'audio-speech']] as const) {
    assert.throws(() => validateGenerationEndpoint({ ...endpoint, kind }));
  }
  const custom = { route: '/override', auth: 'bearer' as const, body: {}, output: { encoding: 'binary' as const } };
  for (const endpoint of [speech, video]) assert.throws(() => validateGenerationEndpoint({ ...endpoint, custom }), /不能覆盖/);
});

await check('语音按官方REST字段单次POST，HTTPS产物不携带密钥', async () => {
  reset(); const plan = prepareGenerationCall(speechCall);
  assert.match(plan.summary, /Cherry.*WAV.*HTTP.*仍可能计费/);
  const result = await execute(); assert.equal(result.success, true);
  assert.deepEqual(requests.map(request => request.init?.method), ['POST', 'GET']);
  assert.equal(requests[0].url, 'https://qwen.example.test/api/v1/services/aigc/multimodal-generation/generation');
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    model: 'qwen3-tts-flash', input: { text: '你好，世界', voice: 'Cherry', language_type: 'Auto' },
  });
  assert.equal(new Headers(requests[0].init?.headers).get('x-dashscope-async'), null);
  assert.equal(new Headers(requests[0].init?.headers).get('authorization'), 'Bearer synthetic-generation-key');
  assert.equal(requests[1].init?.headers, undefined); assert.equal(requests[1].init?.credentials, 'omit');
  assert.ok(requests.every(request => request.init?.redirect === 'error'));
  assert.deepEqual(files.get(speechCall.arguments.path), wav); assert.equal(result.result?.artifact?.mime, 'audio/wav');
  assert.deepEqual(credentials, ['gen::fixture-qwen-speech']);
});

await check('语音600字符边界、明确音色、型号与WAV输出在付费前校验', async () => {
  reset({ ...speech, limits: { voices: ['Cherry', 'Serena'] } });
  assert.equal(prepareGenerationCall({ ...speechCall, arguments: { ...speechCall.arguments, prompt: '你'.repeat(600), voice: 'Serena' } }).items[0].request.voice, 'Serena');
  for (const patch of [{ prompt: '你'.repeat(601) }, { path: 'voice.mp3' }, { voice: 'unknown' }, { seconds: 2 }]) {
    assert.throws(() => prepareGenerationCall({ ...speechCall, arguments: { ...speechCall.arguments, ...patch } }));
  }
  reset({ ...speech, models: ['cosyvoice-v3'] }); assert.throws(() => prepareGenerationCall(speechCall), /非|不冒充/);
  reset({ ...speech, limits: undefined }); assert.throws(() => prepareGenerationCall(speechCall), /配置音色/);
  assert.equal(requests.length, 0); assert.equal(files.size, 0);
  const item: PreparedGenerationItem = { endpoint: speech, kind: 'audio-sfx', request: { path: 'voice.wav', prompt: 'sound' } };
  await assert.rejects(() => generateAudioBytes(item, 'key', new AbortController().signal), /语音不能代替音效/);
});

await check('HTTP和未授权下载域名不升级、不跟随、不落伪造音频', async () => {
  for (const url of ['http://cdn.example.test/voice.wav?signature=synthetic', 'https://outside.example.test/voice.wav',
    'https://127.0.0.1/voice.wav', 'https://name:secret@cdn.example.test/voice.wav']) {
    reset(); respond = () => Response.json({ output: { audio: { url } } });
    const result = await execute(); assert.equal(result.success, false); assert.equal(requests.length, 1);
    assert.equal(files.has(speechCall.arguments.path), false); assert.equal(result.result?.failed[0].charged, 'possible');
  }
});

await check('语音业务错误、坏JSON、错误字节不被当作成功且不泄露正文', async () => {
  for (const response of [() => Response.json({ code: 'InvalidApiKey', message: 'private-body' }),
    () => new Response('private-body'), () => new Response('private-body', { status: 403 })]) {
    reset(); respond = response; const result = await execute(); assert.equal(result.success, false);
    assert.equal(requests.length, 1); assert.ok(!JSON.stringify(result).includes('private-body'));
    assert.ok(!files.has(speechCall.arguments.path));
  }
  reset(); const normal = respond; respond = (url, init) => new URL(url).hostname === 'cdn.example.test'
    ? new Response('not-wav') : normal(url, init);
  assert.equal((await execute()).success, false); assert.ok(!files.has(speechCall.arguments.path));
});

await check('视频审批冻结精确尺寸时长与有界轮询，未审批不联网', async () => {
  reset(video); const plan = prepareGenerationCall(videoCall);
  assert.match(plan.summary, /GET最多9次.*15000毫秒.*180秒/);
  assert.match(plan.summary, /wan2\.6-t2v，1280x720，5秒/); assert.match(plan.summary, /取消仅停止本地等待/);
  assert.throws(() => { plan.items[0].request.seconds = 15; }, TypeError);
  assert.equal(listGenerationEndpoints()[0].asynchronous, true);
  assert.equal(validateGenerationPolling(generationVideoMapping(video)!.polling!).maxPolls, 9);
  assert.equal((await executeGenerationCall(videoCall, { workspacePath: 'D:/synthetic' })).success, false);
  assert.equal(requests.length, 0); assert.equal(files.size, 0);
});

await check('视频不猜测计费默认值或其它万相模型，拒绝不支持参数', () => {
  reset(video);
  for (const patch of [{ seconds: undefined }, { seconds: 1 }, { seconds: 16 }, { seconds: 2.5 },
    { size: undefined }, { size: '720P' }, { path: 'clip.webm' }, { voice: 'Cherry' }, { mode: 'speech' },
    { transparent: true }, { reference_path: 'input.png' }]) {
    assert.throws(() => prepareGenerationCall({ ...videoCall, arguments: { ...videoCall.arguments, ...patch } }));
  }
  for (const seconds of [2, 15]) assert.equal(prepareGenerationCall({ ...videoCall, arguments: { ...videoCall.arguments, seconds } }).items[0].request.seconds, seconds);
  reset({ ...video, models: ['wan2.7-t2v'] }); assert.throws(() => prepareGenerationCall(videoCall), /不猜测其它/);
  reset({ ...video, limits: { ...video.limits, sizes: ['640x480'] } });
  assert.throws(() => prepareGenerationCall({ ...videoCall, arguments: { ...videoCall.arguments, size: '640x480' } }), /720P或1080P/);
  assert.equal(requests.length, 0); assert.equal(files.size, 0);
});

await check('百炼视频一次异步创建与同源GET，下载不传播鉴权或异步头', async () => {
  reset(video); const result = await execute(videoCall); assert.equal(result.success, true);
  assert.deepEqual(requests.map(request => request.init?.method), ['POST', 'GET', 'GET']);
  assert.equal(new Headers(requests[0].init?.headers).get('x-dashscope-async'), 'enable');
  assert.equal(requests[0].url, 'https://qwen.example.test/api/v1/services/aigc/video-generation/video-synthesis');
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), { model: 'wan2.6-t2v', input: { prompt: videoCall.arguments.prompt },
    parameters: { size: '1280*720', duration: 5, prompt_extend: false, watermark: true } });
  assert.equal(requests[1].url, 'https://qwen.example.test/api/v1/tasks/task-123');
  assert.equal(new Headers(requests[1].init?.headers).get('authorization'), 'Bearer synthetic-generation-key');
  assert.equal(new Headers(requests[1].init?.headers).get('x-dashscope-async'), null);
  assert.equal(requests[2].init?.headers, undefined); assert.equal(requests[2].init?.credentials, 'omit');
  assert.deepEqual(files.get(videoCall.arguments.path), mp4); assert.equal(result.result?.artifact?.mime, 'video/mp4');
  assert.deepEqual(credentials, ['gen::fixture-qwen-video']);
});

await check('供应商失败/取消/过期/未知状态均保留ID、不重新创建', async () => {
  for (const status of ['FAILED', 'CANCELED', 'UNKNOWN', 'succeeded', null]) {
    reset(video); const normal = respond;
    respond = (url, init) => init?.method === 'POST' ? normal(url, init) : Response.json({ output: { task_status: status } });
    const result = await execute(videoCall); assert.equal(result.success, false); assert.equal(requests.length, 2);
    assert.match(result.result?.failed[0].error || '', /task-123.*未重复创建/);
    assert.ok(!files.has(videoCall.arguments.path)); assert.equal(listGenerationUsage().at(-1)?.charged, 'possible');
  }
});

await check('异步任务ID不接受URL；无产物或下载重定向不会自动重试', async () => {
  reset(video); respond = () => Response.json({ output: { task_id: 'https://other.example.test/task' } });
  assert.equal((await execute(videoCall)).success, false); assert.equal(requests.length, 1);
  reset(video); const normal = respond;
  respond = (url, init) => init?.method === 'POST' ? normal(url, init) : Response.json({ output: { task_status: 'SUCCEEDED' } });
  assert.equal((await execute(videoCall)).success, false); assert.equal(requests.length, 2);
  reset(video); const download = respond; respond = (url, init) => new URL(url).hostname === 'cdn.example.test'
    ? new Response(null, { status: 302, headers: { location: 'https://unapproved.example.test/clip.mp4' } }) : download(url, init);
  assert.equal((await execute(videoCall)).success, false); assert.equal(requests.length, 3);
  assert.ok(!files.has(videoCall.arguments.path));
});

await check('视频取消仅停止本地等待，不发远端取消或第二次POST', async () => {
  reset(video); const controller = new AbortController(); const normal = respond;
  respond = (url, init) => {
    if (init?.method === 'POST') return normal(url, init);
    setTimeout(() => controller.abort(), 20); return Response.json({ output: { task_status: 'RUNNING' } });
  };
  const item = prepareGenerationCall(videoCall).items[0];
  await assert.rejects(() => generateVideoBytes(item, 'synthetic-generation-key', controller.signal), /本地等待已取消.*未发送远端取消请求/);
  assert.deepEqual(requests.map(request => request.init?.method), ['POST', 'GET']);
  reset(video); const stopped = new AbortController(); stopped.abort();
  await assert.rejects(() => generateVideoBytes(item, 'key', stopped.signal), /abort/i); assert.equal(requests.length, 0);
});

await check('视频创建429不重试、不落占位，费用记录不冒充账单', async () => {
  reset({ ...video, pricing: { currency: 'CNY', amount: 0.1, unit: 'second' } });
  assert.equal(prepareGenerationCall(videoCall).items[0].estimatedCost, 0.5);
  respond = () => new Response('private-body', { status: 429 });
  const result = await execute(videoCall); assert.equal(result.success, false); assert.equal(requests.length, 1);
  assert.ok(!files.has(videoCall.arguments.path)); assert.ok(!JSON.stringify(result).includes('private-body'));
  assert.equal(listGenerationUsage().at(-1)?.costBasis, 'configured-estimate');
});

await flushPersistentKv();
console.log(JSON.stringify({ status: 'passed', count: checks.length,
  boundary: 'HTTP与原生文件为显式Mock；仅验证百炼协议、安全预检和编排，不是付费供应商/桌面/正式包验收', checks }, null, 2));
