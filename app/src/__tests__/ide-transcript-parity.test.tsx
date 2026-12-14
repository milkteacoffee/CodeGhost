import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyEvents } from '../ideWorkbench/protocol';
import { inspectIdeSessionHistory } from '../api/ideInspection';
import { projectIdeHistoryTools } from '../api/ideHistoryTools';
import { TurnProcess } from '../ideWorkbench/TurnProcess';
import { turnActivity } from '../ideWorkbench/turnActivity';
import { AIMessage, AssistantConclusion } from '../components/MessageList';
import { TurnStatus } from '../components/TurnStatus';
import { ExecutionDetails } from '../ideWorkbench/ExecutionDetails';
import { AssistantContent } from '../components/AssistantContent';
import { MarkdownResources } from '../components/MarkdownResources';
import { loadIdeImage } from '../ideWorkbench/imageResource';
import { receiveReply, request, post } from '../ideWorkbench/protocol';
import type { Session } from '../data/types';
Object.assign(globalThis, { React });

const markdown = '# 结论\n\n```ts\nconst result = 42;\n```\n\n|名称|值|\n|---|---|\n|测试|通过|\n\n![成果](artifacts/result.png)';
const session = (messages: Session['messages']) => ({ id: 'parity', title: '独立测试', messages } as Session);
const renderTurn = (turn: ReturnType<typeof applyEvents>[number], running: boolean) => renderToStaticMarkup(
  <AIMessage live={running} tail={<TurnStatus activity={turnActivity(turn, running)} result={turn.reply ? { t: 'text', text: turn.reply } : undefined} />}>
    <TurnProcess turn={turn} running={running} />
    {turn.reply && <AssistantConclusion text={turn.reply} hideThinking />}
  </AIMessage>);


test('完整文本和思考快照替换草稿，增量兼容；最终结论覆盖中间草稿并完整渲染', () => {
  const turns = applyEvents([], [{ type: 'turn', text: '测试' },
    { type: 'thinking', mode: 'replace', text: '第一步' }, { type: 'thinking', mode: 'replace', text: '第一步\n第二步' },
    { type: 'text', mode: 'replace', text: '# 结' }, { type: 'text', mode: 'replace', text: markdown },
    { type: 'result', text: markdown, success: true }]);
  assert.equal(turns[0].reply, markdown); assert.equal(turns[0].thinking, '第一步\n第二步');
  assert.equal(turns[0].phase, 'done');
  const html = renderToStaticMarkup(<MarkdownResources loadImage={async () => 'data:image/png;base64,AAAA'}>
    <AssistantContent text={turns[0].reply} /></MarkdownResources>);
  assert.equal((html.match(/response-code-block/g) ?? []).length, 1);
  assert.match(html, /const result = 42/); assert.match(html, /<table>/); assert.match(html, /查看图片/);
  const old = applyEvents([], [{ type: 'turn' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
  assert.equal(old[0].reply, 'ab');
  assert.equal(applyEvents(old, [{ type: 'text', text: '', mode: 'replace' }])[0].reply, '');
});

test('历史工具、PC活动、通知与思考分层，不混入结论；编号统一为字符串', async () => {
  const page = await inspectIdeSessionHistory(session([{ t: 'user', text: '测试' },
    { t: 'thinking', thinking: '供应商可见摘要' },
    { t: 'tools', rows: [{ icon: 'read', text: 'read_file：成功', path: 'src/main.ts' }] },
    { t: 'steps', steps: [{ text: '检查依赖', s: 'done' }] }, { t: 'text', text: markdown }]), undefined, {});
  const turns = applyEvents([], [{ type: 'history', data: page }]);
  assert.equal(turns[0].reply.trim(), markdown); assert.equal(turns[0].thinking, '供应商可见摘要');
  assert.equal(turns[0].tools[0].name, 'read_file'); assert.equal(turns[0].tools[0].success, true);
  assert.deepEqual(turns[0].notices, ['检查依赖']); assert.doesNotMatch(turns[0].reply, /read_file|检查依赖/);
  const streamed = applyEvents([], [{ type: 'turn' }, { type: 'activity', tool: 'exec_command', stepId: 1 },
    { type: 'tool', tool: 'exec_command', stepId: 1, success: true }]);
  assert.equal(streamed[0].tools.length, 1); assert.equal(streamed[0].tools[0].id, '1');
  assert.doesNotThrow(() => renderToStaticMarkup(<ExecutionDetails turns={streamed} onClose={() => {}} />));
  const projected = projectIdeHistoryTools({ t: 'activity', activity: { entries: [
    { id: 1, kind: 'tool', tool: 'write_file', file: 'icon.svg', status: 'blocked', summary: 'Authorization: Bearer fixture-secret-123456' },
  ] } } as Session['messages'][number], 2);
  assert.equal(projected[0].success, false); assert.doesNotMatch(JSON.stringify(projected), /fixture-secret/);
});

test('首字前、真实思考、工具、审批及结束都有状态，未结束工具不会伪装成功', () => {
  let turns = applyEvents([], [{ type: 'turn' }]);
  const waiting = renderTurn(turns[0], true);
  assert.match(waiting, /正在等待模型响应/);
  assert.equal((waiting.match(/assistant-turn-tail/g) ?? []).length, 1);
  assert.match(waiting, /<\/footer><\/article>$/);
  turns = applyEvents(turns, [{ type: 'thinking', text: '可展示的供应商摘要', mode: 'replace' }]);
  const thinking = renderTurn(turns[0], true);
  assert.match(thinking, /aria-label="收起过程" aria-expanded="true"/);
  assert.match(thinking, /可展示的供应商摘要/);
  assert.doesNotMatch(thinking, /reasoning-content|<details[^>]* open/);
  assert.ok(thinking.indexOf('assistant-turn-tail') > thinking.indexOf('可展示的供应商摘要'));
  turns = applyEvents(turns, [{ type: 'activity', stepId: 8, tool: 'write_file', preview: 'icon.svg' }]);
  assert.equal(turnActivity(turns[0], true).phase, 'coding');
  assert.equal(turnActivity(turns[0], true).detail, '正在修改代码文件');
  assert.match(renderTurn(turns[0], true), /turn-status-label">写入文件/);
  turns = applyEvents(turns, [{ type: 'approval' }]);
  assert.match(renderTurn(turns[0], true), /待确认/);
  turns = applyEvents(turns, [{ type: 'result', success: false, text: '已拒绝' }, { type: 'finished', success: false }]);
  const ended = renderTurn(turns[0], false);
  assert.match(ended, /未确认完成/); assert.match(ended, /本轮失败/);
  assert.doesNotMatch(ended, /development-process-body/);
  assert.match(ended, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.ok(ended.indexOf('assistant-turn-tail') > ended.indexOf('已拒绝'));
  assert.match(ended, /<\/footer><\/article>$/);
  assert.equal(turns[0].reply, '已拒绝');
});

test('结构化历史仍受分页预算约束，加载更早部分保留工具与通知', async () => {
  const page = await inspectIdeSessionHistory(session([{ t: 'tools', rows: Array.from({ length: 160 }, () =>
    ({ icon: 'read' as const, text: 'read_file：成功', path: 'x'.repeat(700) })) },
    { t: 'agent', text: markdown, thinking: '思'.repeat(100_000) }]), undefined, {});
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 512 * 1024);
  assert.ok(page.messages.some(message => message.truncated));
  const earlier = applyEvents([], [{ type: 'history', data: { messages: [
    { role: 'tool-history', text: '', tools: [{ id: 'old', name: 'read_file', preview: 'x.ts', summary: '完成' }] },
  ], before: null } }]);
  const joined = applyEvents(earlier, [{ type: 'history', prepend: true, data: { messages: [{ role: 'user', text: '原问题' }], before: null } }]);
  assert.equal(joined[0].tools.length, 1);
});

test('SVG仅按需完整读取并清洗，非法UTF8、根元素、扩展名和超大资源明确失败', async () => {
  const previous = globalThis.window;
  let content = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><image href="https://external.test/pixel"/><path fill="red" d="M0 0h8v8z"/></svg>').toString('base64');
  Object.assign(globalThis, { window: { codeghostPost: (message: { id: string }) => receiveReply({ id: message.id,
    data: { mime: 'image/svg+xml', content, total: content.length, digest: 'svg-fixture', next: null } }) } });
  try {
    const safe = decodeURIComponent(await loadIdeImage('icon.svg'));
    assert.match(safe, /<path/); assert.doesNotMatch(safe, /script|onload|external\.test/);
    await assert.rejects(loadIdeImage('icon.png'), /SVG/);
    content = Buffer.from([0xff, 0xfe]).toString('base64');
    await assert.rejects(loadIdeImage('invalid.svg'), /encoded|encoding/i);
    content = Buffer.from('<html>invalid</html>').toString('base64');
    await assert.rejects(loadIdeImage('invalid.svg'), /根元素/);
    content = 'A'.repeat(180004);
    await assert.rejects(loadIdeImage('large.svg'), /预览/);
  } finally { Object.assign(globalThis, { window: previous }); }
});

test('只读历史可以显式隔离上层工作区图片加载器，外部资源不获得本地读取能力', () => {
  const html = renderToStaticMarkup(<MarkdownResources loadImage={async () => 'fixture'}>
    <MarkdownResources><AssistantContent text="![其他项目](artifacts/icon.svg)" /></MarkdownResources></MarkdownResources>);
  assert.match(html, /此图片地址暂不支持预览/); assert.doesNotMatch(html, /查看图片/);
});

test('历史工具兼容未知结果、失败与未结束活动；过程通知和生成状态可读', () => {
  const tools = projectIdeHistoryTools({ t: 'tools', rows: [
    { icon: 'read', text: 'custom：失败' }, { icon: 'read', text: '' }, { icon: 'read', text: '没有完成回执', path: 'main.py' },
  ] }, 3);
  assert.equal(tools[0].success, false); assert.equal(tools[1].name, '工具记录'); assert.equal(tools[2].success, undefined);
  const activities = projectIdeHistoryTools({ t: 'activity', activity: { entries: [
    { kind: 'tool', id: 'a', label: '未结束', status: 'running' },
    { kind: 'tool', id: 'b', label: '完成', status: 'completed' }, { kind: 'note', label: '普通记录' },
  ] } } as Session['messages'][number], 4);
  assert.equal(activities.length, 2); assert.equal(activities[0].success, undefined); assert.equal(activities[1].success, true);
  assert.deepEqual(projectIdeHistoryTools({ t: 'text', text: '正文' }, 0), []);
  const turn = applyEvents([], [{ type: 'turn' }, { type: 'text', text: '生成中' }, { type: 'error', message: '只读警告' }])[0];
  const html = renderTurn(turn, true);
  assert.match(html, /模型正在回复/); assert.match(html, /aria-label="收起过程"/); assert.match(html, /只读警告/);
  assert.equal((html.match(/assistant-turn-tail/g) ?? []).length, 1);
  assert.ok(html.indexOf('assistant-turn-tail') > html.indexOf('只读警告'));
  assert.match(html, /<\/footer><\/article>$/);
});

test('原生请求桥接正确处理成功、失败、迟到回执和有限超时', async context => {
  const previous = globalThis.window;
  let id = '';
  Object.assign(globalThis, { window: { codeghostPost: (message: { id: string }) => { id = message.id; } } });
  try {
    const success = request('fixture'); receiveReply({ id, data: { ok: true } }); assert.deepEqual(await success, { ok: true });
    const failed = request('fixture'); receiveReply({ id, error: '独立失败' }); await assert.rejects(failed, /独立失败/);
    receiveReply({ id: 'missing', data: {} });
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const expired = request('inspect'); const rejected = assert.rejects(expired, /超时/);
    context.mock.timers.tick(200_000); await rejected;
    receiveReply({ id, data: {} });
    Object.assign(globalThis, { window: {} }); post('read-only');
  } finally { context.mock.timers.reset(); Object.assign(globalThis, { window: previous }); }
});
