import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import type { Message } from '../data/types';
import { providerGenerationTarget } from '../api/generation/connections';
import { STUDIO_KINDS, type StudioKind, type StudioLaunch } from '../api/generation/studioDefaults';
import { ErrorBoundary } from './ErrorBoundary';
import { I } from './Icons';
import './workbench-pages.css';

const GenerationStudio = lazy(() => import('./GenerationStudio').then(module => ({ default: module.GenerationStudio })));
export type WorkbenchPage = 'chat' | 'generation';

export function WorkbenchPages({ children, context, onPageChange, onComplete }: {
  children: ReactNode; context: StudioLaunch;
  onPageChange?: (page: WorkbenchPage) => void;
  onComplete?: (message: Message, origin: StudioLaunch) => void;
}) {
  const [page, setPage] = useState<WorkbenchPage>('chat');
  const [initial, setInitial] = useState<StudioLaunch>();
  const [incoming, setIncoming] = useState<{ id: string; launch: StudioLaunch }>();
  const { workspacePath, mode, sessionId } = context;
  const contextKey = `${mode}:${sessionId}`;
  const [previousContext, setPreviousContext] = useState(contextKey);
  if (previousContext !== contextKey) { setPreviousContext(contextKey); setPage('chat'); }
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<Partial<StudioLaunch> & { kind?: unknown }>).detail;
      if (detail?.sessionId !== undefined && (detail.sessionId !== sessionId || detail.mode !== mode)) { return; }
      const prompt = typeof detail?.prompt === 'string' ? detail.prompt.slice(0, 4000) : '';
      const requestedKind = detail?.initialKind || detail?.kind;
      const launch = { workspacePath, mode, sessionId, prompt,
        requestReview: detail?.requestReview === true,
        initialKind: STUDIO_KINDS.includes(requestedKind as StudioKind) ? requestedKind as StudioKind : undefined,
        initialTarget: providerGenerationTarget(detail?.initialTarget ?? detail) };
      setInitial(current => current || launch);
      setIncoming({ id: crypto.randomUUID(), launch });
      setPage('generation');
    };
    window.addEventListener('codeghost:generation-studio', open);
    return () => window.removeEventListener('codeghost:generation-studio', open);
  }, [workspacePath, sessionId, mode]);
  useEffect(() => { onPageChange?.(page); }, [onPageChange, page]);
  const show = (next: WorkbenchPage) => {
    if (next === 'generation') { setInitial(current => current || { ...context, prompt: '' }); }
    setPage(next);
  };
  return <div className="workbench-pages">
    <nav className="workbench-page-navigation" aria-label="主界面功能">
      <button type="button" aria-current={page === 'chat' ? 'page' : undefined} onClick={() => show('chat')}>
        <I name="i-terminal" size={16} />任务对话
      </button>
      <button type="button" aria-current={page === 'generation' ? 'page' : undefined} onClick={() => show('generation')}>
        <I name="i-image" size={16} />生成素材
      </button>
    </nav>
    <div className="workbench-page" hidden={page !== 'chat'}>{children}</div>
    {initial && <main className="workbench-page" aria-label="素材生成工作台" hidden={page !== 'generation'}>
      <ErrorBoundary><Suspense fallback={<p className="hint" role="status">正在打开素材生成页面…</p>}>
        <GenerationStudio {...initial} incoming={incoming} active={page === 'generation'} onClose={() => show('chat')}
          onComplete={onComplete} />
      </Suspense></ErrorBoundary>
    </main>}
  </div>;
}
