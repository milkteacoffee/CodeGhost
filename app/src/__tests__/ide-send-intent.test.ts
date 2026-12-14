import assert from 'node:assert/strict';
import test from 'node:test';
import type { Snapshot } from '../ideWorkbench/protocol';
import { acceptedIdeDraft, assertIdeSendIntent, captureIdeSendIntent, ideSendBinding, ideSendContext } from '../ideWorkbench/sendIntent';

const snapshot = { sessionId: 'session', workspace: 'D:/fixture', model: 'before', references: [], attachments: [],
  referenceRoots: [], permission: 'confirm-changes', panels: [{ id: 'panel', selected: true }],
  conversations: [{ id: 'conversation', selected: true }] } as unknown as Snapshot;

test('发送固定原文字，允许选模屏障确认新模型，缺宿主或输入拒绝发送', () => {
  assert.throws(() => captureIdeSendIntent('任务', undefined, 1), /尚未就绪/);
  assert.throws(() => captureIdeSendIntent('任务', { ...snapshot, workspace: '' }, 1), /尚未就绪/);
  assert.throws(() => captureIdeSendIntent('   ', snapshot, 1), /尚未就绪/);
  const intent = captureIdeSendIntent(' 原始任务\n', snapshot, 1);
  assert.equal(intent.text, ' 原始任务\n');
  assert.doesNotThrow(() => assertIdeSendIntent(intent, { ...snapshot, model: 'after' }, intent.text, 1));
  assert.equal(ideSendContext(undefined), '');
  assert.notEqual(ideSendBinding(), ideSendBinding(snapshot));
});

test('等待期间切会话、目录、附件、授权或来回切换均不续发，输入修改也保留', () => {
  const intent = captureIdeSendIntent('原始任务', snapshot, 1);
  for (const patch of [{ sessionId: 'other' }, { workspace: 'D:/other' }, { references: ['src/a.ts'] },
    { attachments: [{ path: 'image.png' }] }, { referenceRoots: ['D:/reference'] }, { permission: 'fullauto' },
    { interactionMode: 'chat' }, { accessScope: 'machine' }, { computerTarget: { id: 'target' } },
    { panels: [{ id: 'other', selected: true }] }, { conversations: [{ id: 'other', selected: true }] }]) {
    assert.throws(() => assertIdeSendIntent(intent, { ...snapshot, ...patch } as Snapshot, intent.text, 1), /上下文已变化/);
  }
  assert.throws(() => assertIdeSendIntent(intent, snapshot, intent.text, 3), /上下文已变化/);
  assert.throws(() => assertIdeSendIntent(intent, undefined, intent.text, 1), /上下文已变化/);
  assert.throws(() => assertIdeSendIntent(intent, snapshot, '新草稿', 1), /输入已修改/);
});

test('只清空本次受理的原草稿，迟到受理不清空新输入或其他会话', () => {
  const intent = captureIdeSendIntent('原始任务', snapshot, 1);
  const current = { text: intent.text, epoch: 1 };
  assert.equal(acceptedIdeDraft(intent, snapshot, current), true);
  assert.equal(acceptedIdeDraft(intent, snapshot, { ...current, acceptedText: intent.text }), true);
  assert.equal(acceptedIdeDraft(intent, { ...snapshot, attachments: [] }, current), true);
  assert.equal(acceptedIdeDraft(undefined, snapshot, current), false);
  assert.equal(acceptedIdeDraft(intent, snapshot, { ...current, text: '新草稿' }), false);
  assert.equal(acceptedIdeDraft(intent, snapshot, { ...current, epoch: 3 }), false);
  assert.equal(acceptedIdeDraft(intent, snapshot, { ...current, acceptedText: '其他任务' }), false);
  assert.equal(acceptedIdeDraft(intent, { ...snapshot, sessionId: 'other' }, current), false);
});
