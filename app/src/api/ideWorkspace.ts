import type { Session } from '../data/types';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { projectContains, sessionProjectRoot } from './sessionProjectBinding';
import { serializeSessionStorage } from './sessionPersistence';
import { sessionToMarkdown } from './sessionExport';
import { forkSession } from './sessionFork';
import { materializeHistory } from './historyContext';
import { redactCredentialText } from './credentialRedaction';
import { moveSessionBefore } from './sessionOrder';

export interface IdeWorkspaceAction { action: string; sessionId?: string; revision?: string; title?: string;
  archived?: boolean; pinned?: boolean; index?: number; format?: string; [key: string]: unknown }
export interface IdeWorkspaceStore {
  read: () => Promise<string | null>;
  compare: (expected: string | null, value: string) => Promise<{ swapped: boolean }>;
  hydrate?: (session: Session) => Promise<Session>;
  id?: () => string;
  revision?: (session: Session) => string;
}
const clean = (value: string) => redactCredentialText(value).replace(/[\x00-\x1f\x7f]/g, ' ').trim();

/** 修订只用于并发检测；实际写入仍由共享存储的完整原文 CAS 决定。 */
export function ideSessionRevision(session: Session): string {
  let hash = 2166136261;
  const text = JSON.stringify(session);
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16) + ':' + text.length;
}

export async function ideSessionAction(workspace: string, action: IdeWorkspaceAction, store: IdeWorkspaceStore) {
  const raw = await store.read();
  const saved = JSON.parse(raw ?? '{"work":[]}') as { work: Session[] };
  if (!saved || !Array.isArray(saved.work) || !sessionWorkspaceKey(workspace)) throw new Error('会话存储格式无效');
  const sessions = saved.work.filter(session => session && projectContains(sessionProjectRoot(session), workspace));
  if (action.action === 'sessionList') {
    const list = sessions.filter(session => Boolean(session.archivedAt) === Boolean(action.archived))
      .sort((a, b) => (a.listOrder ?? Number.MAX_SAFE_INTEGER) - (b.listOrder ?? Number.MAX_SAFE_INTEGER)
        || Number(Boolean((b as Session & { pinned?: boolean }).pinned)) - Number(Boolean((a as Session & { pinned?: boolean }).pinned))
        || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    return { sessions: list.slice(0, 200).map(session => ({ id: session.id, title: clean(session.title),
      updatedAt: session.updatedAt, archived: Boolean(session.archivedAt), pinned: Boolean((session as Session & { pinned?: boolean }).pinned),
      unread: Boolean(session.attention), model: session.model, revision: ideSessionRevision(session) })), omitted: Math.max(0, list.length - 200) };
  }
  const matches = sessions.filter(session => session.id === action.sessionId);
  if (matches.length !== 1 || saved.work.filter(session => session.id === action.sessionId).length !== 1) throw new Error('会话不存在或不属于当前项目');
  const session = matches[0];
  const revision = store.revision?.(session) ?? ideSessionRevision(session);
  if (action.action === 'sessionInfo') return { sessionId: session.id, title: clean(session.title),
    revision, running: session.status === 'run', archived: Boolean(session.archivedAt) };
  if (session.status === 'run') throw new Error('会话仍在执行，请结束后操作');
  if (action.revision !== revision) throw new Error('会话已变化，请刷新后重试');
  let result: Record<string, unknown> = {};
  if (action.action === 'sessionExport' || action.action === 'sessionFork') {
    const complete = await (store.hydrate ?? materializeHistory)(session);
    if (action.action === 'sessionExport') {
      const content = sessionToMarkdown(complete);
      if (new TextEncoder().encode(content).byteLength > 350_000) throw new Error('会话较大，请从桌面版导出完整记录');
      return { content, title: clean(session.title), format: 'md' };
    }
    const index = action.index === undefined ? complete.messages.length : Number(action.index);
    const fork = forkSession(complete, { id: store.id?.() ?? crypto.randomUUID(), messageIndex: index });
    if (saved.work.some(session => session.id === fork.session.id)) throw new Error('新会话身份冲突，请重试');
    saved.work.unshift(fork.session); result = { sessionId: fork.session.id };
    if (action.prepare === true) {
      const message = complete.messages[index];
      if (message?.t !== 'user') throw new Error('编辑位置必须是用户消息');
      if (message.attachments?.length) {
        // 历史只保留预览时不能伪装为可重新提交的原图，要求用户重新附加。
        result.reattachRequired = true;
      }
      const references = message.references?.slice(0, 8).map(reference =>
        `引用${reference.role === 'assistant' ? ' CodeGhost' : '你'}\n${redactCredentialText(reference.text).slice(0, 1200).split('\n').map(line => '> ' + line).join('\n')}\n\n`).join('') ?? '';
      result.draft = references + redactCredentialText(message.text ?? '');
      result.draftPrefix = references;
    }
  } else if (action.action === 'sessionRename') {
    const title = typeof action.title === 'string' ? clean(action.title) : '';
    if (!title || title.length > 120) throw new Error('会话名称需为1至120字');
    session.title = title;
    session.updatedAt = new Date().toISOString();
  } else if (action.action === 'sessionMove') {
    saved.work = moveSessionBefore(saved.work, session.id, String(action.targetSessionId ?? ''));
  } else if (action.action === 'sessionPin') {
    (session as Session & { pinned?: boolean }).pinned = Boolean(action.pinned);
  } else if (action.action === 'sessionArchive') {
    session.archivedAt = action.archived ? new Date().toISOString() : undefined;
  } else if (action.action === 'sessionDelete') {
    saved.work = saved.work.filter(item => item !== session);
  } else throw new Error('不支持的会话操作');
  if (!(await store.compare(raw, serializeSessionStorage(saved))).swapped) throw new Error('会话已在其他窗口更新，请刷新后重试');
  return result;
}
