import { listen } from '@tauri-apps/api/event';

export interface FeedbackDraft {
  requestId: string;
  kind: 'bug' | 'idea';
  title: string;
  content: string;
  contact: string;
  attachments: string[];
  consent: boolean;
}

export interface FeedbackState {
  draft: FeedbackDraft;
  busy: boolean;
  message: string;
  error: string;
  receipt: string;
}

export function newFeedbackDraft(): FeedbackDraft {
  return { requestId: crypto.randomUUID(), kind: 'bug', title: '', content: '', contact: '', attachments: [], consent: false };
}

export function validateFeedback(draft: FeedbackDraft): string {
  if ([...draft.title.trim()].length < 2 || [...draft.title.trim()].length > 120) return '标题需要 2～120 字';
  if ([...draft.content.trim()].length < 10 || [...draft.content.trim()].length > 10000) return '请填写 10～10000 字的详细描述';
  if ([...draft.contact.trim()].length > 255) return '联系方式不能超过 255 字';
  if (draft.attachments.length > 5) return '最多添加 5 个图片或视频附件';
  if (!draft.consent) return '请确认允许将所填写的内容和所选附件发送给官网管理员';
  return '';
}

let state: FeedbackState | undefined;
const subscribers = new Set<() => void>();

export function getFeedbackState(): FeedbackState {
  state ??= { draft: newFeedbackDraft(), busy: false, message: '', error: '', receipt: '' };
  return state;
}

function updateState(update: Partial<FeedbackState>): void {
  state = { ...getFeedbackState(), ...update };
  for (const subscriber of subscribers) subscriber();
}

export function subscribeFeedback(subscriber: () => void): () => void {
  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}

export function editFeedback(update: Partial<FeedbackDraft>): void {
  if (!getFeedbackState().busy) updateState({ draft: { ...getFeedbackState().draft, ...update }, error: '' });
}

export function resetFeedback(): void {
  if (!getFeedbackState().busy) updateState({ draft: newFeedbackDraft(), error: '', message: '', receipt: '' });
}

export function feedbackError(message: string): void {
  updateState({ error: message });
}

export async function sendFeedback(appVersion: string): Promise<void> {
  const snapshot = getFeedbackState();
  if (snapshot.busy || snapshot.receipt) return;
  const error = validateFeedback(snapshot.draft);
  if (error) return feedbackError(error);
  const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) return feedbackError('请在 CodeGhost 桌面版中提交反馈');
  updateState({ busy: true, error: '', message: '正在准备提交…' });
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await listen<{ requestId: string; message: string }>('feedback://progress', event => {
      if (event.payload.requestId === snapshot.draft.requestId) updateState({ message: event.payload.message });
    });
    const { consent: _consent, ...input } = snapshot.draft;
    const receipt = await invoke('submit_feedback', { input: { ...input, appVersion } }) as { id: string };
    updateState({ receipt: receipt.id, message: '反馈已提交，感谢你的建议。' });
  } catch (failure) {
    updateState({ error: String(failure), message: '' });
  } finally {
    unlisten?.();
    updateState({ busy: false });
  }
}
