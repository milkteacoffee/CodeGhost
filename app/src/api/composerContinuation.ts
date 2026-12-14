import type { Message, Session } from '../data/types';
import { isLatestTaskResult } from './taskCompletion';
import { workspacePathKey } from './workspacePreferences';
import { PREPARATION_FAILURE_PREFIX } from './failurePresentation';
import { isNewTaskRequest } from './continuationState';

export interface ComposerContinuation {
  mode: string;
  sessionId: string;
  workspacePath: string;
  message: Message;
  index: number;
  sessionEpoch: number;
  workspaceEpoch: number;
}

/** 仅绑定这次输入；不持久化消息对象，也不授予执行权限。 */
export function matchesComposerContinuation(target: ComposerContinuation | null, input: {
  session: Session;
  mode: string;
  workspacePath: string;
  sessionEpoch: number;
  workspaceEpoch: number;
  text?: string;
}): boolean {
  if (!target || isNewTaskRequest(input.text || '')) return false;
  const { session } = input;
  const workspace = workspacePathKey(target.workspacePath);
  return Boolean(workspace && !session.archivedAt
    && target.mode === input.mode && target.sessionId === session.id
    && target.sessionEpoch === input.sessionEpoch && target.workspaceEpoch === input.workspaceEpoch
    && workspace === workspacePathKey(input.workspacePath)
    && workspace === workspacePathKey(session.workspacePath || '')
    && workspace === workspacePathKey(target.message.taskWorkspacePath || '')
    && session.messages[target.index] === target.message
    && isLatestTaskResult(session.messages.slice(0, target.index + 1), target.index)
    && !session.messages.slice(target.index + 1).some(message =>
      ['user', 'text', 'agent', 'plan'].includes(message.t)
      || message.t === 'error' && !message.text?.startsWith(`${PREPARATION_FAILURE_PREFIX}\n`)));
}
