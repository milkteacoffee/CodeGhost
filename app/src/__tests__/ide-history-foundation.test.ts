import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import type { Message, Session } from '../data/types';
import { inspectIdeHistorySource, inspectIdeSessionHistory } from '../api/ideInspection';
import { applyEvents, type ExecutionEvent, type TurnPhase } from '../ideWorkbench/protocol';
import { sessionTurnFixture } from './sessionTurnFixture';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const workspace = 'D:/fixture/ide-history-foundation';
const session = (messages: Message[], id = 'ide-foundation'): Session => ({ ...sessionTurnFixture(), id, status: 'done', workspacePath: workspace, messages });
const revision = 'native:' + 'f'.repeat(64);
const sourceId = (id: string, index: number, digest: string) => `${hash(id)}:${index}:${digest}`;

test('IDE before跨30条页拼接同turn孤立思考/工具/回复，稳定身份不依赖重排id', async () => {
  const value = session([{ t: 'user', id: 'goal', text: '目标' },
    ...Array.from({ length: 34 }, (_, index) => ({ t: 'thinking' as const, id: 'think-' + index, thinking: '摘要' })),
    { t: 'text', id: 'result', text: '结论' }]);
  const latest = await inspectIdeSessionHistory(value, undefined, {}, revision);
  assert.equal(latest.messages.length, 30); assert.equal(latest.before, 6);
  const orphan = applyEvents([], [{ type: 'history', data: latest }]);
  assert.equal(orphan.length, 1); assert.equal(orphan[0].text, '');
  assert.equal(orphan[0].truncated, false);
  const identity = orphan[0].identity;
  const earlier = await inspectIdeSessionHistory(value, latest.before!, {}, revision);
  const stitched = applyEvents(orphan, [{ type: 'history', data: earlier, prepend: true }]);
  assert.equal(stitched.length, 1); assert.equal(stitched[0].identity, identity);
  assert.equal(stitched[0].text, '目标'); assert.match(stitched[0].reply, /结论/);
  assert.equal(stitched[0].historySources?.length, 36);
  assert.equal(stitched[0].sourceStart, 0); assert.equal(stitched[0].sourceEnd, 36);
  const another = applyEvents(stitched, [{ type: 'history', data: { ...earlier, sessionId: 'outside' }, prepend: true }]);
  assert.equal(another.length, 1); assert.equal(another[0].sessionId, value.id);
  const stale = applyEvents(stitched, [{ type: 'history', data: { ...earlier, revision: 'stale' }, prepend: true }]);
  assert.equal(stale.length, 1); assert.equal(stale[0].revision, revision);
});

test('历史截断标记和来源不丢失；无落盘证明不承诺可恢复，before不伪装单消息已完整', async () => {
  const value = session([{ t: 'text', id: 'large', text: '中'.repeat(60_000) }]);
  const page = await inspectIdeSessionHistory(value, undefined, {});
  assert.equal(page.messages[0].truncated, true); assert.equal(page.messages[0].sourceRecoverable, false);
  assert.equal(page.before, null);
  const turn = applyEvents([], [{ type: 'history', data: page }])[0];
  assert.equal(turn.truncated, true); assert.equal(turn.historySources?.[0].sourceRecoverable, false);
  const persisted = await inspectIdeSessionHistory(value, undefined, {}, revision);
  assert.equal(persisted.messages[0].sourceRecoverable, true);
  assert.match(persisted.messages[0].sourceId!, new RegExp(`^${hash(value.id)}:0:`));
  const clippedActivity = await inspectIdeSessionHistory(session([{ t: 'tools', rows: Array.from({ length: 25 }, () => ({ icon: 'read' as const, text: 'read_file：成功' })) }]), undefined, {});
  assert.equal(applyEvents([], [{ type: 'history', data: clippedActivity }])[0].truncated, true);
});

test('回源要求宿主project/session/revision/source位置摘要严格匹配，调用既有read每次仅一片', async () => {
  const digest = 'a'.repeat(64);
  const value = session([{ t: 'text', id: 'saved', historyRef: { sessionId: 'ide-foundation', page: 'b'.repeat(64), index: 0, position: 0, digest } }]);
  const id = sourceId(value.id, 0, digest);
  const request = { sessionId: value.id, revision, sourceId: id, sourceIndex: 0, offset: 0 };
  let calls = 0;
  const deps = { workspace, readSource: async (path: string, target: string, source: string, offset = 0) => {
    calls++; assert.equal(path, workspace); assert.equal(target, value.id); assert.equal(source, id); assert.equal(offset, 0);
    return { sourceId: id, content: 'Authorization: Bearer fixture-secret-123456', offset: 0, totalChars: 43, nextOffset: null, trust: 'fixture' };
  } };
  const raw = 'Authorization: Bearer fixture-secret-123456';
  deps.readSource = async () => { calls++; return { sourceId: id, content: raw, offset: 0, totalChars: [...raw].length, nextOffset: null, trust: 'fixture' }; };
  const chunk = await inspectIdeHistorySource(value, request, deps, revision);
  assert.equal(chunk.operation, 'history-source'); assert.equal(chunk.sourceDigest, digest);
  assert.doesNotMatch(chunk.content, /fixture-secret/); assert.equal(chunk.nextOffset, null); assert.equal(calls, 1);
  for (const patch of [{ sessionId: 'outside' }, { revision: 'old' }, { sourceIndex: 1 }, { sourceIndex: -1 }, { offset: -1 },
    { sourceId: sourceId('outside', 0, digest) }, { sourceId: sourceId(value.id, 0, 'c'.repeat(64)) }]) {
    await assert.rejects(inspectIdeHistorySource(value, { ...request, ...patch }, deps, revision));
  }
  await assert.rejects(inspectIdeHistorySource(value, request, { ...deps, workspace: workspace + '-outside' }, revision), /宿主当前项目/);
  assert.equal(calls, 1, '身份验证失败不读原文');
  await assert.rejects(inspectIdeHistorySource(session([{ t: 'text', text: '未保存片段' }]), request, deps, revision), /未提供可验证/);
  await assert.rejects(inspectIdeHistorySource(value, request, { workspace, readSource: async () => { throw new Error('来源内容已变化'); } }, revision), /已变化/);
});

test('JSON回源脱敏覆盖转义引号、双重序列化、换行和Bearer，同时保留非敏感原文', async () => {
  for (const secret of ['password="synthetic-credential-789"', String.raw`password=\"synthetic-credential-789\"`,
    '说明\npassword="synthetic-credential-789"\n结束', 'Authorization: Bearer synthetic-credential-789',
    JSON.stringify({ password: 'synthetic-credential-789' }), 'https://synthetic-user:synthetic-credential-789@example.invalid/path',
    String.raw`\u0070assword=\"synthetic-credential-789\"`]) {
    const message: Message = { t: 'text', id: 'escaped', text: secret };
    const value = session([message]);
    const source = (await inspectIdeSessionHistory(value, undefined, {}, revision)).messages[0];
    const raw = JSON.stringify(message);
    let calls = 0;
    const chunk = await inspectIdeHistorySource(value, { sessionId: value.id, revision, sourceId: source.sourceId, sourceIndex: 0 }, {
      workspace, readSource: async () => { calls++; return { sourceId: source.sourceId!, content: raw, offset: 0,
        totalChars: [...raw].length, nextOffset: null, trust: 'fixture' }; },
    }, revision);
    assert.doesNotMatch(chunk.content, /synthetic-credential|789/, secret);
    assert.equal(chunk.nextOffset, null); assert.equal(calls, 1);
  }
  const message: Message = { t: 'text', id: 'plain', text: '普通原文🦀 / 路径 "quotes"\n下一行' };
  const value = session([message]);
  const source = (await inspectIdeSessionHistory(value, undefined, {}, revision)).messages[0];
  const raw = JSON.stringify(message);
  const chunk = await inspectIdeHistorySource(value, { sessionId: value.id, revision, sourceId: source.sourceId, sourceIndex: 0 }, {
    workspace, readSource: async () => ({ sourceId: source.sourceId!, content: raw, offset: 0,
      totalChars: [...raw].length, nextOffset: null, trust: 'fixture' }),
  }, revision);
  assert.equal(chunk.content, raw); assert.equal(chunk.totalChars, [...raw].length);
});

test('JSON凭据跨12k和UTF16展示边界不泄露，顺序游标不依赖脱敏长度且每次仅读一片', async () => {
  for (const boundary of [11_880, 11_895, 11_900, 11_995]) {
    for (const marker of ['password="', 'Authorization: Bearer ', 'https://user:']) {
    const message: Message = { t: 'text', id: 'boundary-' + boundary, text: '🦀正常 '.repeat(10) };
    const prefixLength = boundary - JSON.stringify(message).length + 2;
    message.text += 'x'.repeat(prefixLength) + marker + 'synthetic-credential-789 '.repeat(600) + '" safe-end';
    const value = session([message]);
    const source = (await inspectIdeSessionHistory(value, undefined, {}, revision)).messages[0];
    const points = [...JSON.stringify(message)];
    let offset: number | null = 0, calls = 0, pages = 0;
    while (offset !== null) {
      const expectedOffset = offset;
      const chunk = await inspectIdeHistorySource(value, { sessionId: value.id, revision, sourceId: source.sourceId, sourceIndex: 0, offset }, {
        workspace, readSource: async (_path, _session, id, at = 0) => {
          calls++; assert.equal(at, expectedOffset);
          const content = points.slice(at, at + 12_000).join('');
          return { sourceId: id, content, offset: at, totalChars: points.length,
            nextOffset: at + [...content].length < points.length ? at + [...content].length : null, trust: 'fixture' };
        },
      }, revision);
      pages++;
      assert.equal(calls, pages); assert.ok(chunk.content.length <= 12_000);
      assert.doesNotMatch(chunk.content, /synthetic|credential|789/);
      if (chunk.nextOffset !== null) assert.ok(chunk.nextOffset > expectedOffset && chunk.nextOffset <= expectedOffset + 12_000);
      offset = chunk.nextOffset;
    }
    assert.ok(pages >= 3);
    }
  }
});

test('非敏感JSON跨片与Unicode原文完全保留，游标按codepoint而非UTF16计算', async () => {
  const message: Message = { t: 'text', id: 'unicode-plain', text: '中🦀文 "引用"\n'.repeat(2500) };
  const value = session([message]);
  const source = (await inspectIdeSessionHistory(value, undefined, {}, revision)).messages[0];
  const raw = JSON.stringify(message), points = [...raw];
  let offset: number | null = 0, reconstructed = '', calls = 0;
  while (offset !== null) {
    const at: number = offset;
    let consumed = 0, units = 0;
    for (const point of points.slice(at, at + 12_000)) {
      if (units + point.length > 11_900) break;
      consumed++; units += point.length;
    }
    const chunk = await inspectIdeHistorySource(value, { sessionId: value.id, revision, sourceId: source.sourceId, sourceIndex: 0, offset: at }, {
      workspace, readSource: async (_path, _session, id, cursor = 0) => {
        calls++; assert.equal(cursor, at);
        return { sourceId: id, offset: cursor, content: points.slice(cursor, cursor + 12_000).join(''), totalChars: points.length,
          nextOffset: cursor + 12_000 < points.length ? cursor + 12_000 : null, trust: 'fixture' };
      },
    }, revision);
    assert.equal(chunk.content, points.slice(at, at + consumed).join(''));
    assert.equal(chunk.nextOffset, at + consumed < points.length ? at + consumed : null);
    reconstructed += chunk.content; offset = chunk.nextOffset;
  }
  assert.equal(reconstructed, raw); assert.ok(calls > 1);
  // 新宿主请求/CLI 进程没有缓存时不猜测前置词法语境，当前片保守隐藏，仍只读一次。
  const changedRevision = 'native:' + 'e'.repeat(64);
  const unknown = await inspectIdeHistorySource(value, { sessionId: value.id, revision: changedRevision,
    sourceId: source.sourceId, sourceIndex: 0, offset: 7 }, {
    workspace, readSource: async () => ({ sourceId: source.sourceId!, offset: 7, content: points.slice(7, 12_007).join(''),
      totalChars: points.length, nextOffset: 12_007, trust: 'fixture' }),
  }, changedRevision);
  assert.match(unknown.content, /分片语境未知/); assert.doesNotMatch(unknown.content, /中🦀文/);
});

test('原生offset按codepoint、每片展示受限，非法分片/游标拒绝且不标记截断片段为完整', async () => {
  const value = session([{ t: 'text', id: 'unicode', text: '🦀'.repeat(15_000) }]);
  const projected = await inspectIdeSessionHistory(value, undefined, {}, revision);
  const source = projected.messages[0];
  const request = { sessionId: value.id, revision, sourceId: source.sourceId, sourceIndex: 0, offset: 0 };
  const raw = '🦀'.repeat(12_000);
  const deps = { workspace, readSource: async () => ({ sourceId: source.sourceId!, offset: 0, content: raw, totalChars: 15_000, nextOffset: 12_000, trust: 'fixture' }) };
  const chunk = await inspectIdeHistorySource(value, request, deps, revision);
  assert.equal(chunk.nextOffset, 5950); assert.ok(chunk.content.length <= 12_000); assert.equal(chunk.truncated, true);
  for (const patch of [{ nextOffset: 1 }, { offset: 1 }, { totalChars: 2 }, { sourceId: 'wrong' }, { content: 'x'.repeat(12_001) }]) {
    await assert.rejects(inspectIdeHistorySource(value, request, { workspace, readSource: async () => ({ ...await deps.readSource(), ...patch }) }, revision), /分片或游标/);
  }
});

test('result与finished明确停止/待验证/审批/未知绝不映射done；成功finished不抹result事实', () => {
  const cases: Array<[ExecutionEvent, TurnPhase]> = [
    [{ type: 'result' }, 'attention'], [{ type: 'finished' }, 'attention'],
    [{ type: 'result', success: false, exitCode: 5 }, 'stopped'],
    [{ type: 'finished', success: true, message: '任务已停止；已发生的文件操作不会自动撤销' }, 'stopped'],
    [{ type: 'result', success: true, failureKind: 'stop_unconfirmed' }, 'attention'],
    [{ type: 'result', success: true, verification: { status: 'not-run' } }, 'attention'],
    [{ type: 'result', success: true, payload: { completion: { incomplete: true, label: '待验证' } } }, 'attention'],
    [{ type: 'result', success: true, status: 'pending-approval' }, 'approval'],
    [{ type: 'result', success: true, status: 'unknown' }, 'attention'],
    [{ type: 'result', success: true, verification: { status: 'failed' } }, 'error'],
  ];
  for (const [event, phase] of cases) {
    const turn = applyEvents([], [{ type: 'turn' }, event])[0];
    assert.equal(turn.phase, phase, JSON.stringify(event));
    if (event.type === 'result') assert.equal(applyEvents([turn], [{ type: 'finished', success: true }])[0].phase, phase);
  }
  const approved = applyEvents([], [{ type: 'turn' }, { type: 'notice', kind: 'plan-review' },
    { type: 'notice', kind: 'plan-progress', plan: { summary: '', status: 'approved', steps: [] } },
    { type: 'text', text: '结果' }, { type: 'result', success: true }]);
  assert.equal(approved[0].phase, 'done', '明确审批解除后正常继续');
});

test('迟到approval/plan-review/approved不能解除任何终态，运行中的明确approved仍可继续', () => {
  const controls: ExecutionEvent[] = [{ type: 'approval' }, { type: 'notice', kind: 'plan-review' },
    { type: 'notice', kind: 'plan-progress', plan: { summary: '', status: 'approved', steps: [] } }];
  const terminals: ExecutionEvent[] = [{ type: 'result', success: true }, { type: 'result', success: false },
    { type: 'result' }, { type: 'result', status: 'pending-approval', success: true },
    { type: 'stopping' }, { type: 'stopped' }, { type: 'notice', status: 'attention' },
    { type: 'finished', success: true }, { type: 'finished', success: false }];
  for (const terminal of terminals) {
    const initial = applyEvents([], [{ type: 'turn' }, terminal]);
    for (const control of controls) {
      const late = applyEvents(initial, [control]);
      assert.equal(late[0].phase, initial[0].phase, JSON.stringify([terminal, control]));
      assert.equal(late[0].resultPhase, initial[0].resultPhase);
    }
    assert.equal(applyEvents(initial, controls)[0].phase, initial[0].phase);
  }
  const waiting = applyEvents([], [{ type: 'turn' }, { type: 'approval' }]);
  assert.equal(waiting[0].phase, 'approval');
  const approved = applyEvents(waiting, [controls[2]]);
  assert.equal(approved[0].phase, 'thinking');
  assert.equal(applyEvents(approved, [{ type: 'text', text: '继续' }, { type: 'result', success: true }])[0].phase, 'done');
});

test('原生保存的longDevelopment pause历史为attention并保留投影；非pause和真实完成仍为done', async () => {
  const base = { targetMs: 60_000, elapsedMs: 10_000, stages: 1, lastDevelopmentMs: 5000 };
  const cases: Array<[Message['longDevelopment'], TurnPhase]> = [
    ...(['no-progress', 'tools-unavailable', 'archive-limit', 'duration-unmet'] as const).map(pause => [{ ...base, pause }, 'attention'] as [Message['longDevelopment'], TurnPhase]),
    [base, 'done'], [{ ...base, elapsedMs: 60_000 }, 'done'], [undefined, 'done'],
  ];
  for (const [longDevelopment, phase] of cases) {
    const page = await inspectIdeSessionHistory(session([{ t: 'user', id: 'goal', text: '目标' },
      { t: 'text', id: 'saved', text: '已保存结果', longDevelopment }]), undefined, {}, revision);
    assert.equal(page.messages[1].phase, phase);
    assert.deepEqual(page.messages[1].longDevelopment, longDevelopment && { ...longDevelopment, pause: longDevelopment.pause });
    const turn = applyEvents([], [{ type: 'history', data: page }])[0];
    assert.equal(turn.phase, phase); assert.deepEqual(turn.longDevelopment, page.messages[1].longDevelopment);
  }
});

test('终态/停止中之后迟到text/thinking/tool只更新证据不复活动态相；runtime身份稳定且不同轮唯一', () => {
  const terminals: ExecutionEvent[] = [{ type: 'result', success: true }, { type: 'result', exitCode: 5, success: false },
    { type: 'result' }, { type: 'result', success: false }, { type: 'stopping' }, { type: 'stopped' },
    { type: 'notice', status: 'attention' }];
  for (const terminal of terminals) {
    const first = applyEvents([], [{ type: 'turn' }, terminal]);
    const identity = first[0].identity;
    const late = applyEvents(first, [{ type: 'text', text: '迟到文本' }, { type: 'thinking', text: '迟到摘要' },
      { type: 'activity', stepId: 'late', tool: 'read_file' }, { type: 'tool', stepId: 'late', success: true, tool: 'read_file' }]);
    assert.equal(late[0].phase, first[0].phase, JSON.stringify(terminal));
    assert.equal(late[0].identity, identity); assert.equal(late[0].tools.length, 1);
    assert.equal(first[0].tools.length, 0, '不可变更新');
  }
  const a = applyEvents([], [{ type: 'turn' }, { type: 'session', sessionId: 'saved' }, { type: 'start', at: '2026-12-08T00:00:00Z' }]);
  const b = applyEvents(a, [{ type: 'turn' }]);
  assert.notEqual(b[0].identity, b[1].identity); assert.equal(b[0].sessionId, 'saved');
});
