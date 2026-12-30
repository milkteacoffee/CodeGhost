import { verificationDigest } from './verificationIdentity';

export const PROMPT_HISTORY_LIMIT = 50;
const KEY_PREFIX = 'codeghost.prompt-history.v2.';
const LEGACY_KEY_PREFIX = 'codeghost.prompt-history.v1:';

function normalizedWorkspace(workspace: string): string {
  const normalized = workspace.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

/** 固定长度摘要只用于项目隔离，键及迁移标记均符合原生存储的字符与长度约束。 */
export function promptHistoryKey(workspace: string): string {
  const normalized = normalizedWorkspace(workspace);
  return KEY_PREFIX + (normalized ? verificationDigest(normalized) : 'general');
}

/** 旧键只从WebView旧存储读取；包含冒号和转义字符，不能提交给原生存储。 */
export function legacyPromptHistoryKey(workspace: string): string {
  return LEGACY_KEY_PREFIX + encodeURIComponent(normalizedWorkspace(workspace) || 'general');
}

/** 只识别旧版实际生成的输入历史键，不能把任意无效键改名后写入原生存储。 */
export function recoverPromptHistoryKey(key: string): string | undefined {
  if (!key.startsWith(LEGACY_KEY_PREFIX)) return;
  const encoded = key.slice(LEGACY_KEY_PREFIX.length);
  try {
    const workspace = decodeURIComponent(encoded);
    if (!workspace || encodeURIComponent(workspace) !== encoded) return;
    return promptHistoryKey(workspace === 'general' ? '' : workspace);
  } catch { return; }
}

/** 保留新版记录的顺序并补入旧记录；格式异常时不消费旧版待保存项。 */
export function mergeRecoveredPromptHistory(current: string | null, previous: string): string {
  const saved: unknown = JSON.parse(current ?? '[]');
  const legacy: unknown = JSON.parse(previous);
  if (![saved, legacy].every(value => Array.isArray(value) && value.every(item => typeof item === 'string'))) {
    throw new Error('输入历史格式无效，原记录已保留');
  }
  return JSON.stringify(normalizePromptHistory([...(saved as string[]), ...(legacy as string[])]));
}

/** 旧键必须绕过原生迁移桥读取；新记录存在时不让旧副本覆盖新内容，解析失败也不删除原值。 */
export function readPromptHistory(workspace: string, readers: {
  current: (key: string) => string | null; legacy: (key: string) => string | null;
}): string[] {
  try {
    const raw = readers.current(promptHistoryKey(workspace)) ?? readers.legacy(legacyPromptHistoryKey(workspace));
    return normalizePromptHistory(JSON.parse(raw ?? '[]'));
  } catch { return []; }
}

export function normalizePromptHistory(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string')
    .map(item => item.trim()).filter(Boolean))].slice(0, PROMPT_HISTORY_LIMIT);
}

export function addPromptHistory(history: readonly string[], prompt: string): string[] {
  return normalizePromptHistory([prompt, ...history]);
}

export function matchPromptHistory(history: readonly string[], query: string): string[] {
  const prefix = query.trim();
  if (!prefix) return [];
  const normalized = prefix.toLocaleLowerCase();
  const matches: string[] = [];
  for (const item of history) {
    if (item !== prefix && item.toLocaleLowerCase().startsWith(normalized)) matches.push(item);
    if (matches.length === 5) break;
  }
  return matches;
}

export interface PromptHistoryCursor { index: number; draft: string }
export function navigatePromptHistory(input: {
  history: readonly string[]; cursor: PromptHistoryCursor; draft: string; key: string;
  selectionStart: number; selectionEnd: number; explicit?: boolean;
}): { value: string; cursor: PromptHistoryCursor } | undefined {
  const { history, cursor, draft, key, selectionStart, selectionEnd } = input;
  if (!['ArrowUp', 'ArrowDown'].includes(key) || !history.length || selectionStart !== selectionEnd) return;
  const firstLine = !draft.slice(0, selectionStart).includes('\n');
  const lastLine = !draft.slice(selectionEnd).includes('\n');
  if (key === 'ArrowUp' && ((!input.explicit && cursor.index < 0 && !firstLine) || cursor.index >= history.length - 1)) return;
  if (key === 'ArrowDown' && (cursor.index < 0 || (!input.explicit && !lastLine))) return;
  const index = cursor.index + (key === 'ArrowUp' ? 1 : -1);
  const savedDraft = cursor.index < 0 ? draft : cursor.draft;
  return { value: index < 0 ? savedDraft : history[index], cursor: { index, draft: savedDraft } };
}

