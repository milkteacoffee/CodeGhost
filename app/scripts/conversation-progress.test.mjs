import test from 'node:test';
import assert from 'node:assert/strict';
import { expandSlashCommandFromCommands, BUILT_IN_COMMANDS } from '../src/api/commands.ts';
import { groupConversationSessions, sessionWorkspaceGroupKey } from '../src/api/sessionGroups.ts';
import { runProgressLabel } from '../src/api/runProgress.ts';

const session = (id, workspaceKind, workspacePath) => ({ id, workspaceKind, workspacePath, messages: [] });
const activity = patch => ({ phase: 'thinking', detail: '正在等待模型响应', entries: [], ended: false, ...patch });

test('普通斜杠内容不触发命令错误或丢失内容', () => {
  for (const input of ['/', '/usr/local/project', '/项目/文件.ts', '/fix<bad>', '/missing', '/repo 请修复', 'C:/demo', 'https://example.com/src/']) {
    const result = expandSlashCommandFromCommands(input, BUILT_IN_COMMANDS);
    assert.equal(result.display, input);
    assert.equal(result.expanded, input);
    assert.equal(result.error, undefined);
    assert.equal(result.command, undefined);
  }
});

test('仅明确匹配启用的命令展开，自定义及本地压缩动作保留', () => {
  assert.match(expandSlashCommandFromCommands('/fix 登录失败', BUILT_IN_COMMANDS).expanded, /实施最小且完整的修复/);
  const custom = { name: 'fix', prompt: '自定义：$ARGUMENTS', kind: 'prompt' };
  assert.equal(expandSlashCommandFromCommands('/fix 登录失败', [custom]).expanded, '自定义：登录失败');
  assert.equal(expandSlashCommandFromCommands('/fix 登录失败', []).expanded, '/fix 登录失败');
  assert.equal(expandSlashCommandFromCommands('/compact 保留决定', BUILT_IN_COMMANDS).command.kind, 'action');
});

test('项目按明确目录分组，默认目录和旧会话不误归项目', () => {
  const sessions = [session('ordinary', 'default', 'D:/chat'), session('first', 'project', 'D:/Projects/Demo/'), session('legacy', undefined, 'D:/Projects/Demo'), session('second', 'project', String.raw`d:\projects\demo`), session('other', 'project', '/home/Demo'), session('invalid', 'project', '')];
  const grouped = groupConversationSessions(sessions);
  assert.deepEqual(grouped.ordinary.map(item => item.id), ['ordinary', 'legacy', 'invalid']);
  assert.equal(grouped.projects.length, 2);
  assert.equal(grouped.projects[0].name, 'Demo');
  assert.deepEqual(grouped.projects[0].sessions.map(item => item.id), ['first', 'second']);
  assert.equal(grouped.projects[0].path, 'D:/Projects/Demo/');
  assert.notEqual(sessionWorkspaceGroupKey('/home/Demo'), sessionWorkspaceGroupKey('/home/demo'));
  assert.equal(sessionWorkspaceGroupKey('//SERVER/Share/'), '//server/share');
  assert.deepEqual(groupConversationSessions([]), { ordinary: [], projects: [] });
});

test('工具结束后等待真实模型后续，运行并行工具和审批优先，不伪报完成', () => {
  const finished = { kind: 'tool', status: 'completed', label: '执行命令', finishedAt: 10 };
  assert.equal(runProgressLabel(activity({ entries: [finished] })), '操作已结束，等待模型继续');
  assert.equal(runProgressLabel(activity({ entries: [finished, { kind: 'tool', status: 'running', label: '运行测试' }] })), '运行测试');
  assert.equal(runProgressLabel(activity({ entries: [{ kind: 'tool', status: 'running' }, { kind: 'subagent', status: 'running' }] })), '正在执行 2 项操作');
  assert.equal(runProgressLabel(activity({ phase: 'waiting', detail: '请确认文件写入', entries: [finished] })), '请确认文件写入');
  assert.equal(runProgressLabel(activity({ phase: 'responding', entries: [finished] })), '模型正在回复');
  assert.equal(runProgressLabel(activity({ phase: 'stopping' })), '正在停止任务');
  assert.equal(runProgressLabel(activity({ detail: '正在读取项目' })), '正在读取项目');
  assert.equal(runProgressLabel(activity({ ended: true })), '正在准备本次任务');
  assert.equal(runProgressLabel(), '正在准备本次任务');
});
