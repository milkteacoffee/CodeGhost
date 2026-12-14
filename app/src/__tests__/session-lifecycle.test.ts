import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseSessionMarkdown, safeSessionFileName, sessionToMarkdown } from '../api/sessionExport';
import { INTERRUPTED_RUN_NOTICE, recoverInterruptedSession } from '../api/sessionRecovery';
import type { Session } from '../data/types';
import { interruptPlan } from '../api/planLifecycle';
import { createPlanProgress } from '../api/planProgress';

const identity = { planId: 'plan-a', runId: 'run-a', attemptId: 'attempt-a' };
const progress = createPlanProgress({ ...identity, sessionId: 'session-a', workspace: 'D:/project', summary: '验收', status: 'approved', steps: [
  { id: 'step-0', text: '读取', acceptance: '独立读取结果检查通过', s: 'todo' },
  { id: 'step-1', text: '验证', acceptance: '对应验证退出码为零', s: 'todo' },
] });
assert(progress.incomplete());
assert.throws(() => createPlanProgress(1).update({ ...identity, stepId: 'step-0', status: 'doing' }), /不属于当前批准尝试/, '旧计划没有身份时不得接受外部填充身份');
assert.throws(() => progress.update({ ...identity, stepId: 'step-5', status: 'done', evidence: '完成' }));
assert.throws(() => progress.update({ ...identity, runId: 'other', stepId: 'step-0', status: 'doing' }));
assert.throws(() => progress.update({ ...identity, attemptId: 'old', stepId: 'step-0', status: 'doing' }));
assert.throws(() => progress.update({ stepId: 'step-0', status: 'doing' }));
assert.throws(() => progress.update({ ...identity, stepId: 'step-0', status: 'done' }));
assert.throws(() => progress.update({ ...identity, stepId: 'step-0', status: 'invalid' }));
progress.update({ ...identity, stepId: 'step-0', status: 'done', evidence: '读取结果已确认' });
progress.observe('read_file', true, '读取成功');
progress.update({ ...identity, stepId: 'step-0', status: 'done', evidence: '重复报告' });
assert(progress.incomplete(), '模型自报和任意工具成功都不能代替独立验收');
assert.equal(progress.snapshot().steps[0].s, 'doing');
progress.observe('read_file', true, '独立读取结果检查通过', true);
assert.equal(progress.snapshot().steps[0].s, 'done');
assert.equal(progress.snapshot().steps[1].s, 'todo', '同一步多次操作不推进下一步');
progress.update({ ...identity, stepId: 'step-1', status: 'done', evidence: '验证结果已记录' });
progress.observe('exec_command', false, '验证退出码1', true);
assert(progress.incomplete(), '失败验证不能被模型自报覆盖');
progress.observe('exec_command', true, '对应验证退出码0', true);
assert.equal(progress.incomplete(), false);

const stoppedPlan = interruptPlan({ summary: '多步修改', status: 'approved', steps: [
  { id: '1', text: '已写入', s: 'done' },
  { id: '2', text: '执行结果未知', s: 'doing' },
  { id: '3', text: '未开始', s: 'todo' },
] }, '检查工作区');
assert.equal(stoppedPlan.status, 'interrupted');
assert.deepEqual(stoppedPlan.steps.map(step => step.s), ['done', 'todo', 'todo']);
assert.equal(interruptPlan(stoppedPlan, '不能重复改写'), stoppedPlan);
for (const status of ['done', 'rejected'] as const) {
  const settled = { ...stoppedPlan, status };
  assert.equal(interruptPlan(settled, '不覆盖终态'), settled);
}

const session: Session = {
  id: 'work-1', title: '修复 / 登录', model: 'test-model', time: '12:00', status: 'done',
  badge: ['done', '完成'], meta: '完成', chips: [], files: [],
  messages: [{ t: 'user', text: '修复登录' }, { t: 'text', text: '已经完成' }],
};
const markdown = sessionToMarkdown(session);
assert(markdown.includes('# 修复 / 登录') && markdown.includes('## 用户') && markdown.includes('## CodeGhost'), '会话可导出完整 Markdown');
assert.equal(safeSessionFileName(session.title), '修复 _ 登录.md');
const imported = parseSessionMarkdown(markdown);
assert.equal(imported.title, session.title, '导入恢复会话标题');
assert.equal(imported.model, session.model, '导入恢复模型说明');
assert.deepEqual(imported.messages.map(message => [message.t, message.text]), [['user', '修复登录'], ['text', '已经完成']], '导入恢复用户和助手消息');
assert.throws(() => parseSessionMarkdown('# 普通文档\n\n没有会话消息'), /没有找到/, '普通 Markdown 不会被误当成 CodeGhost 会话');
assert.throws(() => parseSessionMarkdown('# 伪造\n\n## 用户\n\n不是导出记录'), /不是 CodeGhost/, '只有带导出元数据的记录才可导入');
assert.throws(() => parseSessionMarkdown(`# 过大\n\n- 导出时间：现在\n- 状态：完成\n\n---\n\n## 用户\n\n${'x'.repeat(128 * 1024 + 1)}`), /128 KB/, '单条超限消息被拒绝');

const interrupted = recoverInterruptedSession({
  ...session,
  status: 'run',
  attention: false,
  completedAt: '2026-09-01T00:00:00.000Z',
  badge: ['run', '执行中'],
  messages: [
    { t: 'tools', live: true, rows: [{ icon: 'edit', text: 'write_file', path: 'src/app.ts' }] },
    { t: 'plan', plan: { summary: '修改应用', status: 'approved', steps: [{ id: '1', text: '写文件', s: 'doing' }] } },
  ],
});
assert.equal(interrupted.status, 'err', '重启后运行中任务被标记为中断');
assert.equal(interrupted.attention, true, '中断的后台任务必须提醒用户检查');
assert.equal(interrupted.completedAt, undefined, '中断恢复不沿用旧轮次完成时间或伪造崩溃时间');
assert.equal(recoverInterruptedSession(session), session, '已完成任务不产生恢复提醒且保留原记录');
assert.equal(interrupted.messages[0]?.live, false, '实时工具卡收束为历史记录');
assert.equal(interrupted.messages[1]?.plan?.status, 'interrupted', '未完成计划不冒充用户取消，也不隐式继续');
assert.equal(interrupted.messages[1]?.plan?.steps[0]?.s, 'todo', '未知执行结果不冒充已跳过');
assert.equal(interrupted.messages.at(-1)?.text, INTERRUPTED_RUN_NOTICE, '会话显示安全恢复说明');
assert.equal(recoverInterruptedSession(interrupted), interrupted, '恢复过程幂等，不重复追加提示');

const staleSteps = recoverInterruptedSession({ ...session, messages: [{ t: 'steps', steps: [
  { text: '已经验证', s: 'done' }, { text: '执行未结束', s: 'doing' }, { text: '尚未开始', s: 'todo' },
] }] });
assert.equal(staleSteps.status, 'err', '即使会话状态写入滞后，也能发现残留运行步骤');
assert.deepEqual(staleSteps.messages[0].steps?.map(step => step.s), ['done', 'todo', 'todo'], '保留已完成证据，只把未知结果恢复为待处理');
assert.equal(recoverInterruptedSession(staleSteps), staleSteps, '步骤恢复同样幂等');

const root = path.resolve(process.cwd(), 'src');
const chat = fs.readFileSync(path.join(root, 'components/Chat.tsx'), 'utf8');
const sidebar = fs.readFileSync(path.join(root, 'components/Sidebar.tsx'), 'utf8');
const store = fs.readFileSync(path.join(root, 'store/store.tsx'), 'utf8');
assert(chat.includes('复制为新会话') && chat.includes('导出 Markdown') && chat.includes('重命名会话'), '会话菜单提供重命名、复制和导出');
assert(chat.includes('复制到隔离 Worktree') && chat.includes('gitCreateWorktree'), '会话可显式复制到独立 Git Worktree');
assert(chat.includes('管理 Git Worktree') && chat.includes('gitListWorktrees') && chat.includes('gitRemoveWorktree'), '会话可查看并安全清理 Git Worktree');
assert(chat.includes('主工作树不可移除') && chat.includes('存在未提交改动') && chat.includes('正有 Agent 任务运行'), 'Worktree 清理保护主目录、脏目录和运行中任务');
assert(chat.includes('MANAGE_SESSIONS') && chat.includes('此会话已归档，当前为只读'), '归档会话可恢复且只读');
assert(sidebar.includes('archivedSessions') && sidebar.includes('activeSessions'), '活动会话和历史归档分开展示');
assert(store.includes("case 'ARCHIVE_SESSION'") && store.includes('getLatestSession'), '归档状态持久化并安全切换活动会话');
assert(sidebar.includes('导入 CodeGhost 会话') && sidebar.includes('parseSessionMarkdown') && sidebar.includes('select: false') && sidebar.includes('setArchivedExpanded(true)'), '侧栏可通过系统文件选择器导入并默认归档会话');
assert(sidebar.includes('原工作区未授权') && !sidebar.includes('workspacePath: imported.sourceWorkspace'), '导入不会自动信任外部文档中的工作区路径');
assert(sidebar.includes('SESSION_SCROLL_TO_LATEST_EVENT') && chat.includes("window.addEventListener(SESSION_SCROLL_TO_LATEST_EVENT"), '重复选择当前会话也会显式定位到最新消息');
assert(chat.includes("status: 'run'") && chat.includes("status: 'done'") && chat.includes("status: 'err'"), '任务执行状态随真实生命周期持久化');
console.log('session lifecycle smoke: passed');
