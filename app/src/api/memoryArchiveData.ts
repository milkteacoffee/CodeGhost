import { redactCredentialData } from './credentialRedaction';
import { knowledgeDraft, type KnowledgeDraft } from './knowledge';
import { escapeMemoryBoundaries } from './portableMemory';
import { parsePortableSession, type PortableSessionData } from './sessionPortable';
import type { ProjectMemory } from './projectMemory';
import type { UserMemory } from './userMemory';

export const MAX_MEMORY_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MAX_MEMORY_ARCHIVE_ITEMS = 2048;
export const MAX_MEMORY_ARCHIVE_SOURCES = 12;
export const MEMORY_ANCHOR_NOTE = '此归档仅迁移累积会话记忆；不含完整对话、运行状态、工具授权或本机验证。';
interface MemoryArchiveCommon {
  format: 'codeghost-memory'; exportedAt: string;
  users: UserMemory[];
  projects: Array<{ workspace: string; memories: ProjectMemory[] }>;
  sessions: string[];
}
interface LegacyMemoryArchive extends MemoryArchiveCommon {
  version: 1;
  scope: { knowledgeWorkspace: string | null; knowledge: 'current-project-only'; sessions: 'memory-anchors-only' };
  knowledge: Array<KnowledgeDraft & { metadataInferred: boolean }>;
}
interface SelectedMemoryArchive extends MemoryArchiveCommon {
  version: 2;
  scope: { knowledgeWorkspaces: string[]; knowledge: 'selected-projects-only'; sessions: 'memory-anchors-only' };
  knowledge: Array<KnowledgeDraft & { workspace: string; metadataInferred: boolean }>;
}
export type MemoryArchiveData = LegacyMemoryArchive | SelectedMemoryArchive;
export interface MemoryArchivePreview extends Omit<MemoryArchiveCommon, 'sessions'> {
  version: 1 | 2;
  scope: { knowledgeWorkspaces: string[]; knowledge: 'current-project-only' | 'selected-projects-only'; sessions: 'memory-anchors-only' };
  knowledge: SelectedMemoryArchive['knowledge'];
  sessions: PortableSessionData[];
  identity: string;
}

function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('记忆备份对象格式无效');
  if (Object.keys(value).some(key => !fields.includes(key))) throw new Error('记忆备份含未知字段；不恢复设置、权限或任意路径');
  return value as Record<string, unknown>;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > MAX_MEMORY_ARCHIVE_ITEMS) throw new Error('记忆备份列表无效或超过2048项安全上限');
  return value;
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.includes('\0') || value.length > maximum) throw new Error('记忆备份文本无效或超过单项上限；未截断');
  return value;
}
function boundaryText(value: unknown, maximum: number): string {
  return text(escapeMemoryBoundaries(text(value, maximum)), maximum);
}
function workspace(value: unknown): string {
  if (typeof value !== 'string' || !/^ws-[a-f0-9]{8}$/.test(value)) throw new Error('来源项目必须使用哈希标识，不能携带文件路径');
  return value;
}
function parseMemory(value: unknown, user: boolean): UserMemory | ProjectMemory {
  const row = object(value, ['id', 'title', 'content', 'enabled', 'pinned', 'createdAt', 'updatedAt', 'rev', ...(user ? ['kind'] : [])]);
  if (row.pinned !== undefined && typeof row.pinned !== 'boolean') { throw new Error('长期规则固定状态无效'); }
  if (typeof row.enabled !== 'boolean' || !Number.isSafeInteger(row.rev) || Number(row.rev) < 0) throw new Error('记忆启用或修订状态无效');
  const memory: ProjectMemory = {
    id: text(row.id, 120), title: boundaryText(row.title, 80), content: boundaryText(row.content, user ? 600 : 2000),
    enabled: row.enabled, createdAt: text(row.createdAt, 128), updatedAt: text(row.updatedAt, 128), rev: row.rev as number,
    ...(row.pinned !== undefined ? { pinned: row.pinned } : {}),
  };
  if (!memory.id) throw new Error('来源记忆缺少标识');
  if (!user) return memory;
  if (!['preference', 'environment', 'convention'].includes(String(row.kind))) throw new Error('个人记忆分类无效');
  return { ...memory, kind: row.kind as UserMemory['kind'] };
}

export function parseMemoryArchiveData(content: string): Omit<MemoryArchivePreview, 'identity'> {
  if (new TextEncoder().encode(content).length > MAX_MEMORY_ARCHIVE_BYTES) throw new Error('记忆备份超过32MiB，未截断');
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { throw new Error('记忆备份不是有效JSON'); }
  const root = object(redactCredentialData(parsed), ['format', 'version', 'exportedAt', 'scope', 'users', 'projects', 'sessions', 'knowledge']);
  if (root.format !== 'codeghost-memory' || (root.version !== 1 && root.version !== 2)) throw new Error('不支持的记忆备份格式或版本');
  const legacy = root.version === 1;
  const scope = object(root.scope, [legacy ? 'knowledgeWorkspace' : 'knowledgeWorkspaces', 'knowledge', 'sessions']);
  const knowledgeScope = legacy ? 'current-project-only' : 'selected-projects-only';
  if (scope.knowledge !== knowledgeScope || scope.sessions !== 'memory-anchors-only') throw new Error('记忆备份范围不受支持');
  const knowledgeWorkspaces = legacy
    ? scope.knowledgeWorkspace === null ? [] : [workspace(scope.knowledgeWorkspace)]
    : array(scope.knowledgeWorkspaces).map(workspace);
  if (knowledgeWorkspaces.length > MAX_MEMORY_ARCHIVE_SOURCES || new Set(knowledgeWorkspaces).size !== knowledgeWorkspaces.length) {
    throw new Error('知识来源项目重复或超过12个，未合并或截断');
  }
  const projects = array(root.projects).map(value => {
    const group = object(value, ['workspace', 'memories']);
    return { workspace: workspace(group.workspace), memories: array(group.memories).map(item => parseMemory(item, false) as ProjectMemory) };
  });
  if (new Set(projects.map(group => group.workspace)).size !== projects.length) throw new Error('记忆备份含重复来源项目');
  const users = array(root.users).map(item => parseMemory(item, true) as UserMemory);
  const sessions = array(root.sessions).map(item => {
    const session = parsePortableSession(text(item, 4 * 1024 * 1024));
    if (!session.memory || session.sourceWorkspace || session.messages.length !== 1 || session.messages[0].t !== 'text' || session.messages[0].text !== MEMORY_ANCHOR_NOTE) {
      throw new Error('记忆ZIP只能包含无工作区授权的会话记忆锚点，不接受执行历史');
    }
    return session;
  });
  const knowledge = array(root.knowledge).map(value => {
    const row = object(value, ['title', 'category', 'content', 'metadataInferred', ...(legacy ? [] : ['workspace'])]);
    if (typeof row.metadataInferred !== 'boolean') throw new Error('知识元数据来源无效');
    const source = legacy ? knowledgeWorkspaces[0] : workspace(row.workspace);
    if (!source || !knowledgeWorkspaces.includes(source)) throw new Error('知识层缺少已声明的来源项目哈希');
    return { ...knowledgeDraft({ title: boundaryText(row.title, 400), category: row.category, content: boundaryText(row.content, 128 * 1024) }), workspace: source, metadataInferred: row.metadataInferred };
  });
  const total = users.length + sessions.length + knowledge.length + projects.reduce((sum, group) => sum + group.memories.length, 0);
  if (total > MAX_MEMORY_ARCHIVE_ITEMS) throw new Error('记忆备份总条目超过2048项安全上限，未截断');
  for (const entries of [users, ...projects.map(group => group.memories)]) {
    if (new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('来源记忆存在重复标识');
  }
  return { format: 'codeghost-memory', version: root.version, exportedAt: text(root.exportedAt, 128),
    scope: { knowledgeWorkspaces, knowledge: knowledgeScope, sessions: 'memory-anchors-only' }, users, projects, sessions, knowledge };
}

export async function memoryArchivePreview(content: string): Promise<MemoryArchivePreview> {
  const parsed = parseMemoryArchiveData(content);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  const identity = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  return { ...parsed, identity };
}
