import assert from 'node:assert/strict';
import fs from 'node:fs';
import { collectSessionTasks, sessionMessageDomId } from '../api/sessionTasks';
import { recoverInterruptedSession } from '../api/sessionRecovery';
import type { Session } from '../data/types';

const sidebar = fs.readFileSync('src/components/Sidebar.tsx', 'utf8');
const chat = fs.readFileSync('src/components/Chat.tsx', 'utf8');
const types = fs.readFileSync('src/data/types.ts', 'utf8');

const session: Session = {
  id: 'work-current', title: '当前对话', model: 'model', time: '12:00', status: 'done',
  badge: ['done', '已完成'], meta: '', chips: [], files: [],
  messages: [
    { t: 'tools', rows: [{ icon: 'read', text: '读取文件' }] },
    { t: 'plan', time: '12:01', plan: { summary: '待用户确认', status: 'pending', steps: [{ id: '1', text: '确认范围', s: 'todo' }] } },
    { t: 'plan', time: '12:02', plan: { summary: '已经完成', status: 'done', steps: [{ id: '1', text: '完成修改', s: 'done' }] } },
  ],
};
const tasks = collectSessionTasks(session);
assert.deepEqual(tasks.map(task => task.title), ['已经完成'], '只投影当前会话最新计划');
assert.deepEqual(tasks.map(task => task.status), ['completed']);
assert.equal(collectSessionTasks(session, '待用户').length, 0, '搜索不复活历史计划');
assert.deepEqual(collectSessionTasks(undefined), [], '没有当前会话时返回空任务列表');
assert.equal(sessionMessageDomId(2), 'session-message-2');
const recovered = recoverInterruptedSession({ ...session, status: 'run', messages: [
  { t: 'steps', steps: [{ text: '检查结果未知', s: 'doing' }] },
] });
assert.equal(collectSessionTasks(recovered)[0].status, 'pending', '重启后的步骤不能继续显示执行中或误报完成');

const navigation = fs.readFileSync('src/components/WorkspaceNavigation.tsx', 'utf8');
const shell = fs.readFileSync('src/App.tsx', 'utf8');
assert(sidebar.includes('<WorkspaceNavigation') && !sidebar.includes('ScheduledTaskPanel') && !sidebar.includes('sessionTasks.map'));
assert(!sidebar.includes('当前对话暂无计划') && navigation.includes('创建和管理定时任务'));
assert(shell.includes('<AutomationDashboard />') && shell.includes('hidden={automationActive} inert={automationActive}'));
assert(!sidebar.includes("['work', 'code']") && !sidebar.includes('Work ·') && !sidebar.includes('Code ·'));
assert(!sidebar.includes('allTasks.map') && !sidebar.includes('isTaskSession'));
assert(sidebar.includes("patch: { attention: false }"));
assert(chat.includes('completedInBackground') && chat.includes('failedInBackground'));
assert(chat.includes('visibleSessionRef.current'));
assert(types.includes('startedAt?: string') && types.includes('completedAt?: string') && types.includes('attention?: boolean'));

console.log('统一任务中心测试通过');
