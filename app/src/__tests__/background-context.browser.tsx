import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { flushPersistentKv, hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { measureContextUsage, withReportedContextUsage } from '../api/contextUsage';
import { appUpdate } from '../api/appUpdate';
import { sessionContextUsage } from '../api/contextUsage';
import { prepareSessionTurn } from '../api/sessionTurn';
import { projectTaskCompletion } from '../api/taskOutcome';
import type { ChatMessage } from '../api/chat';
import type { Session } from '../data/types';
import '../design.css';

const retainedContext: ChatMessage[] = [
  { role: 'system', content: '系统提示与项目规则'.repeat(100) },
  { role: 'user', content: '合成上下文对话'.repeat(300) },
  { role: 'assistant', content: '合成回答', toolExchange: ['read_file', 'read_skill', 'mcp_call_tool'].map((name, index) => ({
    call: { id: String(index), name, arguments: {} }, content: '合成工具结果'.repeat(20), isError: false,
  })) },
];
const contextUsage = withReportedContextUsage(measureContextUsage(retainedContext, [{ name: 'read_file', description: '读取本地文件', inputSchema: { type: 'object' } },
  { name: 'mcp_call_tool', description: '调用MCP工具', inputSchema: { type: 'object' } }]), 2400);
const sessions: Session[] = ['context-main', 'context-empty'].map(id => ({
  id, title: id === 'context-main' ? '上下文测试会话' : '旧会话无明细', model: 'fixture-model', time: '12:00',
  status: 'done', badge: ['done', '已完成'], meta: '合成桌面验证', chips: [], files: [], workspacePath: 'D:/fixture/interaction-project',
  messages: [{ t: 'user', text: id === 'context-main' ? String(retainedContext[1].content) : '合成历史输入', time: '12:00' },
    { t: 'agent', text: '合成历史回复，不调用真实模型。', time: '12:01',
      ...(id === 'context-main' ? { contextMessages: [retainedContext[2], { role: 'assistant' as const, content: '合成历史回复，不调用真实模型。' }] } : {}) }],
  ...(id === 'context-main' ? { contextUsage } : {}),
}));
await hydratePersistentKv();
setAutoUpdateCheck(false);
if (persistentStorage.getItem('codeghost.fixture.background-seeded') !== 'true') {
  persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: sessions }));
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: true, model: 'fixture-model', providerId: 'openai', themeMode: 'dark', ctxMax: 200000 }));
  persistentStorage.setItem('codeghost.fixture.background-seeded', 'true');
}
await flushPersistentKv();

export function Controller() {
  const dispatch = useAppDispatch();
  const snapshot = useAppSnapshot();
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mode: 'work', sessionId: sessions[0].id } });
    Object.assign(window, { __background: { dispatch, snapshot, flush: flushPersistentKv, update: appUpdate,
      context: sessionContextUsage, prepare: prepareSessionTurn, completion: projectTaskCompletion } });
    return () => { Reflect.deleteProperty(window, '__background'); };
  }, [dispatch, snapshot]);
  return null;
}
const host = document.createElement('div'); document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
