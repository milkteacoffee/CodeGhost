import { persistentStorage, updatePersistentItem } from './persistentKv';
import { containsPastedCredential } from './pasteConfig/chatGuard';

export const COMPOSER_DRAFTS_KEY = 'codeghost.composer-drafts.v1';
export interface ComposerDraft { key: string; text: string; savedAt: number; revision: string }
interface Drafts { version: 1; entries: ComposerDraft[] }
export function parseComposerDrafts(raw: string | null): Drafts {
  if (raw === null) return { version: 1, entries: [] };
  if (raw.length > 2 * 1024 * 1024) throw new Error('草稿存储达到上限，原记录已保留');
  const value = JSON.parse(raw) as Drafts;
  if (value?.version !== 1 || !Array.isArray(value.entries) || value.entries.length > 100) throw new Error('草稿存储格式无效，原记录已保留');
  const seen = new Set<string>();
  for (const entry of value.entries) {
    if (!entry || typeof entry.key !== 'string' || !entry.key || entry.key.length > 512 || seen.has(entry.key)
      || typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 200000
      || typeof entry.revision !== 'string' || !entry.revision || entry.revision.length > 128
      || !Number.isSafeInteger(entry.savedAt) || entry.savedAt < 0 || entry.savedAt > 8640000000000000) throw new Error('草稿记录无效，原记录已保留');
    seen.add(entry.key);
  }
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
  updatePersistentItem(COMPOSER_DRAFTS_KEY, raw => changeComposerDraft(raw, key, next, expected));
  return next;
}
