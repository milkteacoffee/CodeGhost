import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { addPromptHistory, matchPromptHistory, navigatePromptHistory, promptHistoryKey, readPromptHistory } from '../api/promptHistory';
import { readLegacyPersistentItem } from '../api/persistentKv';

function read(workspace: string): string[] {
  return readPromptHistory(workspace, { current: key => localStorage.getItem(key), legacy: readLegacyPersistentItem });
}

export function usePromptHistory(workspace: string, conversationKey = '') {
  const key = promptHistoryKey(workspace);
  const [saved, setSaved] = useState(() => ({ key, entries: read(workspace) }));
  const history = saved.key === key ? saved.entries : [];
  const [storageAvailable, setStorageAvailable] = useState(true);
  const focused = useRef(false);
  const [, refreshMatches] = useState(0);
  const setFocused = (next: boolean) => {
    if (next === focused.current) return;
    focused.current = next;
    // 没有候选时只保留焦点状态，避免打开工具菜单触发整段聊天重绘。
    if (current.current.entries.length) refreshMatches(value => value + 1);
  };
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const browse = useRef({ index: -1, draft: '' });
  const current = useRef({ key, entries: history });
  current.current = { key, entries: history };
  useEffect(() => {
    setSaved({ key, entries: read(workspace) }); browse.current = { index: -1, draft: '' }; setDismissed(null);
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        setSaved({ key, entries: read(workspace) }); browse.current = { index: -1, draft: '' };
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key, workspace, conversationKey]);
  const remember = (prompt: string, scope = workspace) => {
    if (!prompt.trim()) return;
    const target = promptHistoryKey(scope);
    const next = addPromptHistory([...read(scope), ...(target === current.current.key ? current.current.entries : [])], prompt);
    try { localStorage.setItem(target, JSON.stringify(next)); setStorageAvailable(true); }
    catch { setStorageAvailable(false); }
    if (target === current.current.key) {
      current.current.entries = next; setSaved({ key: target, entries: next });
    }
    browse.current = { index: -1, draft: '' };
  };
  const edited = () => { browse.current.index = -1; setDismissed(null); };
  const matches = (draft: string) => focused.current && !composing && dismissed !== draft ? matchPromptHistory(history, draft) : [];
  const handleKey = (event: KeyboardEvent<HTMLTextAreaElement>, draft: string, replace: (value: string) => void) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    // 普通方向键交给文本框，只有空草稿或主动浏览历史时才接管。
    const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (event.altKey && !arrow) return false;
    if (arrow && !event.altKey && draft && (browse.current.index < 0 || browse.current.draft)) return false;
    const input = event.currentTarget;
    const choices = matches(draft);
    if (event.key === 'Escape' && choices.length) { setDismissed(draft); event.preventDefault(); return true; }
    if (event.key === 'Tab' && choices.length) { event.preventDefault(); replace(choices[0]); edited(); return true; }
    const next = navigatePromptHistory({ history, cursor: browse.current, draft, key: event.key,
      selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, explicit: event.altKey });
    if (!next) return false;
    browse.current = next.cursor;
    event.preventDefault(); replace(next.value); setDismissed(null);
    return true;
  };
  return { remember, matches, handleKey, edited, setFocused, setComposing, storageAvailable };
}
