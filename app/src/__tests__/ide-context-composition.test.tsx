import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CONTEXT_CATEGORIES, contextUsageTotal, measureContextUsage, sessionContextUsage, type ContextUsage } from '../api/contextUsage';
import { projectContextCacheUsage, projectIdeContextUsage } from '../api/ideContextUsage';
import { inspectIdeWorkspace } from '../api/ideInspection';
import { ideContextView, mergeIdeContextUsage } from '../ideWorkbench/contextPresentation';
import { ContextPopover, contextCacheRate } from '../components/ContextPopover';
import { ContextIndicator } from '../ideWorkbench/ContextIndicator';
import type { Session, MessageUsage } from '../data/types';

const at = Date.parse('2026-12-06T04:00:00Z');
const measured = (): ContextUsage => ({ ...measureContextUsage([
  { role: 'system', content: '合成规则' }, { role: 'user', content: '读取测试文件' },
  { role: 'assistant', content: '摘要', toolExchange: [
    { call: { id: 'one', name: 'read_file', arguments: {} }, content: '测试代码', isError: false },
    { call: { id: 'two', name: 'read_skill', arguments: {} }, content: '合成技能', isError: false },
    { call: { id: 'three', name: 'mcp_read', arguments: {} }, content: '合成MCP', isError: false },
  ] },
], [], { providerId: 'fixture', model: 'model', protocol: 'openai', endpoint: 'https://fixture.invalid/?api_key=synthetic-secret' }), observedAt: at });
const session = (): Session => ({ id: 'context-fixture', title: '合成会话', workspacePath: 'D:/fixture/context',
  model: 'model', time: '', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], contextUsage: measured(),
  messages: [{ t: 'user', text: '首轮目标' }, { t: 'text', text: '完整回复',
    usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 936, cacheWriteTokens: 20 } }] });

test('上下文协议只投影六类计数和状态，不透传端点、提示词或额外元数据', () => {
  const original = measured();
  const raw = { ...original, reportedTotal: 1000, containsMedia: true, pendingHistory: true, source: 'retained-history' as const,
    categories: { ...original.categories, extra: '隐藏消息' }, overhead: { ...original.overhead!, extra: 'synthetic-secret' },
    prompt: '不得透传的提示词' };
  const projected = projectIdeContextUsage(raw, { basis: 'request', limitTokens: 128000,
    cacheUsage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, extra: 'secret' } as MessageUsage })!;
  assert.equal(projected.usedTokens, contextUsageTotal(raw));
  assert.equal(projected.snapshot?.calibration, Math.max(1, 1000 / raw.estimatedTotal));
  assert.deepEqual(Object.keys(projected.snapshot!.categories), [...CONTEXT_CATEGORIES]);
  assert.deepEqual(Object.keys(projected.snapshot!.overhead!), [...CONTEXT_CATEGORIES]);
  assert.equal(projected.snapshot?.containsMedia, true); assert.equal(projected.snapshot?.pendingHistory, true);
  assert.equal(projected.snapshot?.observedAt, at); assert.equal(projected.limitTokens, 128000);
  assert.equal(projected.cacheUsage?.cacheReadTokens, 0); assert.equal(projected.estimated, false);
  assert.doesNotMatch(JSON.stringify(projected), /synthetic-secret|隐藏消息|提示词|endpoint|extra|prompt/);
  assert.equal(original.categories.messages, raw.categories.messages);
});

test('非法快照、计数、窗口和缓存不进入协议，真正的零计数得以保留', () => {
  const raw = measured();
  for (const value of [undefined, { ...raw, estimatedTotal: -1 }, { ...raw, categories: {} },
    { ...raw, categories: { ...raw.categories, messages: -1 } }, { ...raw, calibration: Infinity }]) {
    assert.equal(projectIdeContextUsage(value as ContextUsage, { basis: 'request' }), undefined);
  }
  assert.equal(projectIdeContextUsage({ ...raw, calibration: 1e308 }, { basis: 'request' }), undefined);
  for (const value of [undefined, -1, 1.5, Infinity, NaN, 0]) {
    const projected = projectIdeContextUsage({ ...raw, observedAt: value,
      overhead: { ...raw.overhead!, skills: NaN } }, { basis: 'retained-history', limitTokens: value })!;
    assert.equal(projected.limitTokens, undefined); assert.equal(projected.snapshot?.overhead, undefined);
    assert.equal(projected.snapshot?.observedAt, value === 0 ? 0 : undefined);
  }
  for (const invalid of [undefined, {}, { inputTokens: -1, outputTokens: 0 }, { inputTokens: 0, outputTokens: 1.5 },
    { inputTokens: Infinity, outputTokens: 0 }]) assert.equal(projectContextCacheUsage(invalid), undefined);
  assert.deepEqual(projectContextCacheUsage({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  assert.deepEqual(projectContextCacheUsage({ inputTokens: 1, outputTokens: 2, estimated: true,
    cacheReadTokens: NaN, cacheWriteTokens: -1 }), { inputTokens: 1, outputTokens: 2, estimated: true });
  const empty = projectIdeContextUsage(measureContextUsage([], []), { basis: 'retained-history' })!;
  assert.equal(empty.usedTokens, 0); assert.equal(empty.estimated, true);
});

test('实时增长与PC同一计算，已保留快照和旧记录不重复追加输出', () => {
  const raw = { ...measured(), reportedTotal: 2000 };
  const projected = projectIdeContextUsage(raw, { basis: 'request' })!;
  const runtime = { active: true, startedAt: at - 1, streamText: '本轮流式输出'.repeat(40) };
  const pc = sessionContextUsage(raw, { messages: [] }, { ...runtime, startedAt: new Date(at - 1).toISOString() })!;
  const ide = ideContextView(projected, runtime);
  assert.deepEqual(ide.snapshot?.categories, pc.categories);
  assert.equal(ide.total, contextUsageTotal(pc));
  assert.equal(ide.snapshot?.estimatedTotal, pc.estimatedTotal);
  const retained = projectIdeContextUsage(pc, { basis: 'retained-history' })!;
  assert.equal(ideContextView(retained, runtime).total, retained.usedTokens);
  assert.equal(ideContextView({ ...projected, basis: undefined }, runtime).total, projected.usedTokens);
  for (const startedAt of [undefined, NaN, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE, at + 1,
    8640000000000000, -8640000000000000]) {
    const actual = ideContextView(projected, { ...runtime, startedAt });
    assert.ok(actual.snapshot); assert.ok(Number.isSafeInteger(actual.total));
  }
  assert.equal(ideContextView(projected, { ...runtime, active: false }).total, projected.usedTokens);
  assert.equal(ideContextView(projected).total, projected.usedTokens);
  assert.equal(ideContextView().total, undefined);
  assert.equal(ideContextView({ usedTokens: 1500, estimated: true }).total, 1500);
  for (const usedTokens of [-1, NaN, Infinity, 1.5]) assert.equal(ideContextView({ usedTokens, estimated: false }).total, undefined);
  assert.equal(ideContextView({ ...projected, snapshot: { ...raw, estimatedTotal: -1 } }).snapshot, undefined);
});

test('共享面板分类顺序、配色、比例、缓存与PC完全相同，插件隐藏未接入的手动整理', () => {
  const snapshot = measured(), total = contextUsageTotal(snapshot), cacheUsage = session().messages[1].usage;
  const pc = renderToStaticMarkup(<ContextPopover snapshot={snapshot} total={total} limit={128000} cacheUsage={cacheUsage} />);
  const ide = renderToStaticMarkup(<ContextPopover snapshot={snapshot} total={total} limit={128000} cacheUsage={cacheUsage} showCompact={false} />);
  const composition = (html: string) => html.slice(html.indexOf('<section'), html.indexOf('</section>') + 10);
  assert.equal(composition(ide), composition(pc)); assert.match(ide, /93.6%/);
  const labels = ['消息', '系统工具', '技能', '系统提示词', 'MCP 工具', '其他'];
  assert.deepEqual(labels.map(label => ide.indexOf('>' + label + '<')), labels.map(label => ide.indexOf('>' + label + '<')).sort((a, b) => a - b));
  assert.doesNotMatch(ide, /整理上下文|双击进度圈/); assert.match(pc, /整理上下文/);
  const legacy = renderToStaticMarkup(<ContextPopover total={1500} limit={128000} showCompact={false} />);
  assert.equal((legacy.match(/—/g) ?? []).length, 6); assert.doesNotMatch(legacy, /0\.0%/);
  const pending = renderToStaticMarkup(<ContextPopover snapshot={{ ...snapshot, source: 'saved-history', pendingHistory: true,
    categories: { messages: 20, other: 4, systemTools: 0, skills: 0, systemPrompt: 0, mcpTools: 0 }, estimatedTotal: 24 }} limit={128000} showCompact={false} />);
  assert.match(pending, /历史尚待恢复/); assert.equal((pending.match(/—/g) ?? []).length, 4);
  const ring = renderToStaticMarkup(<ContextIndicator context={projectIdeContextUsage(snapshot, { basis: 'request' })}
    runtime={{ active: true, startedAt: at - 1, streamText: '结果'.repeat(1000) }} english={false} limitTokens={1000} />);
  assert.match(ring, /data-level="critical"/); assert.match(ring, /aria-valuenow="100"/);
});

test('真实零缓存、未知/估算/无效缓存显示口径与PC相同，终态能清除过期缓存', () => {
  const previous = projectIdeContextUsage(measured(), { basis: 'retained-history', cacheUsage: session().messages[1].usage })!;
  const next = projectIdeContextUsage(measured(), { basis: 'request' })!;
  assert.deepEqual(mergeIdeContextUsage(previous, next)?.cacheUsage, previous.cacheUsage);
  assert.equal(mergeIdeContextUsage(previous, { ...next, basis: 'retained-history' })?.cacheUsage, undefined);
  assert.equal(mergeIdeContextUsage(previous, undefined), undefined);
  assert.equal(mergeIdeContextUsage(undefined, next)?.cacheUsage, undefined);
  const zero = { ...next, cacheUsage: { inputTokens: 1000, outputTokens: 1, cacheReadTokens: 0 } };
  assert.equal(contextCacheRate(mergeIdeContextUsage(previous, zero)?.cacheUsage), 0);
  for (const value of [undefined, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    { inputTokens: 100, outputTokens: 1 }, { inputTokens: 100, outputTokens: 1, cacheReadTokens: 101 },
    { inputTokens: 100, outputTokens: 1, cacheReadTokens: 10, estimated: true }]) {
    assert.equal(contextCacheRate(projectContextCacheUsage(value)), undefined);
  }
});

test('历史分页取全会话计量，未加载历史保留PC快照，缓存随跨端恢复', async () => {
  for (const paged of [false, true]) {
    const value = session();
    value.messages = Array.from({ length: 100 }, (_, index) => ({ t: index % 2 ? 'text' : 'user', text: '合成历史'.repeat(60) }));
    value.messages.push(...session().messages);
    if (paged) value.messages[0].historyRef = { page: 'fixture', position: 0, digest: 'fixture-digest' } as never;
    const pc = sessionContextUsage(value.contextUsage, value)!;
    const result = await inspectIdeWorkspace({ operation: 'history', workspace: value.workspacePath!, sessionId: value.id },
      { read: async () => JSON.stringify({ work: [value] }), configuredModels: () => [], loadPage: async () => { throw Error('不应展开本页以外的历史'); } });
    assert.ok('messages' in result); if (!('messages' in result)) return;
    assert.ok(result.messages.length < value.messages.length);
    assert.deepEqual(result.context?.snapshot?.categories, pc.categories);
    assert.equal(result.context?.usedTokens, contextUsageTotal(pc));
    assert.equal(result.context?.snapshot?.pendingHistory, paged ? true : undefined);
    assert.equal(result.context?.basis, 'retained-history');
    assert.equal(result.context?.cacheUsage?.cacheReadTokens, 936);
    assert.equal(result.messages.at(-1)?.usage?.cacheWriteTokens, 20);
    assert.doesNotMatch(JSON.stringify(result.context), /synthetic-secret|endpoint|首轮目标|完整回复/);
  }
});
