import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Session } from '../data/types';
import { inspectIdeSync } from '../api/ideSync';
import { ideSessionAction, ideSessionRevision, type IdeWorkspaceStore } from '../api/ideWorkspace';
import { inspectIdeWorkspace } from '../api/ideInspection';
import { sessionContextUsage, contextUsageTotal } from '../api/contextUsage';
import { applyEvents, receiveReply } from '../ideWorkbench/protocol';
import { loadIdeImage } from '../ideWorkbench/imageResource';
import { moveSessionBefore } from '../api/sessionOrder';
Object.assign(globalThis, { React });
const { MessageActions } = await import('../ideWorkbench/MessageActions');
const { turnMetrics, quoteMessage, messageAnchor } = await import('../ideWorkbench/messagePresentation');
const { ContextIndicator } = await import('../ideWorkbench/ContextIndicator');

const workspace = 'D:/fixture/session-sync';
const source = (): Session => ({ id: 'one', title: '原会话', workspacePath: workspace, model: 'fixture', status: 'done',
  badge: ['done', '完成'], time: '', meta: '', chips: [], files: [], messages: [
    { t: 'user', id: 'user-one', text: '第一条\n```ts\nconst value = 1;\n```' },
    { t: 'text', text: '回复一', durationMs: 2000, usage: { inputTokens: 90, outputTokens: 20 } },
    { t: 'user', id: 'user-two', text: '第二条', attachments: [{ name: 'image.png', kind: 'image', size: 3, preview: 'data:image/jpeg;base64,AAAA' }] },
    { t: 'text', text: '回复二' },
  ] });
function storage(sessions = [source()]) {
  let raw = JSON.stringify({ work: sessions, code: [] });
  const store: IdeWorkspaceStore = { read: async () => raw, id: () => 'fork', hydrate: async session => structuredClone(session),
    compare: async (expected, value) => { assert.equal(expected, raw); raw = value; return { swapped: true }; } };
  return { store, raw: () => raw, saved: () => JSON.parse(raw) as { work: Session[] } };
}

test('当前标签信息不依赖最近200项列表，运行中只读信息不触发写入', async () => {
  const target = { ...source(), id: 'target', status: 'run' as const };
  const data = storage([...Array.from({ length: 220 }, (_, index) => ({ ...source(), id: 'history-' + index })), target]);
  const info = await ideSessionAction(workspace, { action: 'sessionInfo', sessionId: 'target' }, data.store);
  assert.equal(info.sessionId, 'target'); assert.equal(info.running, true);
  assert.equal(info.revision, ideSessionRevision(target));
  assert.equal(data.saved().work.length, 221);
  await assert.rejects(ideSessionAction(workspace, { action: 'sessionInfo', sessionId: 'missing' }, data.store), /不存在/);
});

test('同步探针只投影当前项目，配置修改、删除与重复身份均有明确结果', async () => {
  const data = storage([source(), { ...source(), id: 'other', workspacePath: workspace + '-other' }]);
  let providers = '{}';
  const read = async (key: string) => key === 'codeghost.sessions' ? data.raw() : key.includes('provider') ? providers : '{}';
  const initial = await inspectIdeSync(workspace, 'one', read);
  assert.equal(initial.sessionRevision, ideSessionRevision(source())); assert.equal(initial.deleted, false);
  assert.equal(initial.networkRequests, 0); assert.equal(JSON.stringify(initial).includes('第一条'), false);
  providers = '{"providers":{"fixture":{"displayName":"changed"}}}';
  assert.notEqual((await inspectIdeSync(workspace, 'one', read)).configurationRevision, initial.configurationRevision);
  assert.equal((await inspectIdeSync(workspace, 'other', read)).deleted, true);
  assert.equal((await inspectIdeSync(workspace, undefined, read)).deleted, false);
  assert.equal((await inspectIdeSync(workspace, '', async () => null)).sessionRevision, '');
  await assert.rejects(inspectIdeSync('', 'one', read), /范围/);
  await assert.rejects(inspectIdeSync(workspace, '../wrong', read), /范围/);
  await assert.rejects(inspectIdeSync(workspace, 'one', async key => key.includes('sessions') ? '{"work":{}}' : null), /存储/);
  await assert.rejects(inspectIdeSync(workspace, 'one', async key => key.includes('sessions') ? JSON.stringify({ work: [source(), source()] }) : null), /重复/);
});

test('历史源位置、指标、附件独立消息与分页不丢失', async () => {
  const session = source(); session.messages.push({ t: 'user', text: '', attachments: session.messages[2].attachments });
  const data = await inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'one' },
    { read: async () => JSON.stringify({ work: [session] }), configuredModels: () => [] });
  assert.ok('messages' in data); if (!('messages' in data)) return;
  assert.equal(data.messages.length, 5); assert.equal(data.messages[0].messageId, 'user-one');
  assert.equal(data.revision, ideSessionRevision(session)); assert.equal(data.messages[1].durationMs, 2000);
  const turns = applyEvents([], [{ type: 'history', data }]);
  assert.equal(turns[0].sourceIndex, 0); assert.equal(turns[0].replyIndex, 1); assert.equal(turns[0].sessionId, 'one');
  assert.equal(turns[0].durationMs, 2000); assert.equal(turnMetrics(turns[0]), '2.0s · 90 输入 · 20 输出 · 10.0 tok/s');
  assert.equal(turns[2].attachments.length, 1);
  const partial = applyEvents([], [{ type: 'history', data: { ...data, messages: data.messages.slice(1, 2) } }]);
  const rejected = applyEvents(partial, [{ type: 'history', prepend: true, data: { ...data, revision: 'stale', messages: data.messages.slice(0, 1) } }]);
  assert.equal(rejected[0].sourceIndex, undefined, '修订不一致不拼接两个历史快照');
  const merged = applyEvents(partial, [{ type: 'history', prepend: true, data: { ...data, messages: data.messages.slice(0, 1) } }]);
  assert.equal(merged.length, 1); assert.equal(merged[0].sourceIndex, 0); assert.equal(merged[0].replyIndex, 1); assert.equal(merged[0].revision, data.revision);
  assert.match(merged[0].reply, /回复一/);
});

test('编辑和重试分支保持完整原文，原会话不可被截断，缺失原附件明确要求重新附加', async () => {
  for (const index of [0, 2, 4]) {
    const original = source(), data = storage();
    const result = await ideSessionAction(workspace, { action: 'sessionFork', sessionId: 'one', revision: ideSessionRevision(original),
      index, prepare: index < 4 }, data.store);
    assert.equal(data.saved().work.find(session => session.id === 'one')?.messages.length, 4);
    assert.equal(data.saved().work[0].messages.length, index);
    if (index === 0) assert.equal(result.draft, original.messages[0].text);
    if (index === 2) assert.equal(result.reattachRequired, true);
  }
  const data = storage();
  await assert.rejects(ideSessionAction(workspace, { action: 'sessionFork', sessionId: 'one', index: 4, prepare: true,
    revision: ideSessionRevision(source()) }, data.store), /用户消息/);
  assert.equal(data.saved().work.length, 1);
  const referenced = source(); referenced.messages[0].references = [{ sessionId: 'another', messageId: 'source', block: 'text', text: '必须保留的引用', role: 'assistant' }];
  const withReference = storage([referenced]);
  const prepared = await ideSessionAction(workspace, { action: 'sessionFork', sessionId: 'one', index: 0, prepare: true, revision: ideSessionRevision(referenced) }, withReference.store);
  assert.match(String(prepared.draft), /必须保留的引用/);
  const complete = storage(); delete complete.store.id; delete complete.store.hydrate;
  const full = await ideSessionAction(workspace, { action: 'sessionFork', sessionId: 'one', revision: ideSessionRevision(source()) }, complete.store);
  assert.equal(complete.saved().work[0].messages.length, 4); assert.ok(full.sessionId);
});

test('拖动会话顺序在共享存储可恢复，跨项目目标和陈旧修订拒绝', async () => {
  const data = storage([source(), { ...source(), id: 'two', title: '另一个' }]);
  await ideSessionAction(workspace, { action: 'sessionMove', sessionId: 'two', targetSessionId: 'one',
    revision: ideSessionRevision(data.saved().work[1]) }, data.store);
  const list = await ideSessionAction(workspace, { action: 'sessionList' }, data.store);
  assert.deepEqual((list.sessions as Array<{ id: string }>).map(row => row.id), ['two', 'one']);
  const action = { action: 'sessionMove', sessionId: 'one', revision: ideSessionRevision(data.saved().work[0]) };
  await assert.rejects(ideSessionAction(workspace, { ...action, targetSessionId: 'outside' }, data.store), /目标/);
  await assert.rejects(ideSessionAction(workspace, { ...action, targetSessionId: 'one' }, data.store), /目标/);
  for (const patch of [{ status: 'run' as const }, { archivedAt: '2026-12-04' }, { workspacePath: workspace + '-other' }]) {
    assert.throws(() => moveSessionBefore([source(), { ...source(), id: 'two', ...patch }], 'one', 'two'), /目标/);
  }
  assert.throws(() => moveSessionBefore([source()], 'missing', 'one'), /目标/);
  const outside = { ...source(), id: 'outside', workspacePath: workspace + '-other' };
  assert.equal(moveSessionBefore([source(), { ...source(), id: 'two', listOrder: 0 }, outside], 'one', 'two')[2], outside);
});

test('历史上下文恢复、引用有界、无效指标和秘密不进入插件投影', async () => {
  const session = source();
  session.contextUsage = { categories: { messages: 100, systemTools: 20, skills: 0, systemPrompt: 0, mcpTools: 0, other: 0 },
    estimatedTotal: 120, reportedTotal: 150, containsMedia: false, target: { providerId: 'fixture', model: 'fixture', protocol: 'openai' } };
  session.messages[0].references = Array.from({ length: 8 }, () => ({ sessionId: 'one', messageId: 'user-two', text: '引用正文'.repeat(1000), block: 'text' as const }));
  session.messages[0].durationMs = -1;
  const result = await inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'one' }, { read: async () => JSON.stringify({ work: [session] }), configuredModels: () => [] });
  assert.ok('messages' in result); if (!('messages' in result)) return;
  assert.equal(result.context?.usedTokens, contextUsageTotal(sessionContextUsage(session.contextUsage, session)!));
  assert.equal(result.context?.estimated, true);
  assert.equal(result.messages[0].durationMs, undefined); assert.equal(result.messages[0].truncated, true);
  assert.equal(result.messages[0].references?.length, 2); assert.ok(result.messages[0].references![0].text.length <= 300);
});

test('上下文未测量不隐藏，复制引用入口可见，估算吞吐和未知指标不冒充精确值', () => {
  const turn = applyEvents([], [{ type: 'turn', text: '目标' }, { type: 'usage', usage: { outputTokens: 20, estimated: true } },
    { type: 'result', success: true, durationMs: 1000, text: '结果' }])[0];
  assert.equal(turnMetrics(turn), '1.0s · ≈20 输出 · ≈20.0 tok/s');
  assert.equal(turnMetrics({ ...turn, usage: undefined, durationMs: undefined }), '');
  assert.equal(turnMetrics({ ...turn, durationMs: 0, usage: { inputTokens: -1, outputTokens: NaN } }), '0.0s');
  assert.match(renderToStaticMarkup(<ContextIndicator english={false} limitTokens={128000} />), /上下文尚未测量/);
  assert.match(renderToStaticMarkup(<ContextIndicator english context={{ usedTokens: 1000, estimated: true }} limitTokens={8000} />), /13%/);
  const html = renderToStaticMarkup(<MessageActions turn={turn} onEdit={() => {}} onRetry={() => {}} onQuote={() => {}} onBranch={() => {}} onError={() => {}} />);
  assert.match(html, /复制输入/); assert.match(html, /重新编辑/); assert.match(html, /引用输入/); assert.match(html, /重试这条输入/);
  assert.match(renderToStaticMarkup(<MessageActions turn={{ ...turn, sourceIndex: 0, replyIndex: 1, sessionId: 'one', revision: 'rev' }} assistant onEdit={() => {}} onRetry={() => {}} onQuote={() => {}} onBranch={() => {}} onError={() => {}} />), /从此回复新建标签页/);
  assert.match(quoteMessage(turn, false), /> 目标/); assert.match(quoteMessage(turn, true), /> 结果/);
  assert.equal(messageAnchor({ ...turn, sourceIndex: 30 }), 'ide-message-30');
  assert.equal(turnMetrics({ ...turn, durationMs: undefined, usage: { inputTokens: 0 } }), '0 输入');
  const empty = { ...turn, usage: undefined, durationMs: undefined, text: '', reply: '', sessionId: '', revision: '' };
  assert.match(renderToStaticMarkup(<MessageActions turn={empty} onQuote={() => {}} onError={() => {}} />), /复制输入/);
});

test('分页开头思考与工具消息、空页和缺失修订保持原有消息边界', () => {
  const orphan = applyEvents([], [{ type: 'history', data: { before: 2, sessionId: 'one', revision: 'old', messages: [
    { role: 'thinking', text: '摘要', sourceIndex: 2 }, { role: 'tool-history', text: '已读取', sourceIndex: 3 },
  ] } }]);
  const stitched = applyEvents(orphan, [{ type: 'history', prepend: true, data: { before: null, messages: [
    { role: 'user', text: '目标', sourceIndex: 0 }, { role: 'assistant', text: '回复', sourceIndex: 1, messageId: 'reply-id' },
  ] } }]);
  assert.equal(stitched.length, 1); assert.equal(stitched[0].thinking, '摘要');
  assert.deepEqual(stitched[0].notices, ['已读取']); assert.doesNotMatch(stitched[0].reply, /已读取/);
  assert.equal(applyEvents(stitched, [{ type: 'history', prepend: true, data: { messages: [], before: null } }])[0].sourceIndex, 0);
  assert.equal(applyEvents([], [{ type: 'turn' }, { type: 'result', durationMs: 0 }, { type: 'usage', usage: {} }])[0].durationMs, 0);
  const userWithImage = applyEvents([], [{ type: 'history', data: { before: null, messages: [{ role: 'user', text: '', sourceIndex: 2,
    attachments: [{ name: 'image', kind: 'image', size: 1 }] }] } }]);
  assert.equal(applyEvents(userWithImage, [{ type: 'history', prepend: true, data: { before: null, messages: [{ role: 'user', text: '较早', sourceIndex: 0 }] } }]).length, 2);
});

test('本地图片分块拼接校验长度、分页和文件身份，异常不产生部分图片', async () => {
  const previous = globalThis.window;
  const fixtures: unknown[][] = [
    [{ mime: 'image/png', content: 'AAAA', total: 8, digest: 'one', next: 4 }, { mime: 'image/png', content: 'AAAA', total: 8, digest: 'one', next: null }],
    [{ mime: 'text/plain', content: 'AAAA', total: 4, digest: 'one', next: null }],
    [{ mime: 'image/png', content: 'AAAA', total: 8, digest: 'one', next: null }],
    [{ mime: 'image/png', content: 'AAAA', total: 8, digest: 'one', next: 0 }],
    [{ mime: 'image/png', content: 'AAAA', total: 8, digest: 'one', next: 4 }, { mime: 'image/png', content: 'AAAA', total: 8, digest: 'two', next: null }],
  ];
  try {
    for (let index = 0; index < fixtures.length; index++) {
      Object.assign(globalThis, { window: { codeghostPost: (message: { id: string }) => receiveReply({ id: message.id, data: fixtures[index].shift() }) } });
      if (index === 0) assert.equal(await loadIdeImage('image.png'), 'data:image/png;base64,AAAAAAAA');
      else await assert.rejects(loadIdeImage('image.png'), /预览|完整|分页/);
    }
    let calls = 0;
    Object.assign(globalThis, { window: { codeghostPost: (message: { id: string }) => {
      calls++; receiveReply({ id: message.id, data: { mime: 'image/png', content: 'AAAA', total: 14000000, digest: 'same', next: calls * 4 } });
    } } });
    await assert.rejects(loadIdeImage('huge.png'), /较大/); assert.equal(calls, 80);
  } finally { Object.assign(globalThis, { window: previous }); }
});
