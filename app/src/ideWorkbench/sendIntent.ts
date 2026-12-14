import type { Snapshot } from './protocol';

export interface IdeSendIntent { text: string; context: string; binding: string; epoch: number; sessionId: string; workspace: string }

export function ideSendBinding(snapshot?: Snapshot): string {
  return JSON.stringify([snapshot?.sessionId, snapshot?.workspace,
    snapshot?.panels?.find(item => item.selected)?.id, snapshot?.conversations?.find(item => item.selected)?.id]);
}

/** 选模屏障可以更新模型；会话、工程、附件和授权变化则必须重新确认本次输入。 */
export function ideSendContext(snapshot?: Snapshot): string {
  if (!snapshot) { return ''; }
  return JSON.stringify([snapshot.sessionId, snapshot.workspace,
    snapshot.panels?.find(item => item.selected)?.id, snapshot.conversations?.find(item => item.selected)?.id,
    snapshot.references, snapshot.attachments.map(item => item.path), snapshot.referenceRoots,
    snapshot.permission, snapshot.interactionMode, snapshot.accessScope, snapshot.computerTarget?.id]);
}

export function captureIdeSendIntent(text: string, snapshot: Snapshot | undefined, epoch: number): IdeSendIntent {
  if (!snapshot || !snapshot.workspace || !text.trim()) { throw new Error('任务环境尚未就绪，输入已保留'); }
  return { text, context: ideSendContext(snapshot), binding: ideSendBinding(snapshot), epoch,
    sessionId: snapshot.sessionId, workspace: snapshot.workspace };
}

export function assertIdeSendIntent(intent: IdeSendIntent, snapshot: Snapshot | undefined, text: string, epoch: number) {
  if (intent.epoch !== epoch || intent.context !== ideSendContext(snapshot)) {
    throw new Error('会话、项目或任务上下文已变化，本次未发送，输入已保留');
  }
  if (text !== intent.text) { throw new Error('等待期间输入已修改，本次未发送，请确认后重试'); }
}

/** 旧受理事件不能清空等待期间新写的草稿，也不能清空另一个会话的输入。 */
export function acceptedIdeDraft(intent: IdeSendIntent | undefined, snapshot: Snapshot | undefined,
  current: { text: string; epoch: number; acceptedText?: string }): boolean {
  return Boolean(intent && intent.epoch === current.epoch && intent.binding === ideSendBinding(snapshot)
    && intent.text === current.text && (current.acceptedText === undefined || intent.text === current.acceptedText));
}
