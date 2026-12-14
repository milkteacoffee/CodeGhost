import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversationGeneration } from '../api/generation/conversation';
import { backgroundWork } from '../api/backgroundWork';
import { saveGenerationEndpoints } from '../api/generation/registry';
import { persistentStorage } from '../api/persistentKv';
import type { Message } from '../data/types';
import type { GenerationEndpoint, GenerationResult } from '../api/generation/types';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const endpoint: GenerationEndpoint = { id: 'conversation-image', label: '合成图片组', kind: 'image', shape: 'openai-images',
  providerId: 'oneapi-image', baseUrl: 'https://generation.example.test/v1', models: ['fixture-image', 'fixture-alt'],
  limits: { sizes: ['1024x1024'] }, enabled: true, verified: false };
const origin = { workspacePath: 'D:/synthetic', prompt: '合成提示词', sessionId: 'new-actual-session', mode: 'work' as const,
  initialTarget: { providerId: 'oneapi-image', model: 'fixture-alt', kind: 'image' as const } };
const source = { key: 'work:draft-7', prompt: '合成提示词' };
const success: GenerationResult = { success: true, result: { summary: '合成生成完成', notice: '', failed: [], succeeded: [{
  path: 'assets/fixture.png', kind: 'image', bytes: 100, sha256: 'a'.repeat(64), mime: 'image/png', endpointId: endpoint.id,
  model: 'fixture-alt', prompt: origin.prompt, costBasis: 'unknown',
}], manifestPath: 'assets/fixture-manifest.json' } };
function reset(endpoints = [endpoint]) { saveGenerationEndpoints(endpoints); }
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

await test('后台管理可取消真实素材执行，取消后等待请求收尾再允许更新', async () => {
  reset();
  const pending = deferred<GenerationResult>();
  let signal: AbortSignal | undefined;
  const controller = createConversationGeneration({ execute: async (_review, requestSignal) => { signal = requestSignal; return pending.promise; } });
  controller.prepare(origin, source, () => {}, () => {});
  const running = controller.generate();
  const work = backgroundWork.getSnapshot().work[0];
  assert.equal(work.kind, 'generation');
  backgroundWork.stop(work.id);
  assert.equal(signal?.aborted, true);
  assert.throws(() => backgroundWork.acquireUpdate(), /还有任务/);
  pending.reject(new Error('合成取消')); await running;
  assert.equal(backgroundWork.getSnapshot().work.length, 0);
});

await test('准备只冻结本次提示词与精确密钥组/型号；新草稿来源与实际会话目标分开', async () => {
  reset(); let requests = 0; let begun = 0;
  const messages: Message[] = [];
  const controller = createConversationGeneration({ execute: async () => { requests++; return success; } });
  await controller.generate(); controller.cancel(); controller.dismiss();
  const launch = structuredClone(origin);
  controller.prepare(launch, source, () => { begun++; }, (message, target, completed) => {
    assert.equal(target.sessionId, origin.sessionId); assert.equal(target.mode, 'work'); assert.equal(completed, true); messages.push(message);
  });
  const pending = controller.getSnapshot()!;
  assert.equal(pending.sourceKey, 'work:draft-7'); assert.equal(pending.origin.sessionId, 'new-actual-session');
  assert.equal(pending.review.plan.items[0].request.model, 'fixture-alt');
  assert.equal(pending.review.plan.items[0].endpoint.providerId, 'oneapi-image');
  assert.equal(pending.review.plan.items[0].request.prompt, '合成提示词');
  assert.match(pending.review.call.arguments.path as string, /^assets\/generated-/);
  launch.sessionId = 'other-session'; assert.equal(pending.origin.sessionId, origin.sessionId);
  assert.equal(requests, 0); assert.equal(begun, 0);
  await controller.generate(); await controller.generate();
  assert.equal(requests, 1); assert.equal(begun, 1); assert.equal(messages.length, 1);
  assert.equal(messages[0].taskWorkspacePath, 'D:/synthetic'); assert.equal(messages[0].artifacts?.length, 1);
  assert.match(messages[0].text!, /合成生成完成\n素材清单/); assert.equal(controller.getSnapshot(), undefined);
});
await test('取消确认不执行，订阅可卸载，重置不会复用旧确认', async () => {
  reset(); let requests = 0; let revisions = 0;
  const controller = createConversationGeneration({ execute: async () => { requests++; return success; } });
  const unsubscribe = controller.subscribe(() => revisions++);
  controller.prepare(origin, source, () => {}, () => {}); assert.ok(revisions > 0);
  const previous = controller.getSnapshot()!.review;
  controller.dismiss(); await controller.generate(); assert.equal(requests, 0);
  unsubscribe(); const after = revisions;
  controller.prepare(origin, source, () => {}, () => {});
  assert.notEqual(controller.getSnapshot()!.review, previous); assert.equal(revisions, after);
});
await test('空提示词、超长内容、空目录、缺协议、精确分组不匹配都失败关闭', () => {
  reset(); const controller = createConversationGeneration();
  for (const [launch, expected] of [[{ ...origin, prompt: ' ' }, /提示词/],
    [{ ...origin, prompt: '图'.repeat(4001) }, /未截断/], [{ ...origin, workspacePath: '' }, /保存目录/],
    [{ ...origin, initialTarget: { ...origin.initialTarget, providerId: 'another-key-group' } }, /未配置/]]) {
    assert.throws(() => controller.prepare(launch as typeof origin, source, () => {}, () => {}), expected as RegExp);
    assert.equal(controller.getSnapshot(), undefined);
  }
  reset([]); assert.throws(() => controller.prepare(origin, source, () => {}, () => {}), /未配置/);
});
await test('同模型多协议和自动意图多候选不静默选择，损坏目录不重置原存储', () => {
  reset([endpoint, { ...endpoint, id: 'second-image' }]); const controller = createConversationGeneration();
  assert.throws(() => controller.prepare(origin, source, () => {}, () => {}), /多个生成协议/);
  assert.throws(() => controller.prepare({ ...origin, initialTarget: undefined, initialKind: 'image' }, source, () => {}, () => {}), /多个生成协议/);
  persistentStorage.setItem('codeghost.generation-endpoints.v1', '{');
  assert.throws(() => controller.prepare(origin, source, () => {}, () => {}), /损坏/);
  assert.equal(persistentStorage.getItem('codeghost.generation-endpoints.v1'), '{'); reset();
});
await test('确认后配置已变化，不发送远端请求并给出原会话失败记录', async () => {
  reset(); const messages: Message[] = [];
  const controller = createConversationGeneration(); controller.prepare(origin, source, () => {}, message => { messages.push(message); });
  reset([{ ...endpoint, label: '变化后的费用目标' }]); await controller.generate();
  assert.match(messages[0].text!, /配置已变化/); assert.deepEqual(messages[0].artifacts, []); reset();
});
await test('费用确认双击只执行一次，执行期间不能替换或丢弃原请求', async () => {
  reset(); const result = deferred<GenerationResult>(); let requests = 0;
  const controller = createConversationGeneration({ execute: async () => { requests++; return result.promise; } });
  controller.prepare(origin, source, () => {}, () => {}); const first = controller.generate();
  assert.equal(controller.getSnapshot()?.busy, true); controller.dismiss(); assert.equal(controller.getSnapshot()?.busy, true);
  assert.throws(() => controller.prepare(origin, source, () => {}, () => {}), /正在生成/);
  await controller.generate(); assert.equal(requests, 1); result.resolve(success); await first;
  assert.equal(controller.getSnapshot(), undefined);
});
await test('开始前草稿/会话验证失败不会执行，允许重新准备', async () => {
  reset(); let requests = 0;
  const controller = createConversationGeneration({ execute: async () => { requests++; return success; } });
  controller.prepare(origin, source, () => { throw new Error('会话已变化'); }, () => assert.fail('不能输出结果'));
  await assert.rejects(controller.generate(), /会话已变化/); assert.equal(requests, 0); assert.equal(controller.getSnapshot(), undefined);
  controller.prepare(origin, source, () => {}, () => {}); await controller.generate(); assert.equal(requests, 1);
});
await test('错误与取消不自动重试或泄露异常，保留可能计费的提示', async () => {
  reset(); const result = deferred<GenerationResult>(); const messages: Message[] = []; let signal: AbortSignal | undefined;
  const controller = createConversationGeneration({ execute: async (_review, pending) => { signal = pending; return result.promise; } });
  controller.prepare(origin, source, () => {}, message => { messages.push(message); });
  const running = controller.generate(); controller.cancel(); assert.equal(signal?.aborted, true);
  result.reject(new Error('synthetic-secret-not-for-user')); await running;
  assert.match(messages[0].text!, /已取消本地等待.*可能计费/); assert.doesNotMatch(messages[0].text!, /synthetic-secret/);
  const failed = createConversationGeneration({ execute: async () => { throw new Error('synthetic-secret'); } });
  failed.prepare(origin, source, () => {}, message => { messages.push(message); }); await failed.generate();
  assert.match(messages[1].text!, /不会自动重试/); assert.doesNotMatch(messages[1].text!, /synthetic-secret/);
});
await test('部分成功保留真实成果、失败条目、清单，缺正文也有明确结果', async () => {
  reset(); const messages: Message[] = [];
  for (const result of [{ ...success, success: false, error: '部分生成失败', result: { ...success.result!,
    failed: [{ path: 'assets/failed.png', error: '合成超时', charged: 'possible' as const }] } }, { success: true }, { success: false },
  { success: false, result: { succeeded: [], failed: [], notice: '', summary: '服务未完成' } }]) {
    const controller = createConversationGeneration({ execute: async () => result });
    controller.prepare(origin, source, () => {}, message => { messages.push(message); }); await controller.generate();
  }
  assert.equal(messages[0].artifacts?.length, 1); assert.match(messages[0].text!, /assets\/failed.png：合成超时/);
  assert.match(messages[0].text!, /素材清单/); assert.equal(messages[1].text, '生成完成');
  assert.match(messages[2].text!, /请检查执行日志/); assert.match(messages[3].text!, /服务未完成/);
});
await test('原会话写入异常如实告知保存目录和重复计费风险', async () => {
  reset(); const controller = createConversationGeneration({ execute: async () => success });
  controller.prepare(origin, source, () => {}, () => { throw new Error('synthetic-private-error'); });
  await assert.rejects(controller.generate(), /对话记录写入失败.*D:\/synthetic.*重复计费/);
  assert.equal(controller.getSnapshot(), undefined);
});
await test('StrictMode同步重挂载不取消；真正卸载取消等待且不回写已卸载界面', async () => {
  reset(); let signal: AbortSignal | undefined; const result = deferred<GenerationResult>();
  const controller = createConversationGeneration({ execute: async (_review, pending) => { signal = pending; return result.promise; } });
  const detach = controller.attachView(); detach(); const detachAgain = controller.attachView(); await Promise.resolve();
  controller.prepare(origin, source, () => {}, () => assert.fail('卸载后不回写界面'));
  const running = controller.generate(); assert.equal(signal?.aborted, false); detachAgain(); await Promise.resolve();
  assert.equal(signal?.aborted, true); result.resolve(success); await running;
  controller.prepare(origin, source, () => {}, () => {}); await controller.generate(); assert.equal(controller.getSnapshot(), undefined);
});
