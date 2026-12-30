import type { Message } from '../data/types';
import type { AttachmentData } from './attachments';
import { checkResources, MAX_DRAFT_CHARS, readDraftResources, releaseDraftResources, stageDraftResources, type DraftResource } from './draftResources';
import { compareExchangePersistentItem, persistentStorage, readPersistentItem, reportPersistenceIssue, updatePersistentItem } from './persistentKv';
import { containsPastedCredential } from './pasteConfig/chatGuard';

export const COMPOSER_DRAFTS_KEY = 'codeghost.composer-drafts.v1';
type References = NonNullable<Message['references']>;
export interface ComposerDraft { key: string; text: string; savedAt: number; revision: string; resources?: DraftResource[]; references?: References }
export interface ComposerInputDraft { text: string; attachments: AttachmentData[]; references: References }
export const hasDraftExtras = (draft: ComposerDraft) => Boolean(draft.resources?.length || draft.references?.length);
function validReferences(items: References) {
  return Array.isArray(items) && items.every(item => item && item.block === 'text' && typeof item.sessionId === 'string'
    && typeof item.messageId === 'string' && typeof item.text === 'string' && (item.runId === undefined || typeof item.runId === 'string')
    && (item.role === undefined || item.role === 'user' || item.role === 'assistant')
    && (item.context === undefined || item.context === 'history'));
}
function checkDraftText(text: string, references: References) {
  if (containsPastedCredential(text) || references.some(item => containsPastedCredential(item.text))) throw new Error('草稿包含疑似认证信息，未写入历史草稿');
}
interface Drafts { version: 1; entries: ComposerDraft[] }
export function parseComposerDrafts(raw: string | null): Drafts {
  if (raw === null) return { version: 1, entries: [] };
  if (raw.length > 2 * 1024 * 1024) throw new Error('草稿存储达到上限，原记录已保留');
  const value = JSON.parse(raw) as Drafts;
  if (value?.version !== 1 || !Array.isArray(value.entries) || value.entries.length > 100) throw new Error('草稿存储格式无效，原记录已保留');
  const seen = new Set<string>();
  let total = 0;
  for (const entry of value.entries) {
    if (!entry || typeof entry.key !== 'string' || !entry.key || entry.key.length > 512 || seen.has(entry.key)
      || typeof entry.text !== 'string' || (!entry.text.trim() && !hasDraftExtras(entry)) || entry.text.length > 200000
      || (entry.references !== undefined && !validReferences(entry.references))
      || typeof entry.revision !== 'string' || !entry.revision || entry.revision.length > 128
      || !Number.isSafeInteger(entry.savedAt) || entry.savedAt < 0 || entry.savedAt > 8640000000000000) throw new Error('草稿记录无效，原记录已保留');
    seen.add(entry.key);
    if (entry.resources !== undefined) total += checkResources(entry.resources);
  }
  if (total > 4 * MAX_DRAFT_CHARS) throw new Error('历史草稿附件已达存储上限，请清理不需要的草稿');
  return value;
}
export function readComposerDraft(key: string): ComposerDraft | undefined {
  return parseComposerDrafts(persistentStorage.getItem(COMPOSER_DRAFTS_KEY)).entries.find(entry => entry.key === key);
}
export function changeComposerDraft(raw: string | null, key: string, next: ComposerDraft | undefined, expected?: string): string {
  const data = parseComposerDrafts(raw);
  const current = data.entries.find(entry => entry.key === key);
  if (next && current?.revision === next.revision) return raw!;
  if (current?.revision !== expected) throw new Error('草稿已在其他窗口变化，请重新打开会话后核对；当前输入仍保留');
  const entries = data.entries.filter(entry => entry.key !== key);
  if (next) entries.push(next);
  const encoded = JSON.stringify({ version: 1, entries });
  parseComposerDrafts(encoded);
  return encoded;
}
export function saveComposerDraft(key: string, text: string, expected?: string): ComposerDraft | undefined {
  if (containsPastedCredential(text)) throw new Error('草稿包含疑似认证信息，未写入历史草稿');
  const next = text.trim() ? { key, text, savedAt: Date.now(), revision: crypto.randomUUID() } : undefined;
  updatePersistentItem(COMPOSER_DRAFTS_KEY, raw => {
    const previous = parseComposerDrafts(raw).entries.find(item => item.key === key);
    if (previous && hasDraftExtras(previous)) throw new Error('图文草稿需单独确认');
    return changeComposerDraft(raw, key, next, expected);
  });
  return next;
}

async function cleanup(key: string, resources: DraftResource[]) {
  try { await releaseDraftResources(key, resources); }
  catch { reportPersistenceIssue(COMPOSER_DRAFTS_KEY, '部分已移除的草稿附件尚未清理。'); }
}

/** 原件写完再提交索引，成功后才回收本会话旧原件。其他窗口修改不同会话时允许重试合并。 */
export async function saveComposerInput(key: string, { text, attachments, references }: ComposerInputDraft, expected?: string) {
  checkDraftText(text, references);
  let raw = await readPersistentItem(COMPOSER_DRAFTS_KEY);
  const previous = parseComposerDrafts(raw).entries.find(entry => entry.key === key);
  if (previous?.revision !== expected) throw new Error('草稿已在其他窗口变化');
  const before = previous?.resources ?? [], written: DraftResource[] = [];
  let uncertain = false;
  try {
    const resources = await stageDraftResources(key, attachments, before, written);
    const next = text.trim() || resources.length || references.length ? {
      key, text, savedAt: Date.now(), revision: crypto.randomUUID(),
      ...(resources.length && { resources }), ...(references.length && { references }),
    } : undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      const value = changeComposerDraft(raw, key, next, expected);
      uncertain = true;
      const result = await compareExchangePersistentItem(COMPOSER_DRAFTS_KEY, raw, value);
      uncertain = false;
      if (!result.swapped) { raw = result.currentValue; continue; }
      await cleanup(key, before.filter(item => !resources.some(entry => entry.id === item.id)));
      return next;
    }
    throw new Error('草稿并发写入，未能保存');
  } catch (error) {
    // 原生写入已发生但回执丢失时，不能删除可能已被正式索引引用的资源。
    if (!uncertain) await cleanup(key, written);
    throw error;
  }
}

export async function restoreComposerInput(candidate: ComposerDraft): Promise<ComposerInputDraft> {
  const { key, text, references = [], resources = [] } = candidate;
  checkDraftText(text, references);
  const attachments = await readDraftResources(key, resources);
  const latest = parseComposerDrafts(await readPersistentItem(COMPOSER_DRAFTS_KEY)).entries.find(entry => entry.key === key);
  if (latest?.revision !== candidate.revision) throw new Error('草稿已在其他窗口变化');
  return { text, attachments, references };
}
