import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DailyMemorySettings } from '../components/DailyMemorySettings';
import { ContextUsage } from '../components/ContextUsage';
import { captureDailyMemory, localMemoryDay } from '../api/dailyMemory';
import { prepareMemoryRecall } from '../api/memoryRecall';
import { newProjectMemory, saveProjectMemory } from '../api/projectMemory';
import { hydratePersistentKv, readPersistentItem } from '../api/persistentKv';
import { measureContextUsage, withReportedContextUsage } from '../api/contextUsage';
import '../design.css';
import '../components/daily-memory.css';

const workspace = 'D:/fixture/browser-memory';
await hydratePersistentKv();
await saveProjectMemory(workspace, { ...newProjectMemory(), title: '认证约定', content: 'authentication 使用蓝色主题', id: 'browser-project' });
const now = new Date();
for (const [id, date] of [['today-a', now], ['today-b', now], ['yesterday', new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)]] as const) {
  await captureDailyMemory({ id, sessionId: id, workspacePath: workspace, request: 'authentication 修复认证页面 ' + id,
    outcome: '尚未完成验证', now: date });
}
const messages = [{ t: 'user' as const, text: 'authentication 页面必须保留蓝色' },
  { t: 'text' as const, text: '合成回复，仅验证UI', usage: { inputTokens: 200, outputTokens: 30 } }];
const usage = withReportedContextUsage(measureContextUsage([{ role: 'user', content: messages[0].text }], []), 300);
export function Harness() {
  const [current, setCurrent] = useState(workspace);
  const [revision, setRevision] = useState(0);
  const [saved, setSaved] = useState(0);
  const [variant, setVariant] = useState('normal');
  Object.assign(window, { __memoryHarness: { workspace, day: localMemoryDay(now),
    workspaceChange: setCurrent, remount: () => setRevision(value => value + 1),
    refreshKey: async (key: string) => { await readPersistentItem(key); }, saved, variant: setVariant } });
  const recalled = prepareMemoryRecall({ workspacePath: current, sessionId: 'current', query: 'authentication' }).snapshot;
  const selectedUsage = variant === 'empty' || variant === 'restored' || variant === 'no-messages' ? undefined
    : variant === 'estimated' ? { ...usage, reportedTotal: undefined }
      : variant === 'generation' ? { ...usage, reportedTotal: 1100000, containsMedia: true } : usage;
  return <main style={{ maxWidth: 1000, margin: '20px auto', padding: 24, overflow: 'auto', maxHeight: '95vh' }}>
    <h2>记忆管理桌面验证（全部本地合成数据）</h2>
    <ContextUsage usage={selectedUsage} messages={variant === 'no-messages' ? undefined : variant === 'empty' ? [] : messages}
      memory={variant === 'empty' || variant === 'estimated' ? undefined
        : variant === 'failed' ? { text: '', turnAt: 0, updatedAt: '', failedAtTurn: 2 }
          : { text: '保留主题约束', turnAt: 2, updatedAt: now.toISOString(),
            foldedMessages: variant === 'recorded' ? 15 : undefined, degraded: variant === 'generation' }}
      recordedUsage={variant === 'recorded' ? { input: 5000, output: 1000, estimated: true } : undefined}
      turnCount={variant === 'empty' ? undefined : 8} recall={variant === 'empty' ? undefined : { ...recalled, warning: variant === 'generation' ? '合成读取降级' : undefined }}
      generationLabel={variant === 'generation' ? '图片' : undefined}
      limit={200000} onAdjust={() => setSaved(value => value + 1)} />
    <DailyMemorySettings key={current + revision} workspacePath={current} onSaved={() => setSaved(value => value + 1)} />
    <output aria-label="永久保存回调次数">{saved}</output>
  </main>;
}
document.documentElement.dataset.theme = 'dark';
createRoot(document.getElementById('root')!).render(<Harness />);
