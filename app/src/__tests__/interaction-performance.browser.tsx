import { Profiler, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppState, type Action, type AppState } from '../store/store';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { persistentStorage, hydratePersistentKv, flushPersistentKv } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { setSettingsAdvanced } from '../api/settingsViewPrefs';
import type { Message, Session } from '../data/types';
import '../design.css';

// 工作台只需少量会话验证入口与恢复，性能场景继续保留原有大历史负载。
const workbenchFixture = new URLSearchParams(location.search).get('fixture') === 'workbench';
const TURN_COUNT = workbenchFixture ? 8 : 80;
const SESSION_COUNT = workbenchFixture ? 12 : 120;
const WORKSPACE = 'D:/fixture/interaction-project';
const withResults = new URLSearchParams(location.search).has('results');
const messages: Message[] = Array.from({ length: TURN_COUNT }, (_, index): Message[] => [
  { t: 'user', id: `user-${index}`, text: `合成任务 ${index}：检查桌面交互，不发送模型请求。`, time: '12:00' },
  { t: 'agent', id: `agent-${index}`, text: `## 合成回复 ${index}\n\n` +
    '这是用于性能回归的完整合成内容。**确认状态**与[本地链接](#chatInput)保持可用。\n\n'.repeat(5) +
    '| 项目 | 结果 |\n| --- | --- |\n| 连续点击 | 检查中 |\n\n```ts\nconst result = "fixture";\n```', time: '12:01',
    ...(withResults ? { runId: `run-${index}`, taskWorkspacePath: WORKSPACE, durationMs: 1500,
      usage: { inputTokens: 2000, outputTokens: 300 },
      verification: { status: index === TURN_COUNT - 1 ? 'failed' as const : 'passed' as const, command: 'npm test', exitCode: index === TURN_COUNT - 1 ? 1 : 0 },
      ...(index === TURN_COUNT - 1 ? { taskInterruption: 'execution-limit' as const } : {}),
      artifacts: Array.from({ length: 12 }, (_, artifactIndex) => ({ id: `${index}-${artifactIndex}`,
        kind: artifactIndex < 8 ? 'change' as const : 'command' as const, status: 'ok' as const,
        title: artifactIndex < 8 ? `文件-${artifactIndex}.ts` : `检查 ${artifactIndex}`,
        path: artifactIndex < 8 ? `src/file-${artifactIndex}.ts` : undefined, detail: '合成执行记录', preview: 'text' as const })),
    } : {}) },
]).flat();
const sessions: Session[] = Array.from({ length: SESSION_COUNT }, (_, index) => ({
  id: `interaction-session-${index}`, title: `合成会话 ${index}`, model: 'fixture-model',
  time: '2026-11-03', status: 'done', badge: ['done', '已完成'], meta: '独立性能夹具',
  messages: index === 0 ? messages : messages.slice(0, 2), files: [], chips: [], workspacePath: WORKSPACE,
  ...(index > 89 ? { archivedAt: '2026-11-03T01:00:00.000Z' } : {}),
}));
// 恢复样本只接受上一次测试页面经真实会话序列化器写出的内容。
const recovering = new URLSearchParams(location.search).has('restore');
if (recovering) {
  const saved = sessionStorage.getItem('interaction.saved');
  if (!saved) throw new Error('缺少上次会话快照');
  const backend = (window as Window & { __interactionBackend: { disk: Map<string, string> } }).__interactionBackend;
  backend.disk.set('codeghost.sessions', saved);
}
await hydratePersistentKv();
if (!recovering) persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: sessions }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: false,
  model: 'fixture-model', providerId: 'openai', themeMode: 'dark', ctxMax: 200000 }));
setAutoUpdateCheck(false);
setSettingsAdvanced(true);
await flushPersistentKv();

declare global {
  interface Window {
    __interaction: { dispatch: (action: Action) => void; read: () => AppState; flush: typeof flushPersistentKv };
    __interactionCommits: Array<{ duration: number; phase: string }>;
    __interactionRenders: Record<string, number>;
  }
}

export function Controller() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  window.__interaction = { dispatch, read: () => state, flush: flushPersistentKv };
  useEffect(() => {
    dispatch({ type: 'SET', payload: { sessionId: sessions[0].id, workspacePath: WORKSPACE } });
  }, [dispatch]);
  return null;
}

window.__interactionCommits = [];
const host = document.createElement('div');
host.id = 'root';
document.body.append(host);
createRoot(host).render(<ErrorBoundary><AppProvider><Controller /><Profiler id="workbench"
  onRender={(_id, phase, duration) => window.__interactionCommits.push({ duration, phase })}><Shell />
</Profiler></AppProvider></ErrorBoundary>);
