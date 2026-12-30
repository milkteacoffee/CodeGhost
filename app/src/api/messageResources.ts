import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './keyring';
import { MAX_ATTACHMENTS, validateAttachments, type AttachmentData } from './attachments';

const PREFIX = 'codeghost.message-resource.';
// 双重JSON转义后仍小于IDE单帧上限，避免多行文本复制到插件时截断。
const CHUNK_CHARS = 64 * 1024;
const MAX_RESOURCE_CHARS = 60 * 1024 * 1024;
export interface SavedAttachment { imageLabel?: string; name: string; kind: AttachmentData['kind']; size: number; notice?: string; preview?: string; resourceId?: string; recipient?: string }
export type AttachmentSlot = { data: AttachmentData } | { missing: SavedAttachment };
export interface AttachmentRecipient { providerId: string; model: string; baseUrl?: string; protocol?: string }
const browserResources = new Map<string, string>();
let externalReader: ((key: string) => Promise<string | null>) | undefined;
/** IDE通过本地核心按块读取；解除绑定不会影响随后安装的读取通道。 */
export function configureMessageResourceReader(reader: (key: string) => Promise<string | null>) {
  externalReader = reader; return () => { if (externalReader === reader) externalReader = undefined; };
}
const read = (key: string) => externalReader ? externalReader(key) : isTauri() ? invoke<string | null>('persistent_kv_get', { key }) : Promise.resolve(browserResources.get(key) ?? null);
async function write(key: string, value: string) {
  if (!isTauri()) { browserResources.set(key, value); return; }
  const result = await invoke<{ swapped: boolean }>('persistent_kv_compare_exchange', { key, expected: null, value });
  if (!result.swapped) throw new Error('资源身份冲突，未覆盖原资源');
}
async function removeWritten(key: string, expected: string) {
  if (!isTauri()) { if (browserResources.get(key) === expected) browserResources.delete(key); return; }
  await invoke('persistent_kv_compare_exchange', { key, expected, value: null });
}
async function digest(text: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');
}
function resourceKey(id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('消息资源身份无效');
  return PREFIX + id;
}

/** 原资源独立分块保存，历史仅带引用；启动和普通配置同步不得加载原图。 */
export async function retainMessageAttachments(attachments: readonly AttachmentData[], signal?: AbortSignal, target?: AttachmentRecipient): Promise<SavedAttachment[]> {
  validateAttachments(attachments);
  const recipient = target && attachments.length ? await recipientKey(target) : undefined;
  const saved: SavedAttachment[] = [];
  const written: Array<{ key: string; value: string }> = [];
  const persist = async (key: string, value: string) => {
    signal?.throwIfAborted(); await write(key, value); written.push({ key, value }); signal?.throwIfAborted();
  };
  try {
  for (const attachment of attachments) {
    const id = crypto.randomUUID(), key = resourceKey(id);
    const raw = JSON.stringify(attachment);
    if (raw.length > MAX_RESOURCE_CHARS) throw new Error('单个消息资源超过保存上限，输入已保留');
    const hashes: string[] = [];
    for (let offset = 0; offset < raw.length; offset += CHUNK_CHARS) {
      const chunk = raw.slice(offset, offset + CHUNK_CHARS); hashes.push(await digest(chunk));
      await persist(key + '.' + (hashes.length - 1), JSON.stringify(chunk));
    }
    await persist(key, JSON.stringify({ version: 1, chars: raw.length, hashes }));
    const { name, kind, size, notice, preview } = attachment;
    saved.push({ name, kind, size, notice, preview, resourceId: id,
      ...(kind === 'image' && attachment.imageLabel ? { imageLabel: attachment.imageLabel } : {}), ...(recipient ? { recipient } : {}) });
  }
  return saved;
  } catch (error) {
    let incomplete = false;
    for (const item of written) { try { await removeWritten(item.key, item.value); } catch { incomplete = true; } }
    if (incomplete) console.warn('未完成的消息资源暂未全部回收，未提交本轮消息');
    throw error;
  }
}

/** 只读取应用自身的已保存资源，不按历史中的任意路径读取或自动联网。 */
export async function restoreMessageAttachment(attachment: SavedAttachment,
  load: (key: string) => Promise<string | null> = read): Promise<AttachmentData> {
  if (!attachment.resourceId) throw new Error('这条旧记录未保留原资源，可单独复制现有预览');
  const key = resourceKey(attachment.resourceId), raw = await load(key);
  if (!raw || raw.length > 64 * 1024) throw new Error('消息原资源不存在或已损坏');
  const manifest = JSON.parse(raw);
  if (!manifest || typeof manifest !== 'object' || manifest.version !== 1 || !Number.isSafeInteger(manifest.chars) || manifest.chars < 1 || manifest.chars > MAX_RESOURCE_CHARS
    || !Array.isArray(manifest.hashes) || manifest.hashes.length !== Math.ceil(manifest.chars / CHUNK_CHARS)
    || !manifest.hashes.every((hash: unknown) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) throw new Error('消息资源清单无效');
  const chunks: string[] = [];
  for (const [index, hash] of manifest.hashes.entries()) {
    const value = await load(key + '.' + index);
    if (!value || value.length > CHUNK_CHARS * 6 + 2) throw new Error('消息资源分块缺失');
    const chunk: unknown = JSON.parse(value);
    if (typeof chunk !== 'string' || chunk.length > CHUNK_CHARS || await digest(chunk) !== hash) throw new Error('消息资源校验失败');
    chunks.push(chunk);
  }
  const content = chunks.join(''); if (content.length !== manifest.chars) throw new Error('消息资源不完整');
  const result = JSON.parse(content) as AttachmentData; validateAttachments([result]);
  if (result.name !== attachment.name || result.kind !== attachment.kind || result.size !== attachment.size) throw new Error('消息资源与原记录不符');
  return result;
}

// 仅保存目标摘要，避免把用户配置中的地址写入历史。
const recipientKey = (target: AttachmentRecipient) =>
  digest(JSON.stringify([target.providerId, target.model, target.baseUrl || '', target.protocol || '']));

export async function sameAttachmentRecipient(saved: readonly SavedAttachment[], target: AttachmentRecipient) {
  if (!saved.length) return true;
  const key = await recipientKey(target);
  return saved.every(item => item.recipient === key);
}

/** 串行按原位读取，避免多个大文件同时解码。缺件只占据自己的位置，不用同名文件或预览代替。 */
export async function restoreAttachmentSlots(saved: readonly SavedAttachment[], signal?: AbortSignal): Promise<AttachmentSlot[]> {
  if (saved.length > MAX_ATTACHMENTS) throw new Error('原附件数量超限，请分批发送');
  const slots: AttachmentSlot[] = [], loaded: AttachmentData[] = [];
  for (const item of saved) {
    signal?.throwIfAborted();
    try {
      const data = await restoreMessageAttachment(item);
      validateAttachments([...loaded, data]);
      loaded.push(data);
      slots.push({ data });
    } catch { slots.push({ missing: item }); }
  }
  signal?.throwIfAborted();
  return slots;
}

export function moveAttachment<T>(items: T[], from: number, to: number): T[] {
  if (from === to || !Number.isInteger(from) || !Number.isInteger(to)
    || from < 0 || from >= items.length || to < 0 || to >= items.length) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
