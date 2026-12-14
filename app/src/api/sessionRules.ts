import type { Message, Session } from '../data/types';
import { captureExplicitRules } from './explicitRules';
import { loadHistoryPage, type HistoryPageItem } from './historyStore';
import { learnSkillCandidates, type LearnedSkillCandidate } from './skillLearning';

function scanAnchor(message: Message): string {
  if (message.id) { return message.id; }
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify([message.t, message.text ?? '', message.historyRef?.digest])) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/** 升级后的旧会话按页回填明确规则；游标落在会话内，删除/停用不会每轮被历史复活。 */
export async function recoverSessionRules(session: Session, signal?: AbortSignal, currentText = ''): Promise<{
  ruleCapture: Session['ruleCapture']; skillCandidates: LearnedSkillCandidate[];
}> {
  const cursor = session.ruleCapture;
  const valid = cursor && Number.isSafeInteger(cursor.through) && cursor.through > 0
    && cursor.through <= session.messages.length && scanAnchor(session.messages[cursor.through - 1]) === cursor.anchor;
  let page: { key: string; items: HistoryPageItem[] } | undefined;
  let candidates = session.skillCandidates ?? [];
  for (let position = valid ? cursor.through : 0; position < session.messages.length; position++) {
    signal?.throwIfAborted();
    let message = session.messages[position];
    if (message.t !== 'user') { continue; }
    if (message.historyRef) {
      const ref = message.historyRef;
      if (page?.key !== ref.page) { page = { key: ref.page, items: await loadHistoryPage(session, ref, signal) }; }
      const item = page.items.find(entry => entry.position === position && entry.digest === ref.digest);
      if (!item || item.message.t !== 'user') { throw new Error('长期规则回填的用户消息来源校验失败，本次未发送'); }
      message = item.message;
    }
    await captureExplicitRules({ text: message.text ?? '', workspacePath: session.workspacePath || '',
      project: session.workspaceKind !== 'default' && Boolean(session.workspacePath), signal });
    candidates = learnSkillCandidates(candidates, message.text ?? '', `${session.id}:${position}`, session.workspacePath || '');
  }
  signal?.throwIfAborted();
  candidates = learnSkillCandidates(candidates, currentText, `${session.id}:${session.messages.length}`, session.workspacePath || '');
  return { ruleCapture: session.messages.length ? { through: session.messages.length,
    anchor: scanAnchor(session.messages[session.messages.length - 1]) } : undefined, skillCandidates: candidates };
}
