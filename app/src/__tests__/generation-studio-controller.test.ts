import assert from 'node:assert/strict';
import { createGenerationStudio } from '../api/generation/studioController';
import { initialStudioDraft, readStudioCatalog, studioEndpointDefaults } from '../api/generation/studioDefaults';
import { getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import type { GenerationEndpoint, GenerationResult } from '../api/generation/types';
import type { Message } from '../data/types';
import { persistentStorage } from '../api/persistentKv';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const image: GenerationEndpoint = { id: 'fixture-image', label: '合成图片', kind: 'image', shape: 'openai-images',
  baseUrl: 'https://generation.example.test/v1', models: ['fixture-model', 'fixture-alt'], enabled: true, verified: false,
  limits: { sizes: ['1024x1024'] } };
const speech: GenerationEndpoint = { ...image, id: 'fixture-speech', kind: 'audio-speech', shape: 'openai-speech',
  limits: { voices: ['alloy', 'nova'] } };
const video: GenerationEndpoint = { ...image, id: 'fixture-video', kind: 'video', shape: 'qwen-video',
  models: ['wan2.6-t2v'], limits: { sizes: ['1280x720'], maxSeconds: 15 } };
const success: GenerationResult = { success: true, result: { succeeded: [], failed: [], summary: '合成结果', notice: '' } };
const launch = { workspacePath: 'D:/synthetic', prompt: '合成素材描述', sessionId: 'original-session', mode: 'work' as const };
const checks: string[] = [];
async function check(name: string, run: () => void | Promise<void>) { await run(); checks.push(name); }
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}
function reset(endpoints = [image]) { saveGenerationEndpoints(endpoints); }

await check('单服务默认模型、参数及独立文件名，无需用户填路径，准备前不执行', async () => {
  reset(); let calls = 0;
  const controller = createGenerationStudio(launch, { execute: async () => { calls++; return success; } });
  assert.equal(controller.getSnapshot().input.model, image.models[0]);
  assert.equal(controller.getSnapshot().input.size, '1024x1024');
  assert.match(controller.getSnapshot().input.path, /^assets\/generated-.+\.png$/);
  await controller.generate(); assert.equal(calls, 0);
  controller.prepare(); const first = controller.getSnapshot().input.path;
  assert.match(controller.getSnapshot().review!.plan.summary, /费用未知|项费用未知/);
  assert.equal(calls, 0); controller.revise(); controller.prepare();
  assert.notEqual(controller.getSnapshot().input.path, first);
  await controller.generate(); await controller.generate(); assert.equal(calls, 1);
  assert.equal(controller.getSnapshot().outcomes.length, 1); controller.dispose();
});
await check('同类多个服务或密钥分组不静默选择，显式选择后复用默认模型', () => {
  reset([image, { ...image, id: 'fixture-other-key', providerId: 'fixture-group' }]);
  const controller = createGenerationStudio(launch);
  assert.equal(controller.getSnapshot().input.endpointId, '');
  controller.prepare(); assert.match(controller.getSnapshot().error, /生成端点/);
  controller.selectEndpoint('fixture-other-key');
  assert.equal(controller.getSnapshot().input.endpointId, 'fixture-other-key');
  controller.prepare(); assert.equal(controller.getSnapshot().review!.plan.items[0].endpoint.providerId, 'fixture-group');
  controller.dispose();
});
await check('语音、视频默认参数来自已声明能力；图片协议不传不支持的尺寸', () => {
  assert.equal(studioEndpointDefaults(speech).voice, 'alloy');
  assert.equal(studioEndpointDefaults(video).seconds, 5);
  assert.equal(studioEndpointDefaults({ ...video, limits: { ...video.limits, maxSeconds: 3 } }).seconds, 3);
  assert.equal(studioEndpointDefaults({ ...video, limits: { ...video.limits, maxSeconds: 1 } }).seconds, undefined);
  assert.equal(studioEndpointDefaults({ ...image, shape: 'gemini-content-image' }).size, '');
  assert.equal(studioEndpointDefaults({ ...image, shape: 'gemini-image' }).size, '');
  assert.equal(studioEndpointDefaults({ ...image, shape: 'openrouter-image' }).size, '');
  assert.equal(studioEndpointDefaults({ ...video, shape: 'custom', limits: { maxSeconds: 2.5 } }).seconds, 2.5);
  assert.equal(studioEndpointDefaults({ ...video, limits: undefined }).seconds, undefined);
  assert.equal(studioEndpointDefaults({ ...image, models: [], limits: undefined }).model, '');
  reset([image, speech, video]);
  const controller = createGenerationStudio(launch);
  controller.selectKind('video'); controller.prepare();
  assert.equal(controller.getSnapshot().review!.plan.items[0].request.seconds, 5);
  controller.revise(); controller.selectKind('audio-speech'); controller.prepare();
  assert.equal(controller.getSnapshot().review!.plan.items[0].request.voice, 'alloy');
  controller.dispose();
});
await check('类型切换保留描述和目录；点击当前类型不重置模型；缺配置不伪造服务', () => {
  reset([image, speech]); const controller = createGenerationStudio(launch);
  controller.change({ model: image.models[1] }); controller.selectKind('image');
  assert.equal(controller.getSnapshot().input.model, image.models[1]);
  controller.selectKind('audio-speech'); assert.equal(controller.getSnapshot().input.prompt, launch.prompt);
  assert.equal(controller.getSnapshot().input.workspacePath, launch.workspacePath);
  controller.selectKind('video'); assert.equal(controller.getSnapshot().input.endpointId, '');
  controller.prepare(); assert.match(controller.getSnapshot().error, /生成端点/);
  controller.dispose();
});
await check('自定义文件名可保留，恢复自动命名后每次确认创建新路径', () => {
  reset(); const controller = createGenerationStudio(launch);
  controller.change({ path: 'assets/chosen.png' }); controller.prepare();
  assert.equal(controller.getSnapshot().review!.call.arguments.path, 'assets/chosen.png');
  controller.revise(); controller.useAutomaticPath(); controller.prepare();
  assert.notEqual(controller.getSnapshot().input.path, 'assets/chosen.png');
  controller.revise(); controller.change({ path: '../escape.png' }); controller.prepare();
  assert.equal(controller.getSnapshot().review, undefined); assert.ok(controller.getSnapshot().error);
  controller.change({ model: 'unknown-model' }); controller.prepare(); assert.ok(controller.getSnapshot().error);
  controller.dispose();
});
await check('取消目录、授权失败、重复点击及迟到选择均受保护', async () => {
  reset(); const pending = deferred<string | null>(); let picks = 0;
  const controller = createGenerationStudio({ ...launch, workspacePath: '' }, {
    pickWorkspace: () => { picks++; return pending.promise; },
  });
  controller.prepare(); assert.match(controller.getSnapshot().error, /保存目录/);
  const picking = controller.chooseWorkspace(); await controller.chooseWorkspace();
  assert.equal(picks, 1); pending.resolve(null); await picking;
  assert.equal(controller.getSnapshot().input.workspacePath, ''); controller.dispose();
  const denied = createGenerationStudio(launch, { pickWorkspace: async () => { throw new Error('fixture denied'); } });
  await denied.chooseWorkspace(); assert.match(denied.getSnapshot().error, /授权失败/); denied.dispose();
  const late = deferred<string | null>();
  const closing = createGenerationStudio(launch, { pickWorkspace: () => late.promise });
  const choosing = closing.chooseWorkspace(); closing.dispose(); late.resolve('D:/late'); await choosing;
  assert.equal(closing.getSnapshot().input.workspacePath, launch.workspacePath);
});
await check('费用确认后修改输入或服务配置会失效，禁用服务不会自动换组', () => {
  reset(); const controller = createGenerationStudio(launch);
  controller.prepare(); const unchangedReview = controller.getSnapshot().review;
  controller.refresh(); assert.equal(controller.getSnapshot().review, unchangedReview);
  assert.equal(controller.getSnapshot().notice, '');
  controller.prepare(); controller.change({ prompt: '新描述' }); assert.equal(controller.getSnapshot().review, undefined);
  controller.prepare(); reset([{ ...image, enabled: false }, { ...image, id: 'fixture-other-key' }]); controller.refresh();
  assert.equal(controller.getSnapshot().review, undefined);
  assert.equal(controller.getSnapshot().input.endpointId, image.id);
  controller.prepare(); assert.match(controller.getSnapshot().error, /生成端点/); controller.dispose();
});
await check('运行锁防重复发送和修改；取消传递，不自动重试', async () => {
  reset(); const pending = deferred<GenerationResult>(); let calls = 0; let signal!: AbortSignal;
  const controller = createGenerationStudio(launch, { execute: async (_review, incoming) => {
    calls++; signal = incoming; return pending.promise;
  } });
  controller.prepare(); const generation = controller.generate(); await controller.generate();
  controller.change({ prompt: '不应生效' }); controller.configure(true); controller.selectEndpoint('');
  assert.equal(controller.getSnapshot().input.prompt, launch.prompt);
  assert.equal(controller.getSnapshot().configuring, false); assert.equal(calls, 1);
  controller.cancel(); assert.equal(signal.aborted, true);
  pending.resolve({ success: false, error: '取消后可能计费' }); await generation;
  assert.equal(controller.getSnapshot().outcomes.length, 1); assert.equal(calls, 1); controller.dispose();
});
await check('执行异常和回写失败保留结果，不把失败伪装成功或重复请求', async () => {
  reset(); let calls = 0;
  const controller = createGenerationStudio(launch, { execute: async () => { calls++; throw new Error('fixture'); } });
  controller.prepare(); await controller.generate(); assert.equal(calls, 1);
  assert.match(controller.getSnapshot().outcomes[0].result.error!, /不会自动重试/); controller.dispose();
  const failedMessage = createGenerationStudio(launch, { execute: async () => success,
    onComplete: () => { throw new Error('fixture message'); } });
  failedMessage.prepare(); await failedMessage.generate();
  assert.equal(failedMessage.getSnapshot().outcomes[0].result.success, true);
  assert.match(failedMessage.getSnapshot().error, /会话记录写入失败/); failedMessage.dispose();
});
await check('新入口不覆盖草稿，确认切换后绑定新会话；生成完成仍回写原会话', async () => {
  reset(); const pending = deferred<GenerationResult>(); const messages: Array<{ message: Message; sessionId?: string }> = [];
  const controller = createGenerationStudio(launch, { execute: () => pending.promise,
    onComplete: (message, origin) => messages.push({ message, sessionId: origin.sessionId }) });
  controller.offerLaunch({ ...launch, prompt: '第二条', sessionId: 'second-session' });
  assert.equal(controller.getSnapshot().input.prompt, launch.prompt);
  controller.resolveLaunch(false); assert.equal(controller.getSnapshot().pendingLaunch, undefined);
  controller.prepare(); const generating = controller.generate();
  controller.offerLaunch({ ...launch, prompt: '第二条', sessionId: 'second-session' }); controller.resolveLaunch(true);
  assert.equal(controller.getSnapshot().origin.sessionId, launch.sessionId);
  pending.resolve(success); await generating; assert.equal(messages[0].sessionId, launch.sessionId);
  controller.resolveLaunch(true); assert.equal(controller.getSnapshot().input.prompt, '第二条');
  assert.equal(controller.getSnapshot().origin.sessionId, 'second-session');
  assert.equal(controller.getSnapshot().outcomes.length, 1); controller.dispose();
});
await check('空草稿可接受新入口；销毁仅取消本地等待，迟到回执不再改状态或会话', async () => {
  reset(); const pending = deferred<GenerationResult>(); let signal!: AbortSignal; let messages = 0;
  const controller = createGenerationStudio({ ...launch, prompt: '' }, { execute: async (_review, incoming) => {
    signal = incoming; return pending.promise;
  }, onComplete: () => { messages++; } });
  controller.offerLaunch({ ...launch, prompt: '新入口' }); assert.equal(controller.getSnapshot().input.prompt, '新入口');
  let notifications = 0; const unsubscribe = controller.subscribe(() => { notifications++; });
  controller.prepare(); const generating = controller.generate(); unsubscribe(); const before = notifications;
  controller.dispose(); assert.equal(signal.aborted, true); pending.resolve(success); await generating;
  assert.equal(controller.getSnapshot().outcomes.length, 0); assert.equal(messages, 0); assert.equal(notifications, before);
});
await check('空目录和损坏配置不创建替代服务；保存后的已启用服务才进入生成', () => {
  reset([]); const controller = createGenerationStudio(launch);
  assert.equal(controller.getSnapshot().catalog.endpoints.length, 0); controller.configure(true);
  controller.prepare(); assert.equal(controller.getSnapshot().review, undefined);
  reset(); controller.saved(image); assert.equal(controller.getSnapshot().configuring, false);
  assert.equal(controller.getSnapshot().input.endpointId, image.id);
  reset([{ ...image, enabled: false }]); controller.saved({ ...image, enabled: false });
  assert.equal(controller.getSnapshot().input.endpointId, ''); assert.match(controller.getSnapshot().notice, /尚未启用/);
  controller.dispose();
  const empty = initialStudioDraft(launch, { saved: [], endpoints: [], error: '损坏配置' });
  assert.equal(empty.input.endpointId, ''); assert.equal(empty.configuring, false);
  assert.equal(readStudioCatalog().saved.length, getGenerationEndpoints().length);
});
await check('图片入口严格匹配供应商与模型，损坏目录可恢复，更新回调不改变原会话', async () => {
  const linked = { ...image, providerId: 'openai' };
  reset([linked]);
  const targeted = initialStudioDraft({ ...launch, initialTarget: { providerId: 'openai', model: image.models[1] } }, readStudioCatalog());
  assert.equal(targeted.input.endpointId, image.id); assert.equal(targeted.input.model, image.models[1]);
  assert.equal(targeted.configuring, false);
  const unlinked = initialStudioDraft({ initialTarget: { providerId: 'openai', model: 'gpt-image-1' } }, readStudioCatalog());
  assert.equal(unlinked.input.endpointId, ''); assert.equal(unlinked.input.prompt, '');
  assert.equal(unlinked.input.workspacePath, ''); assert.equal(unlinked.configuring, true);
  assert.equal(unlinked.configuration?.enabled, false);
  persistentStorage.setItem('codeghost.generation-endpoints.v1', 'invalid');
  const corrupted = readStudioCatalog(); assert.match(corrupted.error, /配置损坏/);
  assert.deepEqual(corrupted.saved, []); assert.deepEqual(corrupted.endpoints, []);
  reset(); let originalCalls = 0; const messages: string[] = [];
  const controller = createGenerationStudio(launch, { execute: async () => success, onComplete: () => { originalCalls++; } });
  controller.setOnComplete((_message, origin) => { messages.push(origin.sessionId!); });
  controller.prepare(); await controller.generate();
  assert.equal(originalCalls, 0); assert.deepEqual(messages, [launch.sessionId]); controller.dispose();
});
await check('视图立即重挂不会错误销毁，真正卸载后停止更新和本地等待', async () => {
  reset(); const pending = deferred<GenerationResult>(); let signal!: AbortSignal;
  const controller = createGenerationStudio(launch, { execute: async (_review, incoming) => { signal = incoming; return pending.promise; } });
  const firstRelease = controller.attachView(); firstRelease(); const finalRelease = controller.attachView();
  await Promise.resolve(); controller.change({ prompt: '重挂后可继续编辑' });
  assert.equal(controller.getSnapshot().input.prompt, '重挂后可继续编辑');
  controller.prepare(); const generating = controller.generate(); finalRelease(); await Promise.resolve();
  assert.equal(signal.aborted, true); pending.resolve(success); await generating;
  assert.equal(controller.getSnapshot().outcomes.length, 0);
});
console.log(JSON.stringify({ status: 'passed', scope: '合成配置和受控执行器，不读取真实凭据或调用上游', checks }, null, 2));
