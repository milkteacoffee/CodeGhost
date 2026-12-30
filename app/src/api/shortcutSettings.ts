import { persistentStorage } from './persistentKv';
import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

const STORAGE_KEY = 'codeghost.shortcuts.v1';

export type ShortcutCommandId = 'palette' | 'new' | 'focus' | 'models' | 'settings' | 'context' | 'tasks' | 'history' | 'changes';
export type ShortcutMap = Record<ShortcutCommandId, string>;

export interface ShortcutDefinition {
  id: ShortcutCommandId;
  label: string;
  description: string;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  { id: 'palette', label: '打开命令面板', description: '全局搜索并执行 CodeGhost 操作' },
  { id: 'new', label: '新建开发会话', description: '创建一个空白任务线程' },
  { id: 'focus', label: '聚焦任务输入框', description: '回到当前会话并开始输入' },
  { id: 'models', label: '打开模型设置', description: '在设置中配置供应商、模型类型、协议和价格' },
  { id: 'settings', label: '打开设置', description: '管理 Agent、Skills、MCP 与外观' },
  { id: 'context', label: '设置上下文上限', description: '调整当前模型的上下文容量' },
  { id: 'tasks', label: '查看当前会话计划', description: '打开当前对话中的计划列表' },
  { id: 'history', label: '查看归档对话', description: '展开侧栏归档分组，保留当前会话与草稿' },
  { id: 'changes', label: 'Git 暂存与提交历史', description: '查看 Git 工作区、暂存与提交记录' },
];

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  palette: 'Ctrl+K',
  new: 'Ctrl+N',
  focus: '',
  models: '',
  settings: 'Ctrl+,',
  context: '',
  tasks: '',
  history: '',
  changes: '',
};

const PROTECTED_SHORTCUTS = new Set([
  'Ctrl+A', 'Ctrl+C', 'Ctrl+F', 'Ctrl+P', 'Ctrl+S', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Y', 'Ctrl+Z',
  'Ctrl+Shift+P', 'Ctrl+Shift+V', 'Ctrl+Shift+Z', 'Alt+Up', 'Alt+Down', 'Alt+F4',
  'Meta+A', 'Meta+C', 'Meta+V', 'Meta+X', 'Meta+Z', 'Shift+Meta+V', 'Shift+Meta+Z',
]);

function normalizeKey(key: string): string {
  if (key === ' ') return 'Space';
  if (key.length === 1 && /[a-z]/i.test(key)) return key.toUpperCase();
  const aliases: Record<string, string> = { Escape: 'Esc', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };
  return aliases[key] || key;
}

export function shortcutFromKeyboardEvent(event: KeyboardEvent | ReactKeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return null;
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  parts.push(normalizeKey(event.key));
  return parts.join('+');
}

function sanitize(raw: unknown): ShortcutMap {
  const result = { ...DEFAULT_SHORTCUTS };
  if (!raw || typeof raw !== 'object') return result;
  const used = new Set<string>();
  for (const definition of SHORTCUT_DEFINITIONS) {
    const stored = (raw as Record<string, unknown>)[definition.id];
    const candidate = typeof stored === 'string' ? stored : DEFAULT_SHORTCUTS[definition.id];
    const value = candidate.length <= 48 && !PROTECTED_SHORTCUTS.has(candidate) && !used.has(candidate)
      ? candidate
      : DEFAULT_SHORTCUTS[definition.id];
    result[definition.id] = used.has(value) ? '' : value;
    if (result[definition.id]) used.add(result[definition.id]);
  }
  return result;
}

export function getShortcutSettings(): ShortcutMap {
  try { return sanitize(JSON.parse(persistentStorage.getItem(STORAGE_KEY) || '{}')); }
  catch { return { ...DEFAULT_SHORTCUTS }; }
}

function persist(settings: ShortcutMap): ShortcutMap {
  persistentStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  window.dispatchEvent(new CustomEvent('codeghost:shortcuts-changed', { detail: settings }));
  return settings;
}

export function setShortcut(commandId: ShortcutCommandId, shortcut: string): ShortcutMap {
  if (shortcut && PROTECTED_SHORTCUTS.has(shortcut)) throw new Error(`${shortcut} 是系统或编辑器保留快捷键`);
  const current = getShortcutSettings();
  const conflict = SHORTCUT_DEFINITIONS.find(item => item.id !== commandId && current[item.id] === shortcut && shortcut);
  if (conflict) throw new Error(`${shortcut} 已用于“${conflict.label}”`);
  return persist({ ...current, [commandId]: shortcut });
}

export function resetShortcutSettings(): ShortcutMap {
  return persist({ ...DEFAULT_SHORTCUTS });
}

export function useShortcutSettings(): ShortcutMap {
  const [settings, setSettings] = useState<ShortcutMap>(() => getShortcutSettings());
  useEffect(() => {
    const refresh = (event: Event) => setSettings((event as CustomEvent<ShortcutMap>).detail || getShortcutSettings());
    window.addEventListener('codeghost:shortcuts-changed', refresh);
    return () => window.removeEventListener('codeghost:shortcuts-changed', refresh);
  }, []);
  return settings;
}
