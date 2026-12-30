import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react';
import { ComposerEdits, type ComposerEditHistory, type Selection } from '../api/composerEdits';

function selection(editor: HTMLTextAreaElement) {
  return { start: editor.selectionStart, end: editor.selectionEnd };
}

/** 在 DOM 提交完成后记录草稿，避免依赖 WebView 的原生撤销栈恢复图文。 */
export function useComposerEdits(input: RefObject<HTMLTextAreaElement | null>, key?: string, history?: ComposerEditHistory) {
  const state = useRef<{ key?: string; revision?: string | number; edits: ComposerEdits } | undefined>(undefined);
  const cursor = useRef<Selection | undefined>(undefined);
  const inputType = useRef('');
  const restore = useRef(history?.restore);
  const move = (redo: boolean) => {
    const editor = input.current;
    if (!editor || editor.disabled || editor.readOnly || !restore.current) return;
    const next = state.current?.edits.move(redo);
    if (!next) return;
    cursor.current = { start: next.start, end: next.end };
    restore.current(next);
  };
  const handleNativeHistory = useEffectEvent(move);
  useLayoutEffect(() => {
    const editor = input.current;
    restore.current = history?.restore;
    if (!editor || !history || history.resetWhileLoading) {
      state.current = undefined;
      cursor.current = undefined;
      inputType.current = '';
      return;
    }
    if (!state.current || state.current.key !== key || state.current.revision !== history.revision) {
      state.current = { key, revision: history.revision, edits: new ComposerEdits(history, selection(editor)) };
    } else if (cursor.current) {
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(cursor.current.start, cursor.current.end);
    } else {
      state.current.edits.record(history, selection(editor), inputType.current);
    }
    cursor.current = undefined;
    inputType.current = '';
  });
  useLayoutEffect(() => {
    const editor = input.current;
    if (!editor) return;
    const before = (event: InputEvent) => {
      if (!restore.current) return;
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault();
        handleNativeHistory(event.inputType === 'historyRedo');
        return;
      }
      // 拼音候选更新会反复改写选区，保留开始合成时的选区作为唯一撤销点。
      if (!event.isComposing && event.inputType !== 'insertCompositionText') state.current?.edits.select(selection(editor));
      inputType.current = event.inputType;
    };
    editor.addEventListener('beforeinput', before);
    return () => editor.removeEventListener('beforeinput', before);
  }, [input]);
  const capture = () => {
    if (input.current) state.current?.edits.select(selection(input.current));
  };
  const separate = () => {
    state.current?.edits.breakGroup();
    inputType.current = '';
  };
  const actions = () => ({ canUndo: state.current?.edits.canUndo, canRedo: state.current?.edits.canRedo });
  return { capture, move, actions, separate };
}
