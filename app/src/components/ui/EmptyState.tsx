import { FolderGit2 } from 'lucide-react';
export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return <div className="cg-empty-state" role="status">
    <FolderGit2 size={32} strokeWidth={1.5} className="cg-empty-icon" aria-hidden="true" />
    <p>{title}</p>{detail && <small>{detail}</small>}
  </div>;
}
