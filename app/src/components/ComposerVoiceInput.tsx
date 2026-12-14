import { useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle, Mic, Square, X } from 'lucide-react';
import type { AttachmentData } from '../api/attachments';
import { startBrowserVoiceRecording, VOICE_MAX_SECONDS, type StartVoiceRecording, type VoiceRecording } from '../api/voiceRecording';
import { prepareVoiceTranscription, transcribeVoice, type VoiceApproval } from '../api/voiceTranscription';

export interface VoiceInputTransport {
  start: StartVoiceRecording;
  prepare(audio: AttachmentData, signal: AbortSignal): Promise<VoiceApproval>;
  transcribe(audio: AttachmentData, plan: VoiceApproval, signal: AbortSignal): Promise<string>;
}
const browserTransport: VoiceInputTransport = {
  start: startBrowserVoiceRecording,
  prepare: prepareVoiceTranscription,
  transcribe: (audio, plan, signal) => transcribeVoice(audio, plan.expected, signal),
};
type Phase = 'idle' | 'starting' | 'recording' | 'preparing' | 'approval' | 'transcribing' | 'result';
interface VoiceRun {
  controller: AbortController; recording?: VoiceRecording; timer?: ReturnType<typeof setInterval>;
  audio?: AttachmentData; plan?: VoiceApproval; draft: string; finishing?: boolean;
}
export function ComposerVoiceInput(props: {
  identity: string; draft: string; onDraft(value: string): void; disabled?: boolean; interrupted?: boolean;
  transport?: VoiceInputTransport; onConfigure(): void;
}) {
  const transport = props.transport ?? browserTransport, latest = useRef(props);
  const active = useRef<VoiceRun | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('idle'), [seconds, setSeconds] = useState(0), [level, setLevel] = useState(0);
  const [message, setMessage] = useState(''), [result, setResult] = useState(''), [summary, setSummary] = useState('');
  const clear = () => {
    const run = active.current; active.current = undefined;
    if (run) { run.controller.abort(); run.recording?.cancel(); clearInterval(run.timer); }
  };
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    // 会话／宿主外部状态变化必须同步释放设备，防止旧操作在新会话回填。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    clear(); setPhase('idle'); setMessage(''); setResult('');
    return clear;
  }, [props.identity, props.interrupted]);
  const cancel = () => { clear(); setPhase('idle'); setMessage(''); setResult(''); };
  const finish = async () => {
    const run = active.current; if (!run?.recording || run.finishing) return;
    run.finishing = true;
    clearInterval(run.timer); setPhase('preparing');
    const current = () => active.current === run && !run.controller.signal.aborted;
    try {
      run.audio = await run.recording.stop();
      if (!current()) return;
      run.plan = await transport.prepare(run.audio, run.controller.signal);
      if (current()) { setSummary(run.plan.summary); setPhase('approval'); }
    } catch (error) { if (current()) { clear(); setPhase('idle'); setMessage(error instanceof Error ? error.message : '录音处理失败'); } }
  };
  const finishRef = useRef(finish); useLayoutEffect(() => { finishRef.current = finish; });
  const start = async () => {
    if (active.current || props.disabled) return;
    const run: VoiceRun = { controller: new AbortController(), draft: props.draft };
    active.current = run; setMessage(''); setSeconds(0); setLevel(0); setPhase('starting');
    try {
      run.recording = await transport.start(run.controller.signal, value => { if (active.current === run) setLevel(value); }, () => { void finishRef.current(); });
      if (active.current !== run) { run.recording.cancel(); return; }
      const began = Date.now(); setPhase('recording');
      run.timer = setInterval(() => {
        if (active.current !== run) return;
        const elapsed = Math.floor((Date.now() - began) / 1000); setSeconds(elapsed);
        if (elapsed >= VOICE_MAX_SECONDS) void finishRef.current();
      }, 200);
    } catch (error) {
      if (active.current === run) { clear(); setPhase('idle'); setMessage(error instanceof Error ? error.message : '麦克风不可用，请检查系统权限'); }
    }
  };
  const transcribe = async () => {
    const run = active.current; if (!run?.audio || !run.plan || phase !== 'approval') return;
    setPhase('transcribing');
    try {
      const text = await transport.transcribe(run.audio, run.plan, run.controller.signal);
      if (active.current !== run || run.controller.signal.aborted) return;
      clear();
      if (latest.current.draft !== run.draft) { setResult(text); setPhase('result'); setMessage('输入已变化，识别结果已保留'); }
      else { latest.current.onDraft(run.draft + (run.draft && !/\s$/.test(run.draft) ? '\n' : '') + text); setPhase('idle'); setMessage('已填入草稿'); }
    } catch (error) {
      if (active.current === run) { clear(); setPhase('idle'); setMessage(error instanceof Error ? error.message : '转写失败，请重试'); }
    }
  };
  const live = phase === 'recording', busy = ['starting', 'preparing', 'transcribing'].includes(phase);
  return <div className="cg-voice-input">
    <button type="button" className={'cg-voice-trigger' + (live ? ' is-recording' : '')} aria-label={live ? '结束语音录音' : '语音输入'}
      title={live ? '结束录音' : '语音输入'} aria-pressed={live} disabled={props.disabled || busy || phase === 'approval'}
      onClick={() => { if (live) void finish(); else if (phase === 'result') cancel(); else void start(); }}>
      {busy ? <LoaderCircle size={16} className="cg-voice-spinner" /> : live ? <Square size={16} fill="currentColor" /> : <Mic size={16} />}
    </button>
    {(phase !== 'idle' || message) && <div className="cg-voice-popover" role="group" aria-label="语音输入状态">
      <div className="cg-voice-status"><span role="status">{live ? `正在录音 ${seconds}s / 60s` : phase === 'starting' ? '正在打开麦克风…'
        : phase === 'preparing' ? '正在准备转写…' : phase === 'approval' ? '录音已结束' : phase === 'transcribing' ? '正在转写…' : message}</span>
        <button type="button" aria-label="取消语音输入" onClick={cancel}><X size={16} /></button></div>
      {live && <div className="cg-voice-wave" aria-label="录音音量">{[.5, .85, 1, .7, .4].map((scale, index) => <i key={index} style={{ height: 3 + level * scale * 19 }} />)}
        <button type="button" onClick={() => void finish()}>结束录音</button></div>}
      {phase === 'approval' && <><p>将录音发送至已配置的 ASR 端点；费用以端点配置为准。</p><details open><summary>转写端点与费用</summary><p>{summary}</p></details>
        <button type="button" className="btn primary" onClick={() => void transcribe()}>转写并填入草稿</button></>}
      {phase === 'result' && <><textarea aria-label="语音识别结果" readOnly value={result} /><button type="button" onClick={() => {
        latest.current.onDraft(latest.current.draft + (latest.current.draft ? '\n' : '') + result); cancel();
      }}>追加到当前草稿</button></>}
      {phase === 'idle' && message.includes('ASR') && <button type="button" onClick={props.onConfigure}>配置语音转写</button>}
    </div>}
  </div>;
}
