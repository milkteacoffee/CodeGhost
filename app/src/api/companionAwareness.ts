import type { CompanionFrequency } from './personalization';

export const COMPANION_DRAFT_EVENT = 'codeghost:companion-draft';
export interface CompanionDraftSignal { sessionKey: string; long: boolean; trouble: boolean }

/** 草稿只在输入区做本地匹配；事件不携带原文、路径或附件，不保存、不调用模型。 */
export function companionDraftSignal(sessionKey: string, text: string): CompanionDraftSignal {
  return { sessionKey, long: [...text].length > 50, trouble: /报错|烦|救命/.test(text) };
}
export function publishCompanionDraft(sessionKey: string, text: string): void {
  window.dispatchEvent(new CustomEvent(COMPANION_DRAFT_EVENT, { detail: companionDraftSignal(sessionKey, text) }));
}

/** 安静模式完全禁用主动提示；其余模式有冷却，不逐键打断输入。 */
export function companionDraftHint(signal: CompanionDraftSignal, frequency: CompanionFrequency, now: number, last: number): string {
  const cooldown = frequency === 'chatty' ? 60_000 : 180_000;
  if (frequency === 'quiet' || now - last < cooldown) { return ''; }
  if (signal.trouble) { return '遇到麻烦了？要不要一起理一理？'; }
  return signal.long ? '写得很认真呢。需要时，随时叫我。' : '';
}
