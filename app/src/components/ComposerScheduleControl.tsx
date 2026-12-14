import { lazy, Suspense, useState } from 'react';
import type { ScheduledTaskSeed } from './ScheduledTaskEditor';
import { Clock3 } from 'lucide-react';

const Editor = lazy(() => import('./ScheduledTaskEditor').then(module => ({ default: module.ScheduledTaskEditor })));

/** 只复制草稿到预约表单；取消或保存均不清空、不发送当前消息。 */
export function ComposerScheduleControl({ prompt, workspace, providerId, model, disabled }: ScheduledTaskSeed & { disabled?: boolean }) {
  const [seed, setSeed] = useState<ScheduledTaskSeed>();
  return <>
    <button type="button" className="composer-add-action" aria-label="预约执行" disabled={disabled} aria-haspopup="dialog"
      onClick={() => setSeed({ prompt, workspace, providerId, model })}><Clock3 size={16} /><span>预约执行</span></button>
    {seed && <Suspense fallback={<span role="status" className="sr-only">正在打开预约表单…</span>}>
      <Editor seed={seed} onClose={() => setSeed(undefined)} />
    </Suspense>}
  </>;
}
