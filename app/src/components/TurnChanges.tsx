import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as HoverCard from '@radix-ui/react-hover-card';
import { ChevronRight } from 'lucide-react';
import type { ConversationBlock } from '../lib/conversationBlocks';
import type { Message } from '../data/types';
import { readTextFilePage } from '../api/textFilePage';
import { normalizeWorkspacePath } from '../api/runScheduler';
import { TaskChanges } from './TaskChanges';
import { ChatFileDialog } from './ChatFileDialog';
import { ResourceFilePreview } from './ResourceFilePreview';
import { ReviewFileIcon } from './ReviewFileIcon';
import { PreviewExcerpt } from './PreviewExcerpt';

function turnReviewSource(block: ConversationBlock, result: Message | undefined, workspace?: string) {
  if (block.kind !== 'assistant') return;
  const activity = block.items.findLast(({ message }) => message.t === 'activity' && !message.historyRef)?.message;
  const sameRun = !result?.runId || !activity?.runId || result.runId === activity.runId;
  const sameRoot = !result?.taskWorkspacePath || !activity?.taskWorkspacePath
    || normalizeWorkspacePath(result.taskWorkspacePath) === normalizeWorkspacePath(activity.taskWorkspacePath);
  const checkpoint = result?.checkpointRunId ? result : sameRun && sameRoot ? activity : undefined;
  const path = checkpoint?.checkpointWorkspacePath || checkpoint?.taskWorkspacePath || result?.taskWorkspacePath || workspace;
  if (!path) return;
  if (checkpoint?.checkpointRunId) return { path, runId: checkpoint.checkpointRunId };
  const files = new Map<string, boolean>();
  for (const item of result?.artifacts ?? []) {
    if (item.status === 'ok' && item.path && !item.generated && (item.kind === 'change' || item.kind === 'deletion')) {
      files.set(item.path, item.kind === 'deletion');
    }
  }
  if (files.size) return { path: result?.taskWorkspacePath || workspace || path, files };
}

function RecordedFiles({ root, files }: { root: string; files: Map<string, boolean> }) {
  const [selected, setSelected] = useState('');
  return <section className="turn-changes" aria-label="本轮变更与审查">
    <div className="turn-changes-head"><strong>变更与审查</strong><span>{files.size} 个文件 · 无修改前快照，无法比较前后{[...files.values()].includes(false) && '，可查看当前文件'}</span></div>
    <div className="task-change-files">
      {[...files].map(([path, deleted]) => <HoverCard.Root key={path} openDelay={180} closeDelay={100}>
        <HoverCard.Trigger asChild><button className="task-change-open" type="button" aria-label={path}
          disabled={deleted} onClick={() => setSelected(path)}>
          <ReviewFileIcon path={path} /><span className="cg-result-file-path">{path}</span>
          {deleted ? '已删除' : <ChevronRight size={13} />}
        </button></HoverCard.Trigger>
        {!deleted && !selected && <HoverCard.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
          <HoverCard.Content side="top" collisionPadding={12} className="cg-change-hover">
            <strong>{path} · 当前文件</strong>
            <PreviewExcerpt load={request => readTextFilePage(root, path, request)} />
          </HoverCard.Content>
        </HoverCard.Portal>}
      </HoverCard.Root>)}
    </div>
    {selected && files.get(selected) === false && <ChatFileDialog path={selected} sourceRoot={root} onClose={() => setSelected('')}>
      <ResourceFilePreview key={selected} path={selected} loadPage={request => readTextFilePage(root, selected, request)} />
    </ChatFileDialog>}
  </section>;
}

// 旧会话只在接近可视区域时比较文件，不在打开对话时读取所有历史快照。
function VisibleReview({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') { setReady(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setReady(true); observer.disconnect(); }
    }, { rootMargin: '120px' });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={host} className="turn-changes" aria-label="本轮变更与审查">
    {ready ? children : <div className="turn-changes-head">变更与审查</div>}
  </div>;
}

export function TurnChanges({ block, result, workspace, revision, running, readOnly, onReviewed }: {
  block: ConversationBlock; result?: Message; workspace?: string; revision: number;
  running: boolean; readOnly: boolean; onReviewed: () => void;
}) {
  const source = turnReviewSource(block, result, workspace);
  if (!source) return null;
  if (source.files) return <RecordedFiles key={source.path + ':' + result?.id} root={source.path} files={source.files} />;
  return <VisibleReview key={source.path + ':' + source.runId}>
    <TaskChanges inline docked compact workspacePath={source.path} checkpointRunId={source.runId}
      revision={revision} running={running} readOnly={readOnly} verification={result?.verification} onReviewed={onReviewed} />
  </VisibleReview>;
}
