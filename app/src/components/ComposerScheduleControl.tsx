import { lazy, Suspense, useState } from 'react';
import type { ScheduledTaskSeed } from './ScheduledTaskEditor';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

const Editor = lazy(() => import('./ScheduledTaskEditor').then(module => ({ default: module.ScheduledTaskEditor })));

/** 只复制草稿到预约表单；取消或保存均不清空、不发送当前消息。 */
export function ComposerScheduleControl({ prompt, workspace, providerId, model, disabled }: ScheduledTaskSeed & { disabled?: boolean }) {
  const [seed, setSeed] = useState<ScheduledTaskSeed>();
  return <>
    <Tooltip label="预约执行" placement="top">
      <button type="button" className="sel" aria-label="预约执行" disabled={disabled} aria-haspopup="dialog"
        onClick={() => setSeed({ prompt, workspace, providerId, model })}><I name="i-clock" size={15} /></button>
    </Tooltip>
    {seed && <Suspense fallback={<span role="status" className="sr-only">正在打开预约表单…</span>}>
      <Editor seed={seed} onClose={() => setSeed(undefined)} />
    </Suspense>}
  </>;
}
