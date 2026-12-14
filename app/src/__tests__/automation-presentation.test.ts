import assert from 'node:assert/strict';
import test from 'node:test';
import { automationDateLabel, automationTaskStatus, filterAutomationTasks, latestScheduledRuns } from '../api/scheduledTaskPresentation';
import type { ScheduledRun, ScheduledTask } from '../api/scheduledTaskTypes';

const task: ScheduledTask = { id: 'one', name: '检查代码', prompt: '检查改动', workspace: 'D:/fixture/demo', model: 'Model-A', providerId: 'fixture',
  enabled: true, timeZone: 'Asia/Shanghai', nextRunAt: 100, updatedAt: 1, schedule: { kind: 'daily', time: '09:00' }, budget: 1, timeoutMinutes: 5, allowWrite: false };
const run: ScheduledRun = { id: 'run-one', taskId: 'one', taskName: task.name, status: 'succeeded', startedAt: 1, scheduledAt: 1, summary: '完成' };

test('真实执行优先，已启用计划不被上次失败永久染红', () => {
  assert.equal(automationTaskStatus(task), 'scheduled');
  assert.equal(automationTaskStatus(task, { ...run, status: 'running' }), 'running');
  assert.equal(automationTaskStatus({ ...task, enabled: false }, { ...run, status: 'running' }), 'running');
  assert.equal(automationTaskStatus(task, { ...run, status: 'failed' }), 'scheduled');
  assert.equal(automationTaskStatus({ ...task, enabled: false }, { ...run, status: 'failed' }), 'failed');
  assert.equal(automationTaskStatus({ ...task, enabled: false }, { ...run, status: 'interrupted' }), 'failed');
});

test('暂停、跳过、取消与单次成功分别呈现，不把成功当失败', () => {
  const paused = { ...task, enabled: false };
  assert.equal(automationTaskStatus(paused), 'paused');
  for (const status of ['skipped', 'cancelled', 'succeeded'] as const) assert.equal(automationTaskStatus(paused, { ...run, status }), 'paused');
  const once = { ...paused, schedule: { kind: 'once' as const, at: 100 }, nextRunAt: null };
  assert.equal(automationTaskStatus(once, run), 'completed');
  assert.equal(automationTaskStatus(once), 'paused');
  assert.equal(automationTaskStatus({ ...once, nextRunAt: 100 }, run), 'paused');
});

test('最新记录不依赖数组顺序，真实运行记录不被旧完成记录遮盖', () => {
  assert.equal(latestScheduledRuns([]).size, 0);
  const newer = { ...run, id: 'new', startedAt: 20 };
  assert.equal(latestScheduledRuns([run, newer]).get('one')?.id, 'new');
  assert.equal(latestScheduledRuns([newer, run]).get('one')?.id, 'new');
  const active = { ...run, id: 'active', status: 'running' as const };
  assert.equal(latestScheduledRuns([active, newer]).get('one')?.id, 'active');
  assert.equal(latestScheduledRuns([newer, active]).get('one')?.id, 'active');
});

test('搜索覆盖名称、指令、目录和模型，筛选保留原始数据', () => {
  const paused = { ...task, id: 'paused', enabled: false };
  const failed = { ...paused, id: 'failed' };
  const tasks = [task, paused, failed];
  const latest = latestScheduledRuns([{ ...run, taskId: 'failed', status: 'failed' }]);
  for (const query of ['', '检查代码', '改动', 'DEMO', ' model-a ']) assert.equal(filterAutomationTasks({ tasks, latest, query, filter: 'all' }).length, 3);
  for (const [filter, expected] of [['enabled', 'one'], ['paused', 'paused'], ['failed', 'failed']] as const) {
    assert.deepEqual(filterAutomationTasks({ tasks, latest, query: '', filter }).map(item => item.id), [expected]);
  }
  assert.equal(filterAutomationTasks({ tasks, latest, query: '不存在', filter: 'all' }).length, 0);
  assert.equal(filterAutomationTasks({ tasks: [], latest, query: '', filter: 'all' }).length, 0);
  assert.equal(tasks.length, 3);
  assert.notEqual(filterAutomationTasks({ tasks, latest, query: '', filter: 'all' }), tasks);
});

test('下次执行时间使用可读本地时间，不返回原始时间戳', () => {
  const label = automationDateLabel(new Date(2026, 10, 16, 9, 30).getTime());
  assert.match(label, /11.*16.*09:30/);
});
