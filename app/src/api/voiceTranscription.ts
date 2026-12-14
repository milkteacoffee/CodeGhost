import type { AttachmentData } from './attachments';
import { approveTranscriptionPlan, executeTranscriptionPlan, prepareTranscriptionPlan, type TranscriptionPlan } from './generation/transcription';

export interface VoiceApproval { summary: string; expected: string }
async function approvalIdentity(plan: TranscriptionPlan): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({
    source: plan.sourceSha256, endpoint: plan.endpoint, model: plan.model, summary: plan.summary,
  })));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}
export async function prepareVoiceTranscription(audio: AttachmentData): Promise<VoiceApproval> {
  const plan = await prepareTranscriptionPlan(audio);
  return { summary: plan.summary, expected: await approvalIdentity(plan) };
}
/** 再次准备并核对用户确认的音频、端点与价格快照；跨CLI不能复用旧配置授权。 */
export async function transcribeVoice(audio: AttachmentData, expected: string, signal?: AbortSignal, sessionId?: string): Promise<string> {
  signal?.throwIfAborted();
  const plan = await prepareTranscriptionPlan(audio);
  if (!/^[a-f0-9]{64}$/.test(expected) || await approvalIdentity(plan) !== expected) throw new Error('转写配置已变化，请重新确认；未发送音频');
  signal?.throwIfAborted();
  const result = await executeTranscriptionPlan(approveTranscriptionPlan(plan), signal, sessionId);
  if (!result.success) throw new Error(result.error);
  if (result.evidence.omittedCharacters) throw new Error('转写文本超出长度限制，请缩短录音后重试');
  return result.text;
}
