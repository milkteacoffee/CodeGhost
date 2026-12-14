import { ArrowRight, ChevronRight, CircleAlert, CirclePause, RotateCcw } from 'lucide-react';
import type { DesktopStopRecord } from '../api/desktopFailure';
import { presentFailure, type FailureAction } from '../api/failurePresentation';
import type { RequestCosts } from '../api/requestCosts';
import { CollapsibleDetails } from './CollapsibleDetails';
import { RequestCostLine } from './RequestCostLine';
import { StopFailureEvidence } from './StopFailureEvidence';
import { Tooltip } from './Tooltip';
import './failure-notice.css';

export function FailureNotice({ text, requestCosts, stopRecord, disabled, reviewDisabled, onAction }: {
  text: string; requestCosts?: RequestCosts; stopRecord?: DesktopStopRecord;
  disabled: boolean; reviewDisabled: boolean; onAction: (action: FailureAction) => void;
}) {
  const failure = stopRecord ? undefined : presentFailure(text);
  const blocked = disabled || (failure?.action === 'review' && reviewDisabled);
  const ActionIcon = failure?.action === 'review' ? RotateCcw : ArrowRight;
  const costs = requestCosts && <RequestCostLine value={requestCosts} inline />;

  return <div className="failure-notice grid min-w-0 gap-0.5 rounded-(--r-md) border border-solid border-red-500/20 bg-red-500/10 text-red-800 dark:text-red-200">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="failure-summary flex min-w-0 flex-[1_1_15rem] items-start gap-2 text-xs font-medium leading-relaxed" role="status">
        <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
        <span>{failure?.summary ?? '停止未确认，请检查执行记录'}</span>
      </p>
      {failure && <Tooltip label={failure.label} description={blocked
        ? '请先处理运行中的任务；旧错误与归档会话只供查看。'
        : failure.action === 'review' ? '重新发送本轮文字会产生新的模型请求，请先核对已有改动。' : undefined}>
        <button type="button" className="failure-action" disabled={blocked} onClick={() => onAction(failure.action)}>
          <ActionIcon size={13} className="shrink-0" aria-hidden="true" />
          {failure.label}
        </button>
      </Tooltip>}
    </div>
    {stopRecord ? <StopFailureEvidence record={stopRecord} primaryError={text}>{costs}</StopFailureEvidence>
      : failure && <CollapsibleDetails className="failure-notice-details" bodyClassName="failure-detail-body"
        summary={<><ChevronRight size={13} aria-hidden="true" />查看详情</>}>
        <pre>{failure.detail}</pre>
        {costs}
      </CollapsibleDetails>}
  </div>;
}

export function InterruptedReplyLabel() {
  return <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
    <CirclePause size={14} aria-hidden="true" />
    <span>中断回复</span>
  </div>;
}
