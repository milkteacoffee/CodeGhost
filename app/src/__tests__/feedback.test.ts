import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const host = globalThis as typeof globalThis & { feedbackListener?: (event: unknown) => void; feedbackUnlistens: number };
host.feedbackUnlistens = 0;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/api/event') return { url: 'feedback-event:mock', shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'feedback-event:mock') return { format: 'module', shortCircuit: true,
      source: 'export async function listen(name, callback) { globalThis.feedbackListener = callback; return () => { globalThis.feedbackUnlistens += 1; }; }' };
    return nextLoad(url, context);
  },
});
const feedback = await import('../api/feedback');
hooks.deregister();

function validDraft() {
  return { ...feedback.newFeedbackDraft(), title: '新增能力', content: '希望能够改善每日重复整理表格的工作流程。', consent: true };
}

test('反馈字段边界、隐私确认和附件数量', () => {
  const draft = validDraft();
  assert.equal(feedback.validateFeedback(draft), '');
  for (const update of [{ title: ' ' }, { title: '字'.repeat(121) }, { content: '简短' }, { content: '字'.repeat(10001) },
    { contact: '字'.repeat(256) }, { attachments: Array(6).fill('x.png') }, { consent: false }]) {
    assert.notEqual(feedback.validateFeedback({ ...draft, ...update }), '');
  }
  assert.equal(feedback.validateFeedback({ ...draft, title: '😀'.repeat(120) }), '');
});

test('内存草稿状态稳定，重置只清理本轮草稿', () => {
  feedback.resetFeedback();
  assert.strictEqual(feedback.getFeedbackState(), feedback.getFeedbackState());
  let notifications = 0;
  const stop = feedback.subscribeFeedback(() => { notifications += 1; });
  const original = feedback.getFeedbackState().draft.requestId;
  feedback.editFeedback({ title: '保留草稿' });
  assert.equal(feedback.getFeedbackState().draft.title, '保留草稿');
  assert.equal(feedback.getFeedbackState().draft.requestId, original);
  assert.equal(notifications, 1);
  feedback.resetFeedback();
  assert.notEqual(feedback.getFeedbackState().draft.requestId, original);
  stop();
});

test('非桌面不发送，失败后保留草稿及幂等编号', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  feedback.resetFeedback();
  await feedback.sendFeedback('test');
  assert.match(feedback.getFeedbackState().error, /标题/);
  feedback.editFeedback(validDraft());
  await feedback.sendFeedback('test');
  assert.match(feedback.getFeedbackState().error, /桌面版/);
  const draft = feedback.getFeedbackState().draft;
  (window as any).__TAURI__ = { core: { invoke: async () => { throw new Error('模拟断网'); } } };
  await feedback.sendFeedback('test');
  assert.match(feedback.getFeedbackState().error, /模拟断网/);
  assert.equal(feedback.getFeedbackState().busy, false);
  assert.strictEqual(feedback.getFeedbackState().draft, draft);
  assert.equal(host.feedbackUnlistens, 1);
});

test('提交中不重复发送或修改，进度隔离，完成后保留编号', async () => {
  feedback.resetFeedback();
  feedback.editFeedback({ ...validDraft(), attachments: ['C:\\selected\\截图.png'] });
  let release!: (value: { id: string }) => void;
  let calls = 0;
  let sent: any;
  (window as any).__TAURI__ = { core: { invoke: async (command: string, args: unknown) => {
    assert.equal(command, 'submit_feedback');
    calls += 1;
    sent = args;
    return new Promise<{ id: string }>(resolve => { release = resolve; });
  } } };
  const operation = feedback.sendFeedback('v0.0.0.test');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(feedback.getFeedbackState().busy, true);
  const draft = feedback.getFeedbackState().draft;
  feedback.editFeedback({ title: '不能在提交中修改' });
  feedback.resetFeedback();
  await feedback.sendFeedback('ignored');
  assert.strictEqual(feedback.getFeedbackState().draft, draft);
  assert.equal(calls, 1);
  assert.equal(sent.input.consent, undefined);
  assert.equal(sent.input.appVersion, 'v0.0.0.test');
  assert.deepEqual(Object.keys(sent), ['input']);
  host.feedbackListener?.({ payload: { requestId: 'unrelated', message: '错误进度' } });
  assert.notEqual(feedback.getFeedbackState().message, '错误进度');
  host.feedbackListener?.({ payload: { requestId: draft.requestId, message: '正在上传附件 1/1…' } });
  assert.match(feedback.getFeedbackState().message, /1\/1/);
  release({ id: 'a'.repeat(32) });
  await operation;
  assert.equal(feedback.getFeedbackState().receipt, 'a'.repeat(32));
  assert.equal(feedback.getFeedbackState().busy, false);
  await feedback.sendFeedback('test');
  assert.equal(calls, 1);
  assert.equal(host.feedbackUnlistens, 2);
});
