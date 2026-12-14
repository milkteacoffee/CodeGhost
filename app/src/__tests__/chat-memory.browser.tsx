import './model-settings.browser';
import { newUserMemory, saveUserMemory, readUserMemories } from '../api/userMemory';
import { newProjectMemory, saveProjectMemory, readProjectMemories } from '../api/projectMemory';
import { flushPersistentKv } from '../api/persistentKv';
import type { Session } from '../data/types';

const workspace = 'D:/fixture/interaction-project';
Object.assign(window, { __chatMemory: {
  seed: async () => {
    if (!(await readUserMemories()).length) await saveUserMemory({ ...newUserMemory(), title: '中文偏好', content: '**用中文**说明结果。' }, null);
    if (!(await readProjectMemories(workspace)).length) await saveProjectMemory(workspace, { ...newProjectMemory(), title: '项目约定', content: '不要重做已完成的操作。' }, null);
    await flushPersistentKv();
    const session: Session = { id: 'fixture-conversation', title: '对话与记忆验收', model: 'fixture-chat', status: 'done', badge: ['done', '已完成'],
      time: '12:00', meta: '隔离合成资料', chips: [], files: [], workspacePath: workspace, messages: [
        { t: 'user', id: 'source-user', text: '请检查项目中的错误', time: '12:00' },
        { t: 'text', id: 'source-result', runId: 'fixture-run', text: '## 检查结果\n\n已经修复了第一处问题，请继续检查后续问题。\n\n' + Array.from({ length: 20 }, (_, i) => `- 已完成检查 ${i}`).join('\n'),
          thinking: '## 分析\n\n这是第一段说明。\n\n这是第二段说明。\n\n- 确认来源\n  - 检查依赖\n- 验证结果\n\n' + Array.from({ length: 40 }, (_, i) => `第 ${i} 段：这是一段用于验证思考排版和滚动的说明。\n\n`).join('') },
        { t: 'user', id: 'followup', text: '继续处理', time: '12:02', references: [{ sessionId: 'fixture-conversation', messageId: 'source-result', runId: 'fixture-run', block: 'text', role: 'assistant', context: 'history', text: '已经修复了第一处问题，请继续检查后续问题。' }] },
        { t: 'text', id: 'latest', text: '已接着处理并保留前面的修改。' },
      ] };
    const controls = (window as any).__models;
    controls.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: session } });
    controls.dispatch({ type: 'SET', payload: { sessionId: session.id, workspacePath: workspace } });
  },
  user: readUserMemories, project: () => readProjectMemories(workspace),
  stream: (count: number) => {
    (window as any).__models.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'fixture-conversation', patch: {
      streamText: Array.from({ length: count }, (_, i) => `流式段落 ${i}：正在按计划处理。\n\n`).join(''),
    } } });
  },
} });
