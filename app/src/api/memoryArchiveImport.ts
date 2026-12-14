import type { Session } from '../data/types';
import { collectKnowledgeBackup } from './memoryArchive';
import { knowledgeImportPath, readKnowledge, saveKnowledge } from './knowledge';
import { importMemoryAnchor } from './memoryAnchorImport';
import type { MemoryArchivePreview } from './memoryArchiveData';
import { MAX_PROJECT_MEMORIES, MAX_WORKSPACES, projectMemoryWorkspaceKey, readAllProjectMemoryGroups, readProjectMemories, saveProjectMemory } from './projectMemory';
import { MAX_USER_MEMORIES, readUserMemories, saveUserMemory } from './userMemory';

export interface MemoryArchiveRow { key: string; label: string; content: string; kind: 'user' | 'project' | 'session' | 'knowledge'; workspace?: string }
export interface MemoryImportProgress { key: string; status: 'imported' | 'already-present' | 'failed'; message: string }

export function memoryArchiveRows(preview: MemoryArchivePreview): MemoryArchiveRow[] {
  return [
    ...preview.users.map((item, index) => ({ key: 'user:' + index, label: item.title || '未命名个人记忆', content: item.content, kind: 'user' as const })),
    ...preview.projects.flatMap(group => group.memories.map((item, index) => ({ key: 'project:' + group.workspace + ':' + index, label: item.title || '未命名项目记忆', content: item.content, kind: 'project' as const, workspace: group.workspace }))),
    ...preview.sessions.map((item, index) => ({ key: 'session:' + index, label: item.title, content: item.memory!.text, kind: 'session' as const })),
    ...preview.knowledge.map((item, index) => ({ key: 'knowledge:' + index, label: item.title, content: item.content, kind: 'knowledge' as const, workspace: item.workspace })),
  ];
}

export async function importMemoryArchiveSelection(
  preview: MemoryArchivePreview, keys: string[], targetWorkspace: string,
  options: { signal?: AbortSignal; progress?: (item: MemoryImportProgress) => void; sessionsCommitted?: (sessions: Session[]) => void } = {},
): Promise<MemoryImportProgress[]> {
  const all = memoryArchiveRows(preview);
  const selected = new Set(keys);
  if (!selected.size || selected.size !== keys.length || keys.some(key => !all.some(row => row.key === key))) throw new Error('请选择有效且不重复的记忆条目');
  const rows = all.filter(row => selected.has(row.key));
  const sources = new Set(rows.filter(row => row.workspace).map(row => row.workspace));
  if (sources.size > 1) throw new Error('每次只迁移一个来源项目；请分别指定各项目的本机目标文件夹');
  if (sources.size && !targetWorkspace.trim()) throw new Error('导入项目记忆或知识前，请明确选择本机目标项目文件夹');
  options.signal?.throwIfAborted();
  const prefix = 'import-' + preview.identity + '-';
  const [users, projects, knowledge] = await Promise.all([
    readUserMemories(), sources.size ? readProjectMemories(targetWorkspace) : Promise.resolve([]),
    rows.some(row => row.kind === 'knowledge') ? collectKnowledgeBackup(targetWorkspace, options.signal) : Promise.resolve([]),
  ]);
  const userCount = rows.filter(row => row.kind === 'user' && !users.some(item => item.id === prefix + row.key)).length;
  const projectCount = rows.filter(row => row.kind === 'project' && !projects.some(item => item.id === prefix + row.key.replaceAll(':', '-'))).length;
  if (users.length + userCount > MAX_USER_MEMORIES) throw new Error('个人记忆剩余' + (MAX_USER_MEMORIES - users.length) + '条容量，请手动选择保留项；没有导入或淘汰任何条目');
  if (projects.length + projectCount > MAX_PROJECT_MEMORIES) throw new Error('目标项目记忆剩余' + (MAX_PROJECT_MEMORIES - projects.length) + '条容量，请手动选择保留项；没有导入或淘汰任何条目');
  if (projectCount) {
    const groups = await readAllProjectMemoryGroups();
    if (!groups.some(group => group.workspace === projectMemoryWorkspaceKey(targetWorkspace)) && groups.length >= MAX_WORKSPACES) {
      throw new Error('已达到12个项目记忆工作区上限，请先手动整理；没有导入或淘汰任何条目');
    }
  }
  const knowledgePaths = new Map<string, string>();
  const planned = new Map(knowledge.map(item => [item.path, item]));
  for (const row of rows.filter(row => row.kind === 'knowledge')) {
    options.signal?.throwIfAborted();
    const { metadataInferred: _inferred, workspace: _workspace, ...draft } = preview.knowledge[Number(row.key.split(':').at(-1))];
    const path = await knowledgeImportPath(targetWorkspace, draft);
    knowledgePaths.set(row.key, path);
    const existing = planned.get(path);
    if (existing && JSON.stringify([existing.title, existing.category, existing.content]) !== JSON.stringify([draft.title, draft.category, draft.content])) {
      throw new Error('选中知识与目标文件或另一候选同名且内容不同，请取消该项并手工合并；没有开始导入');
    }
    if (!existing) planned.set(path, { ...draft, path, metadataInferred: false, revision: { workspaceIdentity: '', directoryIdentity: '', fileIdentity: '', modifiedNs: '', sha256: '' } });
  }
  const plannedBytes = [...planned.values()].reduce((sum, item) => sum + new TextEncoder().encode(item.title + item.content).length + 100, 0);
  if (planned.size > 512 || plannedBytes > 8 * 1024 * 1024) throw new Error('目标知识库将超过512份或8MiB，请手动选择保留项；没有开始导入');
  const progress: MemoryImportProgress[] = [];
  for (const row of rows) {
    try {
      options.signal?.throwIfAborted();
      const index = Number(row.key.split(':').at(-1));
      let status: MemoryImportProgress['status'] = 'imported';
      if (row.kind === 'user') {
        users.splice(0, users.length, ...await readUserMemories());
        const source = preview.users[index];
        const memory = { ...source, id: prefix + row.key, enabled: false, rev: 0 };
        const existing = users.find(item => item.id === memory.id);
        if (existing) {
          if (JSON.stringify([existing.title, existing.content, existing.kind, existing.enabled]) !== JSON.stringify([memory.title, memory.content, memory.kind, false])) throw new Error('同一归档的个人记忆已被修改，未覆盖');
          status = 'already-present';
        } else {
          const result = await saveUserMemory(memory, null);
          if (!result.ok) throw new Error(result.message);
          users.splice(0, users.length, ...result.memories);
        }
      } else if (row.kind === 'project') {
        projects.splice(0, projects.length, ...await readProjectMemories(targetWorkspace));
        const source = preview.projects.find(group => group.workspace === row.workspace)!.memories[index];
        const memory = { ...source, id: prefix + row.key.replaceAll(':', '-'), enabled: false, rev: 0 };
        const existing = projects.find(item => item.id === memory.id);
        if (existing) {
          if (JSON.stringify([existing.title, existing.content, existing.enabled]) !== JSON.stringify([memory.title, memory.content, false])) throw new Error('同一归档的项目记忆已被修改，未覆盖');
          status = 'already-present';
        } else {
          const result = await saveProjectMemory(targetWorkspace, memory, null);
          if (!result.ok) throw new Error(result.message);
          projects.splice(0, projects.length, ...result.memories);
        }
      } else if (row.kind === 'knowledge') {
        const { metadataInferred: _inferred, workspace: _workspace, ...draft } = preview.knowledge[index];
        const path = knowledgePaths.get(row.key)!;
        const existing = knowledge.some(item => item.path === path) ? await readKnowledge(targetWorkspace, path) : undefined;
        if (existing) {
          if (JSON.stringify([existing.title, existing.category, existing.content]) !== JSON.stringify([draft.title, draft.category, draft.content])) throw new Error('目标项目存在同名知识且内容不同；没有覆盖，请先手工合并');
          status = 'already-present';
        } else {
          const result = await saveKnowledge(targetWorkspace, draft);
          if (result.status !== 'saved') throw new Error(result.error);
          knowledge.push(result.document);
        }
      } else {
        const result = await importMemoryAnchor(preview.sessions[index], 'work-memory-' + preview.identity + '-' + index);
        options.sessionsCommitted?.(result.sessions);
        status = result.status;
      }
      const item = { key: row.key, status, message: status === 'already-present' ? '已存在相同内容，未重复写入' : '已保存；短记忆默认暂停注入，会话记忆进入未绑定的历史' };
      progress.push(item); options.progress?.(item);
    } catch (error) {
      const item: MemoryImportProgress = { key: row.key, status: 'failed', message: String(error) };
      progress.push(item); options.progress?.(item);
      break;
    }
  }
  return progress;
}

export function memoryTargetKey(workspacePath: string): string {
  return workspacePath ? projectMemoryWorkspaceKey(workspacePath) : '';
}
