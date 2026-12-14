import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import { LoaderCircle, Mic, Square } from 'lucide-react';
import { finishInlineVoice, getVoiceInputMode, recognizeInlineVoice, subscribeVoiceInputMode } from '../api/systemVoiceInput';
import { ComposerVoiceInput } from './ComposerVoiceInput';
import { voiceInputErrorMessage } from '../api/browserSpeechInput';
import { Tooltip } from './Tooltip';

type Props = ComponentProps<typeof ComposerVoiceInput> & { editorRef: RefObject<HTMLTextAreaElement | null> };

/** PC默认内联听写；自定义端点保留原有录音、费用确认与草稿保护。 */
export function PcComposerVoiceInput(props: Props) {
  const mode = useSyncExternalStore(subscribeVoiceInputMode, getVoiceInputMode, getVoiceInputMode);
  return mode === 'custom-asr' ? <ComposerVoiceInput {...props} /> : <SystemVoiceButton {...props} />;
}

function useInlineVoiceInput(props: Props) {
  const latest = useRef(props);
  const active = useRef<{ controller: AbortController; id: string; expected: string; cursor: number; end: number } | undefined>(undefined);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'listening' | 'stopping'>('idle');
  const [message, setMessage] = useState('');
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    const run = active.current;
    if (run && props.draft !== run.expected) { run.controller.abort(); active.current = undefined; setPhase('idle'); setMessage(''); }
  }, [props.draft]);
  useLayoutEffect(() => {
    active.current?.controller.abort(); active.current = undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPhase('idle'); setMessage('');
    return () => { active.current?.controller.abort(); active.current = undefined; };
  }, [props.identity, props.interrupted, props.disabled]);
  useLayoutEffect(() => {
    const cancel = () => { active.current?.controller.abort(); active.current = undefined; setPhase('idle'); setMessage(''); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && active.current) { event.preventDefault(); cancel(); } };
    const editor = props.editorRef.current;
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    editor?.addEventListener('beforeinput', cancel);
    editor?.addEventListener('pointerdown', cancel);
    return () => {
      window.removeEventListener('blur', cancel); window.removeEventListener('keydown', escape);
      editor?.removeEventListener('beforeinput', cancel); editor?.removeEventListener('pointerdown', cancel);
    };
  }, [props.editorRef]);
  const start = async () => {
    if (active.current || props.disabled || props.interrupted) return;
    const editor = props.editorRef.current;
    const run = { controller: new AbortController(), id: crypto.randomUUID(), expected: props.draft,
      cursor: editor?.selectionStart ?? props.draft.length, end: editor?.selectionEnd ?? props.draft.length };
    active.current = run; setPhase('starting'); setMessage('');
    try { await recognizeInlineVoice({ editor, requestId: run.id, signal: run.controller.signal, onEvent: event => {
      if (active.current !== run) return;
      if (event.kind === 'listening') { setPhase('listening'); return; }
      if (event.kind === 'partial') return;
      if (!editor || editor.value !== run.expected) { run.controller.abort(); return; }
      const text = event.text.trim(); if (!text) return;
      const next = run.expected.slice(0, run.cursor) + text + run.expected.slice(run.end);
      run.cursor += text.length; run.end = run.cursor; run.expected = next;
      latest.current.onDraft(next); editor.value = next; editor.setSelectionRange(run.cursor, run.cursor);
    } }); }
    catch (cause) { if (!run.controller.signal.aborted) setMessage(voiceInputErrorMessage(cause)); }
    finally { if (active.current === run) { active.current = undefined; setPhase('idle'); } }
  };
  const stop = async () => {
    const run = active.current; if (!run) return;
    setPhase('stopping');
    try { await finishInlineVoice(run.id); }
    catch { run.controller.abort(); active.current = undefined; setPhase('idle'); setMessage('语音已取消，请重试'); }
  };
  const live = phase === 'listening', busy = phase === 'starting' || phase === 'stopping';
  return { phase, live, busy, message, start, stop };
}

function SystemVoiceButton(props: Props) {
  const { phase, live, busy, message, start, stop } = useInlineVoiceInput(props);
  return <div className="cg-voice-input">
    <Tooltip label={live ? '结束语音输入' : message || '语音输入'} status="ready" placement="top">
    <button type="button" className={'cg-voice-trigger' + (live ? ' is-recording' : '')}
      aria-label={live ? '结束语音输入' : '语音输入'} title={live ? '结束语音输入' : '语音输入'} aria-pressed={live}
      disabled={props.disabled || props.interrupted || busy} onMouseDown={event => event.preventDefault()} onClick={() => void (live ? stop() : start())}>
      {busy ? <LoaderCircle size={16} className="cg-voice-spinner" /> : live ? <Square size={14} fill="currentColor" /> : <Mic size={16} />}
      {message && <span className="cg-voice-error-dot" aria-hidden="true" />}
    </button>
    </Tooltip>
    {phase !== 'idle' && <span className="cg-voice-inline" role="status">{live && <span className="cg-voice-listening-wave" aria-hidden="true"><i /><i /><i /></span>}{live ? '正在聆听' : phase === 'stopping' ? '正在结束' : '正在连接'}</span>}
    {message && <span className="cg-voice-sr-only" role="alert">{message}</span>}
  </div>;
}
