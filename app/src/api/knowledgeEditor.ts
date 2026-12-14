import type { KnowledgeDocument, KnowledgeDraft, KnowledgeSaveResult } from './knowledge';

export interface KnowledgeEditorState {
  base?: KnowledgeDocument;
  draft: KnowledgeDraft;
  dirty: boolean;
  conflict?: { latest: KnowledgeDocument | null; error: string };
  error?: string;
}
const drafts = new Map<string, KnowledgeEditorState>();

export function emptyKnowledgeEditor(draft: KnowledgeDraft = { title: '', category: 'decision', content: '' }): KnowledgeEditorState {
  return { draft, dirty: Boolean(draft.title || draft.content) };
}
export function openKnowledgeEditor(base: KnowledgeDocument): KnowledgeEditorState {
  return { base, draft: { title: base.title, category: base.category, content: base.content }, dirty: false };
}
export function editKnowledgeDraft(state: KnowledgeEditorState, patch: Partial<KnowledgeDraft>): KnowledgeEditorState {
  return { ...state, draft: { ...state.draft, ...patch }, dirty: true, error: undefined };
}
export function knowledgeSaveCompleted(state: KnowledgeEditorState, result: KnowledgeSaveResult): KnowledgeEditorState {
  return result.status === 'saved' ? openKnowledgeEditor(result.document)
    : { ...state, dirty: true, conflict: { latest: result.latest, error: result.error }, error: undefined };
}
export function rebaseKnowledgeDraft(state: KnowledgeEditorState): KnowledgeEditorState {
  if (!state.conflict?.latest) throw new Error('最新文档已删除，请另存为新知识，不会自动重建或覆盖');
  const latest = state.conflict.latest;
  const draft: KnowledgeDraft = {
    title: state.draft.title === state.base?.title ? latest.title : state.draft.title,
    category: state.draft.category === state.base?.category ? latest.category : state.draft.category,
    content: state.draft.content === state.base?.content ? latest.content : state.draft.content,
  };
  return { ...state, base: latest, draft, conflict: undefined, error: undefined, dirty: true };
}
export function rememberKnowledgeDraft(workspacePath: string, state: KnowledgeEditorState): void {
  if (state.dirty) drafts.set(workspacePath, state); else drafts.delete(workspacePath);
}
export function restoreKnowledgeDraft(workspacePath: string): KnowledgeEditorState {
  return drafts.get(workspacePath) ?? emptyKnowledgeEditor();
}
