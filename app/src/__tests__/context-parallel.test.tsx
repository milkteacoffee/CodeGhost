import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { measureContextUsage } from '../api/contextUsage';
import { createActivityStore } from '../api/agentActivity';
import { restoreActivity } from '../api/activityPersistence';
import { withSubAgentProgress, restoreSubAgentActions, subAgentModelLabel } from '../api/subAgentProgress';
import { SubAgentScheduler, type SubAgentTask } from '../api/subAgents';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import type { Session } from '../data/types';
const { ContextPopover, contextCacheRate } = await import('../components/ContextPopover');
const { ParallelAgentGrid } = await import('../components/ParallelAgentGrid');

test('实际子模型有界脱敏、持久化并在卡片可见，观察失败不吞真实回调', () => {
  assert.equal(subAgentModelLabel(undefined), undefined);
  for (const route of [{ providerId: '', model: 'm' }, { providerId: 'p', model: ' ' }, { providerId: 1, model: 'm' }]) {
    assert.equal(subAgentModelLabel(route as never), undefined);
  }
  const label = subAgentModelLabel({ providerId: 'p\n', model: 'm'.repeat(200) })!;
  assert.equal(label.length, 160); assert.ok(!label.includes('\n'));
  assert.ok(!subAgentModelLabel({ providerId: 'p', model: 'api_key=synthetic-secret' })!.includes('synthetic-secret'));
  const task: SubAgentTask = { id: 'actual', title: '资料摘要', instruction: '', workspacePath: 'D:/fixture', status: 'running' };
  let callbacks = 0;
  const observed = withSubAgentProgress(task, { providerId: 'p', model: 'main', onModelRequest: () => { callbacks++; } }, () => { throw Error('UI'); });
  observed.onModelRequest!(undefined);
  observed.onModelRequest!({ providerId: 'p', model: 'actual-small' } as never);
  assert.equal(callbacks, 2); assert.equal(task.modelRoute?.model, 'actual-small');
  const store = createActivityStore(), handle = store.begin('actual', 'D:/fixture');
  handle.subAgentUpdated('batch', task);
  const restored = restoreActivity(store.get('actual'))!;
  assert.equal(restored.entries.find(entry => entry.kind === 'subagent')?.subAgentModel, 'p · actual-small');
  assert.ok(renderToStaticMarkup(<ParallelAgentGrid entries={restored.entries} now={0} />).includes('actual-small'));
});

test('旧失败记录明确说明缺少分类，不把三种猜测展示成已定位原因', () => {
  const html = renderToStaticMarkup(<ParallelAgentGrid entries={[{ id: 1, kind: 'subagent', phase: 'reading', label: '旧子任务',
    status: 'failed', startedAt: 0, finishedAt: 4000,
    summary: '子任务未完成：执行异常、权限阻断或预算耗尽；以主任务回复为准' }]} now={4000} />);
  assert.ok(html.includes('旧记录未保存具体失败分类'));
  assert.ok(html.includes('不会自动重跑任务'));
  assert.ok(!html.includes('执行异常、权限阻断或预算耗尽'));
});

test('缓存仅使用合法供应商回传，缺字段/估算/错误分母不造数字', () => {
  assert.equal(contextCacheRate({ inputTokens: 1000, outputTokens: 1, cacheReadTokens: 936 }), 93.6);
  assert.equal(contextCacheRate({ inputTokens: 1000, outputTokens: 1, cacheReadTokens: 0 }), 0);
  for (const usage of [undefined, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    { inputTokens: 100, outputTokens: 0 }, { inputTokens: 100, outputTokens: 0, cacheReadTokens: 101 },
    { inputTokens: 100, outputTokens: 0, cacheReadTokens: -1 }, { inputTokens: 100, outputTokens: 0, cacheReadTokens: 1.5 },
    { inputTokens: 100, outputTokens: 0, cacheReadTokens: 50, estimated: true }]) assert.equal(contextCacheRate(usage), undefined);
});

test('卡片提供分类、总览、真实缓存和有边界的手动整理；未知不显示0', () => {
  const snapshot = measureContextUsage([{ role: 'user', content: '项目内容' }, { role: 'system', content: '规则' }], []);
  const html = renderToStaticMarkup(<ContextPopover snapshot={snapshot} total={787000} limit={1000000}
    cacheUsage={{ inputTokens: 1000, outputTokens: 1, cacheReadTokens: 936 }} onCompact={() => { throw new Error('SSR不得调用模型'); }} />);
  assert.ok(html.includes('78.7万') && html.includes('100万') && html.includes('78.7%'));
  assert.ok(html.includes('93.6%') && html.includes('消息') && html.includes('MCP 工具'));
  assert.ok(html.includes('可能产生模型用量') && html.includes('可能省略细节'));
  const unknown = renderToStaticMarkup(<ContextPopover limit={0} compactReason="任务运行中" />);
  assert.ok(unknown.includes('占用暂不可用') && unknown.includes('未回传') && unknown.includes('disabled'));
  const pending = renderToStaticMarkup(<ContextPopover snapshot={{ ...snapshot, source: 'saved-history', pendingHistory: true }} limit={1000} />);
  assert.ok(pending.includes('历史尚待恢复') && pending.includes('—'));
});

test('真实缓存计数随会话迁移保留，越界值不恢复成命中率', () => {
  const session: Session = { id: 'cache-session', title: '合成会话', model: 'fixture', time: '2026-11-24',
    status: 'done', badge: ['done', '已完成'], meta: '', files: [], chips: [], messages: [
      { t: 'agent', text: '检查记录', usage: { inputTokens: 1000, outputTokens: 10, cacheReadTokens: 936, cacheWriteTokens: 20 } },
      { t: 'agent', text: '未知记录', usage: { inputTokens: 100, outputTokens: 0, cacheReadTokens: 200 } },
    ] };
  const restored = parsePortableSession(sessionToPortableJson(session));
  assert.equal(restored.messages[0].usage?.cacheReadTokens, 936);
  assert.equal(restored.messages[0].usage?.cacheWriteTokens, 20);
  assert.equal(contextCacheRate(restored.messages[0].usage), 93.6);
  assert.equal(contextCacheRate(restored.messages[1].usage), undefined);
});

test('子任务动作有界脱敏，保留失败摘录；展示异常不改变真实回调', () => {
  const task: SubAgentTask = { id: 'read', title: '调研', instruction: '不保存这段指令', workspacePath: 'D:/fixture', status: 'running' };
  let starts = 0, ends = 0;
  const options = withSubAgentProgress(task, { providerId: 'fixture', model: 'fixture', maxIterations: 1,
    onToolStart: () => { starts++; }, onToolCall: () => { ends++; } }, () => { throw new Error('合成UI故障'); });
  for (let index = 0; index < 10; index++) {
    const tool = { id: String(index), name: 'exec_command', arguments: { cmd: 'npm', args: ['test', '--token', 'synthetic-secret'] } };
    options.onToolStart!(tool); options.onToolCall!(tool, { success: false, result: { stdout: 'x'.repeat(1100), stderr: 'y'.repeat(600) } });
  }
  assert.equal(starts, 10); assert.equal(ends, 10); assert.equal(task.actions?.length, 8); assert.equal(task.omittedActions, 2);
  assert.ok(!JSON.stringify(task.actions).includes('synthetic-secret'));
  assert.equal(task.actions?.at(-1)?.command?.stdout?.length, 1000);
  assert.equal(task.actions?.at(-1)?.command?.stderr?.length, 500);
  assert.equal(task.actions?.at(-1)?.command?.truncated, true);
  assert.deepEqual(restoreSubAgentActions(null), []);
  assert.deepEqual(restoreSubAgentActions([{}, { tool: 'read_file', status: 'bogus' }]), []);
  const read = { id: 'read-file', name: 'read_file', arguments: { path: 'src/a.ts' } };
  options.onToolCall!(read, { success: true, result: '不应保存文件正文' });
  options.onToolStart!(read); options.onToolCall!(read, { success: true, result: '不应保存文件正文' });
  assert.equal(task.actions?.at(-1)?.target, 'src/a.ts'); assert.ok(!JSON.stringify(task.actions).includes('不应保存文件正文'));
  const empty = { id: 'empty', name: 'exec_command', arguments: { cmd: 'node' } };
  options.onToolStart!(empty); options.onToolCall!(empty, { success: true, result: '非结构化输出不保存' });
  assert.equal(task.actions?.at(-1)?.status, 'completed');
  assert.deepEqual(restoreSubAgentActions([null, { tool: 'read_file', status: 'running', target: 42 }]), [{ tool: 'read_file', status: 'running', target: undefined, command: undefined }]);
});

test('动作更新绑定批次并持久化，重开运行态收束，不把写子任务标成只读', () => {
  let now = 1000;
  const store = createActivityStore(() => now), handle = store.begin('parallel', 'D:/fixture');
  const task: SubAgentTask = { id: 'one', title: '测试生成', instruction: 'secret instruction', workspacePath: 'D:/fixture', paths: ['test.ts'], status: 'running' };
  const options = withSubAgentProgress(task, { providerId: 'fixture', model: 'fixture', maxIterations: 1 }, () => handle.subAgentUpdated('batch', task));
  handle.subAgentUpdated('batch', task); now++;
  const tool = { id: 'one', name: 'exec_command', arguments: { cmd: 'npm', args: ['test'] } };
  options.onToolStart!(tool);
  const entry = store.get('parallel')!.entries.find(item => item.kind === 'subagent')!;
  assert.equal(entry.subAgentWrites, true); assert.match(entry.subAgentActions![0].command!.command, /npm/);
  assert.ok(!JSON.stringify(entry).includes('secret instruction'));
  const restored = restoreActivity(store.get('parallel'))!.entries.find(item => item.kind === 'subagent')!;
  assert.equal(restored.status, 'interrupted'); assert.equal(restored.subAgentActions![0].status, 'interrupted');
  const markup = renderToStaticMarkup(<ParallelAgentGrid entries={[entry, { ...restored, id: 9, taskKey: 'two' }]} now={now + 2000} />);
  assert.ok(markup.includes('2 个子 Agent') && markup.includes('1 运行中') && markup.includes('隔离写入'));
  assert.ok(markup.includes('npm') && !markup.includes('大幅缩短') && !markup.includes('success'));
  assert.equal((markup.match(/<details/g) ?? []).length, 2); assert.ok(!markup.includes('<details open'));
  assert.equal(renderToStaticMarkup(<ParallelAgentGrid entries={[]} now={now} />), '');
  const variants = ['pending', 'blocked', 'completed', 'failed', 'interrupted'].map((status, index) => ({
    ...entry, id: index + 20, taskKey: undefined, status: status as typeof entry.status, subAgentWrites: false,
    finishedAt: index > 1 ? 5000 : undefined, subAgentOmittedActions: index === 0 ? 2 : 0,
    subAgentActions: [{ tool: 'exec_command', status: index === 0 ? 'running' as const : index === 1 ? 'failed' as const : 'completed' as const,
      command: { command: 'npm test', cwd: 'D:/fixture', stdout: '测试输出', stderr: '测试错误', truncated: true } }],
  }));
  const all = renderToStaticMarkup(<ParallelAgentGrid entries={[...variants,
    { ...entry, id: 99, taskKey: 'none', subAgentActions: undefined, subAgentOmittedActions: 2 },
    { ...entry, id: 100, taskKey: 'read', subAgentActions: [{ tool: 'read_file', target: 'src/read.ts', status: 'interrupted' }] },
    { ...entry, id: 101, taskKey: 'stderr', subAgentActions: [{ tool: 'exec_command', status: 'completed',
      command: { command: 'node', cwd: 'D:/fixture', stderr: '仅标准错误', truncated: false } }] },
  ]} now={6000} />);
  assert.ok(all.includes('等待依赖或调度') && all.includes('较早 2 项动作') && all.includes('有界摘录') && all.includes('测试输出'));
  assert.ok(all.includes('只读任务'));
});

test('既有调度器真实重叠执行三项，进度来自各自工具事件且结果正常回收', { timeout: 5000 }, async () => {
  let started = 0, release!: () => void, allStarted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { allStarted = resolve; });
  const observed: SubAgentTask[] = [];
  const scheduler = new SubAgentScheduler({ readOnly: true, maxParallelRuns: 3,
    onTaskUpdate: task => observed.push(structuredClone(task)),
    executor: async (_instruction, options) => {
      const tool = { id: String(started), name: 'read_file', arguments: { path: 'src/read.ts' } };
      options.onToolStart!(tool); if (++started === 3) allStarted();
      await gate; options.onToolCall!(tool, { success: true, result: '文件正文不进入进度' });
      return { text: '已核对', thinking: '', providerId: 'fixture', model: 'fixture', usage: { inputTokens: 1, outputTokens: 1 },
        usageByRoute: [], contextTokens: 1, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };
    } });
  scheduler.addTasks(['a', 'b', 'c'].map(id => ({ id, title: id, instruction: id, workspacePath: 'D:/fixture' })));
  const running = scheduler.run(() => ({ providerId: 'fixture', model: 'fixture', maxIterations: 1 }));
  await ready; assert.equal(started, 3); assert.equal(scheduler.listTasks().filter(task => task.status === 'running').length, 3);
  release(); const result = await running;
  assert.ok(result.every(task => task.status === 'completed' && task.actions?.[0].status === 'completed'));
  assert.ok(observed.some(task => task.status === 'running' && task.actions?.[0].status === 'running'));
});
