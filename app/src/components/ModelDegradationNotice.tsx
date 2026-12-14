import { TriangleAlert } from 'lucide-react';

export function ModelDegradationNotice({ running, stopping, onChoose }: {
  running: boolean; stopping: boolean; onChoose: () => void;
}) {
  return <div aria-busy={stopping}
    className="mx-1 mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
    <TriangleAlert size={14} aria-hidden="true" className="shrink-0" />
    <p role="status" className="m-0 min-w-0 flex-1 leading-relaxed">模型连续返回异常，可切换模型后继续。</p>
    <button type="button" disabled={stopping} onClick={onChoose}
      className="shrink-0 rounded-md px-2 py-1 font-medium hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/40 disabled:opacity-60">
      {stopping ? '正在停止…' : running ? '停止并换模型' : '切换模型'}
    </button>
  </div>;
}
