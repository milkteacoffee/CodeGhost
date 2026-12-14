import { useEffect, useRef, useState } from 'react';
import { COMPOSER_DRAFTS_KEY, readComposerDraft, saveComposerDraft, type ComposerDraft } from '../api/composerDrafts';
import { registerPersistentFlusher, reportPersistenceIssue } from '../api/persistentKv';

export function useComposerDraft(key: string, text: string, enabled: boolean, epoch = key) {
  const [state, setState] = useState<{ key: string; candidate?: ComposerDraft; error?: string }>({ key: '' });
  const owner = useRef<{ key: string; expected?: string; flush?: () => void }>({ key: '' });
  useEffect(() => {
    let candidate: ComposerDraft | undefined;
    try {
      candidate = readComposerDraft(key);
      owner.current = { key, expected: candidate?.revision };
      setState({ key: epoch, candidate });
    } catch {
      owner.current = { key };
      setState({ key: epoch, error: '历史草稿读取失败，原记录与当前输入均已保留。' });
    }
    return () => { if (owner.current.key === key) owner.current.flush?.(); };
  }, [key, epoch]);
  useEffect(() => {
    if (state.key !== epoch || state.error || !enabled) return;
    if (state.candidate) {
      if (text === state.candidate.text) setState({ key: epoch });
      return;
    }
    const current = owner.current;
    if (current.key !== key) return;
    let saved = false;
    const flush = () => {
      if (saved || (!text.trim() && !current.expected)) return;
      try {
        current.expected = saveComposerDraft(key, text, current.expected)?.revision;
        saved = true;
      } catch {
        reportPersistenceIssue(COMPOSER_DRAFTS_KEY, '草稿未完成保存，当前输入保留；请处理存储告警后重试。');
      }
    };
    current.flush = flush;
    const timer = window.setTimeout(flush, 250);
    const unregister = registerPersistentFlusher(flush);
    return () => { window.clearTimeout(timer); unregister(); };
  }, [key, epoch, text, enabled, state]);
  const discard = () => {
    if (state.key !== epoch || !state.candidate) return;
    try { saveComposerDraft(key, '', state.candidate.revision); owner.current.expected = undefined; setState({ key: epoch }); }
    catch { setState(current => ({ ...current, error: '草稿在其他窗口变化，未清空；请重新打开会话核对。' })); }
  };
  const acknowledgedOwner = owner.current;
  return {
    candidate: state.key === epoch ? state.candidate : undefined,
    error: state.key === epoch ? state.error : undefined,
    restore() { if (!text.trim() && state.key === epoch && state.candidate) { const value = state.candidate.text; setState({ key: epoch }); return value; } },
    discard,
    acknowledge(submitted: string) {
      try {
        acknowledgedOwner.flush?.();
        const saved = readComposerDraft(key);
        if (saved?.text === submitted && saved.revision === acknowledgedOwner.expected) {
          saveComposerDraft(key, '', saved.revision);
          acknowledgedOwner.expected = undefined;
        }
      } catch { reportPersistenceIssue(COMPOSER_DRAFTS_KEY, '已发送输入的草稿状态未完成更新，请核对历史草稿。'); }
    },
  };
}
