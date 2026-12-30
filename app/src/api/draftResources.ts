import { MAX_ATTACHMENTS, MAX_IMAGE_ATTACHMENT_BYTES, validateAttachments, type AttachmentData } from './attachments';
import { containsPastedCredential } from './pasteConfig/chatGuard';
import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { verificationDigest } from './verificationIdentity';

// 与消息原件分区，沿用原生按需读取前缀。只保存当前快照的分块，不在索引里保存原图或缩略图。
const CHUNK = 1024 * 1024;
export const MAX_DRAFT_CHARS = 64 * 1024 * 1024;
export interface DraftResource { id: string; chars: number; hash: string }
const retained = new WeakMap<AttachmentData, DraftResource>();
const valid = (item: DraftResource) => item && typeof item.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id)
  && Number.isSafeInteger(item.chars) && item.chars > 0 && item.chars <= MAX_DRAFT_CHARS
  && typeof item.hash === 'string' && /^[a-f0-9]{64}$/.test(item.hash);
export function checkResources(resources: DraftResource[]): number {
  if (!Array.isArray(resources) || resources.length > MAX_ATTACHMENTS || !resources.every(valid)) throw new Error('草稿附件索引无效');
  const total = resources.reduce((sum, item) => sum + item.chars, 0);
  if (total > MAX_DRAFT_CHARS) throw new Error('草稿附件过大');
  return total;
}
function prefix(owner: string, resource: DraftResource) {
  if (!valid(resource)) throw new Error('草稿附件标识无效');
  return 'codeghost.message-resource.draft.' + verificationDigest(owner).slice(0, 32) + '.' + resource.id + '.';
}
async function hash(raw: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
function checkContent(item: AttachmentData) {
  if (typeof item.content !== 'string' || typeof item.name !== 'string' || typeof item.path !== 'string'
    || typeof item.mime !== 'string' || (item.preview !== undefined && !/^data:image\/(jpeg|png|webp|gif);base64,[\w+/]+=*$/.test(item.preview))) throw new Error('草稿附件格式不正确');
  if (item.kind === 'image' && (!/^image\/(png|jpeg|gif|webp)$/.test(item.mime) || !item.size || item.size > MAX_IMAGE_ATTACHMENT_BYTES
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.content) || item.content.length % 4
    || item.content.length / 4 * 3 - (item.content.endsWith('==') ? 2 : item.content.endsWith('=') ? 1 : 0) !== item.size)) throw new Error('草稿图片数据不完整');
  if (item.kind === 'text' && containsPastedCredential(item.content)) throw new Error('草稿附件未经安全校验，未写入历史草稿');
}

export async function stageDraftResources(owner: string, attachments: AttachmentData[], previous: DraftResource[], written: DraftResource[]) {
  validateAttachments(attachments);
  const resources: DraftResource[] = [];
  for (const item of attachments) {
    const cached = retained.get(item);
    if (cached && previous.some(entry => entry.id === cached.id && entry.hash === cached.hash && entry.chars === cached.chars)) {
      resources.push(cached);
      continue;
    }
    checkContent(item);
    const raw = JSON.stringify(item);
    if (raw.length > MAX_DRAFT_CHARS) throw new Error('草稿附件过大');
    const resource = { id: crypto.randomUUID(), chars: raw.length, hash: await hash(raw) };
    const key = prefix(owner, resource);
    resources.push(resource);
    checkResources(resources);
    for (let offset = 0; offset < raw.length; offset += CHUNK) {
      const value = JSON.stringify(raw.slice(offset, offset + CHUNK));
      const result = await compareExchangePersistentItem(key + offset / CHUNK, null, value);
      if (!result.swapped) throw new Error('附件身份冲突，未覆盖旧附件');
      if (!offset) written.push(resource);
    }
    retained.set(item, resource);
  }
  return resources;
}
export async function readDraftResources(owner: string, resources: DraftResource[]) {
  checkResources(resources);
  const attachments: AttachmentData[] = [];
  for (const resource of resources) {
    const key = prefix(owner, resource), chunks: string[] = [];
    for (let offset = 0; offset < resource.chars; offset += CHUNK) {
      const value = await readPersistentItem(key + offset / CHUNK);
      if (!value || value.length > CHUNK * 6 + 2) throw new Error('草稿附件已缺失');
      const chunk = JSON.parse(value);
      if (typeof chunk !== 'string' || chunk.length !== Math.min(CHUNK, resource.chars - offset)) throw new Error('草稿附件已损坏');
      chunks.push(chunk);
    }
    const raw = chunks.join('');
    if (await hash(raw) !== resource.hash) throw new Error('草稿附件校验失败');
    const item: AttachmentData = JSON.parse(raw);
    checkContent(item);
    attachments.push(item);
    retained.set(item, resource);
  }
  validateAttachments(attachments);
  return attachments;
}

export async function releaseDraftResources(owner: string, resources: DraftResource[]) {
  for (const resource of resources) {
    const key = prefix(owner, resource);
    for (let offset = 0; offset < resource.chars; offset += CHUNK) {
      const part = key + offset / CHUNK, value = await readPersistentItem(part);
      if (value !== null && !(await compareExchangePersistentItem(part, value, null)).swapped) throw new Error('草稿附件已变化，未删除');
    }
  }
}
