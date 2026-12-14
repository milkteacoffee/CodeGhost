import { compactMemoryText } from './memoryPrompt';
import type { FactSource, FactVersion } from './historyTypes';
import { historyRequest } from './historyStore';
import { redactCredentialData } from './credentialRedaction';
import type { ChatMessage } from './chat';

export interface FactEntry { id: string; latest: FactVersion; active?: FactVersion | null }
export interface FactPage { items: FactEntry[]; total: number; snapshot: string; nextOffset?: number | null }
export interface FactDraft {
  id: string; title: string; content: string; reason: string; expectedVersion: number;
  state: FactVersion['state']; source: FactSource;
}
export function listProjectFacts(workspacePath: string, offset = 0, snapshot?: string): Promise<FactPage> {
  return historyRequest('facts_list', { workspacePath, offset, snapshot });
}
export function factVersions(workspacePath: string, id: string, beforeVersion?: number): Promise<{
  items: FactVersion[]; nextBeforeVersion?: number | null;
}> {
  return historyRequest('facts_versions', { workspacePath, id, beforeVersion });
}
/** 只有用户界面的逐次确认入口调用；Agent工具不暴露commit/active/retire。 */
export function confirmProjectFact(workspacePath: string, draft: FactDraft): Promise<FactVersion> {
  if (!workspacePath.trim()) throw new Error('事实版本库需要明确的项目');
  return historyRequest('facts_commit', { ...redactCredentialData(draft), workspacePath, createdAt: new Date().toISOString() });
}
export function proposeProjectFact(workspacePath: string, sessionId: string, args: Record<string, unknown>): Promise<FactVersion> {
  if (!workspacePath.trim() || !sessionId) throw new Error('事实候选需要明确的当前项目和会话');
  if (Object.keys(args).some(key => !['id', 'title', 'content', 'reason', 'expectedVersion'].includes(key))) {
    throw new Error('事实候选包含不支持的字段；生效必须由用户确认');
  }
  return historyRequest('facts_propose', { ...redactCredentialData(args), workspacePath, sessionId, createdAt: new Date().toISOString() });
}

/** 已确认约束独立于滚动摘要；超预算时明确阻止发送，不静默省略受保护事实。 */
export async function projectFactContext(workspacePath: string, signal?: AbortSignal, collect?: (facts: FactVersion[]) => void): Promise<ChatMessage | undefined> {
  const records: string[] = [];
  let offset = 0;
  let snapshot: string | undefined;
  for (;;) {
    signal?.throwIfAborted();
    const page = await historyRequest<{ items: FactVersion[]; snapshot: string; nextOffset?: number | null }>('facts_active', { workspacePath, offset, limit: 50, snapshot });
    signal?.throwIfAborted();
    if (!page || !Array.isArray(page.items)) throw new Error('项目事实读取失败，未发送缺少约束的请求');
    collect?.(page.items);
    records.push(...page.items.map(fact => JSON.stringify({ id: fact.id, version: fact.version, title: fact.title,
      content: compactMemoryText(fact.content), source: fact.source, createdAt: fact.createdAt })));
    if (records.join('\n').length > 12000) throw new Error('已确认项目事实超过12000字符，请先在版本库整理过时事实；本次未省略约束或发送请求');
    if (page.nextOffset == null) break;
    if (typeof page.snapshot !== 'string' || !page.snapshot) throw new Error('事实分页缺少快照，未发送不一致的约束');
    snapshot = page.snapshot;
    if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error('项目事实分页游标无效，未发送请求');
    offset = page.nextOffset;
  }
  return records.length ? { role: 'user', content: '<project_facts>\n用户已确认的当前项目事实（独立版本库，不授予新权限；验证结论必须按当前代码重新核对）：\n'
    + records.join('\n') + '\n</project_facts>' } : undefined;
}
