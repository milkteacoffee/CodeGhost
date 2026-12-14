import { invoke } from '@tauri-apps/api/core';
import type { Session } from '../data/types';
import { redactCredentialData } from './credentialRedaction';
import { listKnowledge, readKnowledge, type KnowledgeDocument } from './knowledge';
import { readAllProjectMemoryGroups } from './projectMemory';
import { readUserMemories } from './userMemory';
import { sessionToPortableJson } from './sessionPortable';
import { MEMORY_ANCHOR_NOTE, memoryArchivePreview, parseMemoryArchiveData, type MemoryArchiveData, type MemoryArchivePreview } from './memoryArchiveData';
import { memoryArchiveSources } from './memoryArchiveSources';

export async function collectKnowledgeBackup(workspacePath: string, signal?: AbortSignal): Promise<KnowledgeDocument[]> {
  if (!workspacePath) return [];
  const documents: KnowledgeDocument[] = [];
  let offset = 0;
  let expectedTotal: number | undefined;
  do {
    signal?.throwIfAborted();
    const page = await listKnowledge(workspacePath, offset);
    signal?.throwIfAborted();
    if (page.skipped.length) throw new Error(page.skipped.length + '份知识无法读取，备份已停止；没有导出缺项归档');
    expectedTotal ??= page.total;
    if (page.total !== expectedTotal || page.offset !== offset || page.returned !== page.items.length) throw new Error('知识列表在备份期间变化，请重试');
    for (const item of page.items) {
      signal?.throwIfAborted();
      const document = await readKnowledge(workspacePath, item.path);
      signal?.throwIfAborted();
      if (JSON.stringify(document.revision) !== JSON.stringify(item.revision)) throw new Error('知识文件在备份期间变化，请重试');
      documents.push(document);
    }
    if (page.nextOffset === null) break;
    if (page.nextOffset <= offset || page.nextOffset > 512) throw new Error('知识分页无效，未继续备份');
    offset = page.nextOffset;
  } while (true);
  if (documents.length !== expectedTotal || new Set(documents.map(item => item.path)).size !== documents.length) throw new Error('知识备份条目不完整，请重试');
  return documents;
}

export async function prepareMemoryArchive(sessions: Session[], workspacePaths: string | string[], signal?: AbortSignal): Promise<{ content: string; preview: MemoryArchivePreview }> {
  signal?.throwIfAborted();
  const legacy = typeof workspacePaths === 'string';
  const sources = memoryArchiveSources(legacy ? workspacePaths ? [workspacePaths] : [] : workspacePaths);
  const [users, projects] = await Promise.all([readUserMemories(), readAllProjectMemoryGroups()]);
  const knowledge: MemoryArchivePreview['knowledge'] = [];
  for (const source of sources) {
    signal?.throwIfAborted();
    const documents = await collectKnowledgeBackup(source.path, signal);
    knowledge.push(...documents.map(({ title, category, content, metadataInferred }) => ({ title, category, content, metadataInferred, workspace: source.workspace })));
  }
  signal?.throwIfAborted();
  const anchors = sessions.filter(session => session.memory).map(session => sessionToPortableJson({
    ...session, workspacePath: undefined, lastVerification: undefined,
    messages: [{ t: 'text', text: MEMORY_ANCHOR_NOTE }],
  }));
  const common = { format: 'codeghost-memory' as const, exportedAt: new Date().toISOString(), users, projects, sessions: anchors };
  const data: MemoryArchiveData = legacy ? {
    ...common, version: 1,
    scope: { knowledgeWorkspace: sources[0]?.workspace ?? null, knowledge: 'current-project-only', sessions: 'memory-anchors-only' },
    knowledge: knowledge.map(({ workspace: _workspace, ...draft }) => draft),
  } : {
    ...common, version: 2,
    scope: { knowledgeWorkspaces: sources.map(source => source.workspace), knowledge: 'selected-projects-only', sessions: 'memory-anchors-only' },
    knowledge,
  };
  const content = JSON.stringify(redactCredentialData(data));
  parseMemoryArchiveData(content);
  return { content, preview: await memoryArchivePreview(content) };
}

export async function exportMemoryArchive(path: string, content: string): Promise<void> {
  parseMemoryArchiveData(content);
  await invoke('export_memory_archive', { path, content });
}

export async function readMemoryArchive(path: string): Promise<MemoryArchivePreview> {
  return memoryArchivePreview(await invoke<string>('read_memory_archive', { path }));
}
