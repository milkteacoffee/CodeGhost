import { useEffect, useRef, useState } from 'react';
import {
  COMPOSER_DRAFTS_KEY, hasDraftExtras, readComposerDraft, restoreComposerInput, saveComposerDraft, saveComposerInput,
  type ComposerDraft, type ComposerInputDraft,
} from '../api/composerDrafts';
import { registerPersistentFlusher, reportPersistenceIssue, resolvePersistenceIssue } from '../api/persistentKv';

const empty: ComposerInputDraft = { text: '', attachments: [], references: [] };
const warning = '草稿未完成保存，当前输入保留；请处理存储告警后重试。';
const pending = new Map<string, Promise<void>>();
const failed = new Map<string, ComposerInputDraft>();
type Owner = { key: string; epoch: string; previous?: ComposerDraft; flush?: () => Promise<void> | undefined; input?: ComposerInputDraft };
type Status = { owner: Owner; candidate?: ComposerDraft; unsaved?: ComposerInputDraft; error?: string; busy?: boolean };

function persist(owner: Owner, input: ComposerInputDraft) {
  const { key } = owner;
  owner.input = input;
  const save = async () => {
    try {
      const expected = owner.previous?.revision;
      owner.previous = input.attachments.length || input.references.length || (owner.previous && hasDraftExtras(owner.previous))
        ? await saveComposerInput(key, input, expected)
        : saveComposerDraft(key, input.text, expected);
      failed.delete(key);
      if (!failed.size) resolvePersistenceIssue(COMPOSER_DRAFTS_KEY, warning);
    } catch (error) {
      if (input.text || input.attachments.length || input.references.length) failed.set(key, input);
      reportPersistenceIssue(COMPOSER_DRAFTS_KEY, warning);
      throw error;
    }
  };
  const last = pending.get(key);
  const task = last ? last.then(save, save) : save();
  pending.set(key, task);
  // 切换会话卸载编辑器时，关闭窗口的刷新仍需等待已经开始的原件写入。
  const unregister = registerPersistentFlusher(keys => !keys || keys.includes(COMPOSER_DRAFTS_KEY) ? task : undefined);
  const done = () => { unregister(); if (pending.get(key) === task) pending.delete(key); };
  void task.then(done, done);
  return task;
}

function acknowledge(current: Owner, submitted: ComposerInputDraft) {
  current.flush?.();
  if (current.input?.text === submitted.text && current.input.attachments === submitted.attachments && current.input.references === submitted.references) {
    current.flush = undefined;
    void persist(current, empty);
  }
}

export function useComposerDraft(key: string, text: string, enabled: boolean, epoch = key,
  { attachments, references }: Omit<ComposerInputDraft, 'text'> = empty) {
  const owner = useRef<Owner | null>(null);
  const [state, setState] = useState<Status>({ owner: { key: '', epoch: '' } });
  useEffect(() => {
    const current: Owner = { key, epoch };
    owner.current = current;
    const load = () => {
      if (owner.current !== current) return;
      try {
        const previous = readComposerDraft(key), unsaved = failed.get(key);
        current.previous = previous;
        const candidate = unsaved ? { key, text: unsaved.text, revision: '', savedAt: Date.now() } : previous;
        setState({ owner: current, candidate, unsaved });
      } catch {
        setState({ owner: current, error: '历史草稿读取失败，原记录与当前输入均已保留。' });
      }
    };
    const last = pending.get(key);
    if (last) void last.then(load, load); else load();
    return () => { current.flush?.(); owner.current = null; };
  }, [key, epoch]);
  const active = state.owner.key === key && state.owner.epoch === epoch;
  useEffect(() => {
    if (!active || state.busy || !enabled || state.error && !state.candidate) return;
    const current = owner.current;
    if (!current || state.owner !== current) return;
    if (state.candidate) {
      if (!hasDraftExtras(state.candidate) && !state.unsaved?.attachments.length && !state.unsaved?.references.length
        && !attachments.length && !references.length && text === state.candidate.text) {
        queueMicrotask(() => {
          if (owner.current === current) setState({ owner: current });
        });
      }
      return;
    }
    let task: Promise<void> | undefined;
    const flush = () => {
      if (task || (!text.trim() && !attachments.length && !references.length && !current.previous && !pending.has(key) && !failed.has(key))) return task;
      task = persist(current, { text, attachments, references });
      void task.catch(() => { task = undefined; });
      return task;
    };
    current.flush = flush;
    const timer = window.setTimeout(flush, 250);
    const unregister = registerPersistentFlusher(keys => !keys || keys.includes(COMPOSER_DRAFTS_KEY) ? flush() : undefined);
    return () => { window.clearTimeout(timer); unregister(); };
  }, [active, key, epoch, text, attachments, references, enabled, state]);
  const candidate = active ? state.candidate : undefined;
  const canRestore = candidate && !state.busy && enabled && !text && !attachments.length && !references.length;
  const discard = async () => {
    if (!candidate || state.busy) return;
    setState({ ...state, busy: true });
    try {
      if (state.unsaved) {
        failed.delete(key);
        if (!failed.size) resolvePersistenceIssue(COMPOSER_DRAFTS_KEY, warning);
      }
      else await persist(state.owner, empty);
      if (owner.current === state.owner) setState({ owner: state.owner, candidate: state.owner.previous });
    } catch {
      if (owner.current === state.owner) setState({ ...state, error: '草稿在其他窗口变化或存储不可用，未清空。' });
    }
  };
  return {
    candidate, busy: active && state.busy,
    error: active ? state.error : undefined,
    restore() {
      if (canRestore && !state.unsaved && !hasDraftExtras(candidate)) {
        setState({ owner: state.owner });
        return candidate.text;
      }
    },
    async restoreInput(stillEmpty: () => boolean, apply: (input: ComposerInputDraft) => void) {
      if (!canRestore || !stillEmpty()) return;
      setState({ ...state, busy: true });
      try {
        const input = state.unsaved ?? await restoreComposerInput(candidate);
        if (owner.current !== state.owner) return;
        if (!stillEmpty()) { setState(state); return; }
        apply(input);
        setState({ owner: state.owner });
      } catch {
        if (owner.current === state.owner) setState({ ...state, error: '草稿读取失败或附件不完整，已保留原记录，未覆盖输入。' });
      }
    },
    discard,
    acknowledge(submitted: string) {
      if (!active || state.candidate) return;
      acknowledge(state.owner, { text: submitted, attachments, references });
    },
  };
}
