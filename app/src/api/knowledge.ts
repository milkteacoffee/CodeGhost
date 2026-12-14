import { invoke } from '@tauri-apps/api/core';

export type KnowledgeCategory = 'decision' | 'pitfall' | 'concept' | 'convention';
export const KNOWLEDGE_CATEGORIES: Record<KnowledgeCategory, string> = {
  decision: '架构决策', pitfall: '踩坑经验', concept: '领域概念', convention: '项目约定',
};
export interface KnowledgeDraft { title: string; category: KnowledgeCategory; content: string }
export interface KnowledgeRevision {
  workspaceIdentity: string; directoryIdentity: string; fileIdentity: string; modifiedNs: string; sha256: string;
}
export interface KnowledgeSummary extends Omit<KnowledgeDraft, 'content'> {
  path: string; revision: KnowledgeRevision; metadataInferred: boolean;
}
export interface KnowledgeDocument extends KnowledgeSummary { content: string }
export interface KnowledgePage {
  items: KnowledgeSummary[]; total: number; returned: number; omitted: number; offset: number;
  nextOffset: number | null; skipped: Array<{ path: string; error: string }>; note: string;
}
export interface KnowledgeSearch extends Omit<KnowledgePage, 'items' | 'offset' | 'nextOffset'> {
  items: Array<KnowledgeSummary & { score: number; content: string; omittedChars: number }>;
  sourceFiles: number; ignored: number; omittedTerms: number;
}
export type KnowledgeSaveResult = { status: 'saved'; document: KnowledgeDocument }
  | { status: 'conflict'; latest: KnowledgeDocument | null; error: string };
export interface KnowledgeWritePlan { workspacePath: string; path: string; draft: KnowledgeDraft }
const prepared = new WeakSet<KnowledgeWritePlan>();
const approved = new WeakSet<KnowledgeWritePlan>();

function request<Result>(workspacePath: string, data: Record<string, unknown>): Promise<Result> {
  if (!workspacePath?.trim()) throw new Error('请先选择项目文件夹，再打开项目知识库');
  return invoke<Result>('knowledge_operation', { workspacePath, request: data });
}

export function listKnowledge(workspacePath: string, offset = 0): Promise<KnowledgePage> {
  return request(workspacePath, { operation: 'list', offset, limit: 50 });
}
export function searchKnowledge(workspacePath: string, query: string, limit = 5): Promise<KnowledgeSearch> {
  return request(workspacePath, { operation: 'search', query, limit });
}
export function readKnowledge(workspacePath: string, path: string): Promise<KnowledgeDocument> {
  return request(workspacePath, { operation: 'read', path });
}
export function saveKnowledge(workspacePath: string, draft: KnowledgeDraft, base?: KnowledgeDocument): Promise<KnowledgeSaveResult> {
  return request(workspacePath, base ? { operation: 'update', path: base.path, expected: base.revision, draft }
    : { operation: 'create', draft });
}

export function knowledgeDraft(args: Record<string, unknown>): KnowledgeDraft {
  if (Object.keys(args).some(key => !['title', 'category', 'content'].includes(key))) throw new Error('知识候选包含未支持的参数');
  if (typeof args.title !== 'string' || !args.title.trim() || args.title !== args.title.trim() || [...args.title].length > 100 || /[\r\n\x00-\x1f]/.test(args.title)) {
    throw new Error('知识标题需为1–100个字符，不能有首尾空白或控制字符');
  }
  if (typeof args.category !== 'string' || !Object.prototype.hasOwnProperty.call(KNOWLEDGE_CATEGORIES, args.category)) throw new Error('请选择知识分类');
  if (typeof args.content !== 'string' || !args.content.trim() || args.content.includes('\0')) throw new Error('知识正文不能为空或包含NUL');
  if (new TextEncoder().encode(args.title + args.content).length + 100 > 128 * 1024) throw new Error('单份知识不能超过128KiB');
  return { title: args.title, category: args.category as KnowledgeCategory, content: args.content };
}

export async function prepareKnowledgeWrite(args: Record<string, unknown>, workspacePath?: string): Promise<KnowledgeWritePlan> {
  if (!workspacePath) throw new Error('写入知识需要明确的工作区');
  const draft = knowledgeDraft(args);
  const result = await request<{ path: string }>(workspacePath, { operation: 'prepare', draft });
  if (!/^\.codeghost\/knowledge\/[^/\\]+\.md$/.test(result.path)) throw new Error('宿主返回了无效知识目标');
  const plan = Object.freeze({ workspacePath, path: result.path, draft: Object.freeze(draft) });
  prepared.add(plan);
  return plan;
}

export async function knowledgeImportPath(workspacePath: string, draft: KnowledgeDraft): Promise<string> {
  const result = await request<{ path: string }>(workspacePath, { operation: 'prepare', draft: knowledgeDraft({ ...draft }) });
  if (!/^\.codeghost\/knowledge\/[^/\\:]+\.md$/.test(result.path)) throw new Error('宿主返回了无效知识目标');
  return result.path;
}

export function approveKnowledgeWrite(plan: KnowledgeWritePlan): void {
  if (!prepared.delete(plan)) throw new Error('知识候选不是当前待确认项');
  approved.add(plan);
}

export async function executeKnowledgeWrite(args: Record<string, unknown>, workspacePath?: string, plan?: KnowledgeWritePlan): Promise<KnowledgeSaveResult> {
  if (!plan || !approved.delete(plan) || plan.workspacePath !== workspacePath || JSON.stringify(knowledgeDraft(args)) !== JSON.stringify(plan.draft)) {
    throw new Error('知识写入需要用户逐次确认；自动模式、批量批准或Hook不能替代这次确认');
  }
  return saveKnowledge(plan.workspacePath, plan.draft);
}
