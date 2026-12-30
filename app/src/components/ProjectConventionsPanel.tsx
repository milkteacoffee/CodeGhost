import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentSettings } from '../api/agentSettings';
import { hasConventions, type ConventionMemory } from '../api/conventionNotes';
import {
  clearConventionMemory, conventionFallback, CONVENTIONS_CHANGED_EVENT, readConventionMemory, refreshConventionMemory,
} from '../api/projectConventions';
import { SettingsDisclosure } from './SettingsDisclosure';
import { Switch } from './ui/Switch';

const labels = { instruction: '项目指令', config: '工具配置', guide: '开发规范', helper: '常用方法' };
const actions = { read: '读取', refresh: '扫描', clear: '清除' };
type Action = keyof typeof actions;

export function ProjectConventionsPanel({ workspacePath, settings, onChange }: {
  workspacePath: string; settings: AgentSettings; onChange: (patch: Partial<AgentSettings>) => void;
}) {
  const [memory, setMemory] = useState<ConventionMemory | null>(null);
  const [busy, setBusy] = useState<Action>();
  const [error, setError] = useState('');
  const request = useRef(0);
  const enabled = settings.projectConventionsEnabled !== false;
  const available = Boolean(workspacePath && settings.projectRulesEnabled && enabled);
  const run = useCallback(async (action: Action) => {
    if (!available) return;
    const id = ++request.current;
    setBusy(action);
    setError('');
    try {
      const next = action === 'clear' ? await clearConventionMemory(workspacePath).then(() => null)
        : action === 'refresh' ? await refreshConventionMemory(workspacePath) : await readConventionMemory(workspacePath);
      if (request.current === id) setMemory(next);
    } catch (cause) {
      if (request.current === id) setError(cause instanceof Error && cause.message.includes('不允许扫描')
        ? cause.message : `${actions[action]}失败，请稍后重试。`);
    } finally {
      if (request.current === id) setBusy(undefined);
    }
  }, [available, workspacePath]);

  useEffect(() => {
    if (!available) return;
    const reload = () => void run('read');
    reload();
    window.addEventListener(CONVENTIONS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(CONVENTIONS_CHANGED_EVENT, reload);
  }, [available, run]);

  const entries = memory?.entries.filter(entry => entry.kind === 'helper' ? entry.items.length : hasConventions([entry])) ?? [];
  const rules = entries.filter(entry => entry.kind !== 'helper').length;
  const helpers = entries.reduce((total, entry) => total + (entry.kind === 'helper' ? entry.items.length : 0), 0);
  const fallback = available && memory && !rules && !memory.partial ? conventionFallback(settings, workspacePath) : null;
  const summary = !settings.projectRulesEnabled ? '项目规则已关闭' : !enabled ? '已关闭' : !workspacePath ? '未选择项目'
    : busy ? actions[busy] + '中…' : error ? '操作失败' : !memory ? '待整理'
    : `${memory.partial ? '部分结果 · ' : ''}${rules} 份规范 · ${helpers} 个方法`;

  return <SettingsDisclosure className="agent-settings-group" label="代码规范与常用方法" icon="i-doc" summary={summary}>
    <div className="convention-memory">
      <div className="memory-editor-option">
        <span>自动整理（所有项目）</span>
        <Switch aria-label="自动整理规范与常用方法（全局）" checked={settings.projectRulesEnabled && enabled}
          disabled={!settings.projectRulesEnabled || Boolean(busy)}
          onCheckedChange={projectConventionsEnabled => onChange({ projectConventionsEnabled })} />
      </div>
      <p>{!settings.projectRulesEnabled ? '项目规则已关闭，暂停整理和使用摘要。'
        : !enabled ? '已暂停整理和使用摘要。仍会读取项目指令。'
        : !workspacePath ? '选择项目后可查看规范与常用方法。'
        : '首次任务在本机整理，之后按需使用摘要。项目指令单独读取。'}</p>
      {available && <>
        <div className="convention-actions">
          {memory && <span>更新于 {new Date(memory.updatedAt).toLocaleString('zh-CN')}</span>}
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void run('refresh')}>重新扫描</button>
          <button type="button" className="btn" disabled={!memory || Boolean(busy)} onClick={() => void run('clear')}>清除规范缓存</button>
        </div>
        {error && <p role="alert">{error}</p>}
        {memory?.partial && <p role="status">仅扫描了部分文件，编写代码前仍需核对目标目录的规范。</p>}
        {fallback && <p role="status">{fallback === 'project' ? '项目记忆已有约定，优先按项目记忆执行。'
          : fallback === 'builtin' ? '未发现项目规范，默认参考内置的阿里编码规范。'
          : '未发现项目规范，内置的阿里编码规范技能不可用。'}</p>}
        {entries.length > 0 && <ul className="convention-sources" aria-label="规范与方法来源">
          {entries.map(entry => <li key={entry.path}>
            <div><span>{labels[entry.kind]}</span> <code>{entry.path}</code></div>
            <p>{entry.items[0] || '请查看原文件。'}</p>
            {entry.items.length > 1 && <details>
              <summary tabIndex={0} aria-label={`${entry.path} 另 ${entry.items.length - 1} 项`}>另 {entry.items.length - 1} 项</summary>
              <p>{entry.items.slice(1).join(entry.kind === 'helper' ? '、' : '\n')}</p>
            </details>}
          </li>)}
        </ul>}
      </>}
    </div>
  </SettingsDisclosure>;
}
