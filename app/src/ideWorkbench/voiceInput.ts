import type { VoiceInputTransport } from '../components/ComposerVoiceInput';
import type { AttachmentData } from '../api/attachments';
import type { VoiceApproval } from '../api/voiceTranscription';
import { post, request } from './protocol';

/** 原生采集与共享ASR隔离；取消仅关闭所属录音／转写，不停止其他任务。 */
export const ideVoiceInput: VoiceInputTransport = {
  async start(signal, onLevel) {
    const token = crypto.randomUUID();
    const cancel = () => { post('voiceCancel', { token }); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await request('voiceStart', { token }, signal);
      signal.throwIfAborted();
      let polling = false;
      const timer = setInterval(() => {
        if (polling || signal.aborted) return; polling = true;
        void request<{ level: number }>('voiceLevel', { token }, signal).then(value => onLevel(value.level), () => undefined).finally(() => { polling = false; });
      }, 250);
      const cleanup = () => { clearInterval(timer); signal.removeEventListener('abort', abort); signal.removeEventListener('abort', cancel); };
      const abort = () => { cleanup(); cancel(); };
      signal.addEventListener('abort', abort, { once: true });
      return { cancel() { cleanup(); cancel(); }, async stop() { cleanup(); return request<AttachmentData>('voiceStop', { token }, signal); } };
    } catch (error) { signal.removeEventListener('abort', cancel); cancel(); throw error; }
  },
  prepare: (audio, signal) => request<VoiceApproval & { error?: string }>('inspect', { operation: 'workspace', payload: { action: 'voiceInput', command: 'prepare', audio } }, signal)
    .then(value => { if (value.error) throw new Error(value.error); return value; }),
  transcribe: (audio, plan, signal) => request<{ text: string; error?: string }>('inspect', {
    operation: 'workspace', payload: { action: 'voiceInput', command: 'transcribe', token: crypto.randomUUID(), audio, expected: plan.expected },
  }, signal).then(value => { if (value.error) throw new Error(value.error); return value.text; }),
};
