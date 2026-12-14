import { useState, type ReactNode } from 'react';
import { ChevronRight, ClipboardList } from 'lucide-react';
import { CollapsibleDetails } from './CollapsibleDetails';
import { Tooltip } from './Tooltip';
import './task-result-details.css';

/** 单个结果卡承载结论、续做入口及默认折叠的证据，不触发自动重试。 */
export function VerificationSummary({ conclusion, detailLabel = '执行详情', summary, severity = 'neutral',
  onPrepare, prepareLabel = '准备继续处理', reason, children }: {
  conclusion?: ReactNode; detailLabel?: string; summary?: ReactNode; severity?: string;
  onPrepare?: () => void; prepareLabel?: string; reason?: string; children: ReactNode | (() => ReactNode);
}) {
  const [expanded, setExpanded] = useState(false);
  return <section className="verification-summary" aria-label="结果摘要" data-severity={severity}>
    {conclusion && <div className="verification-summary-heading">
      <span role="status">{conclusion}</span>
      {onPrepare && <Tooltip label={prepareLabel} description={reason || '仅填入草稿，发送后才会执行。'}>
        <button className="btn ghost" type="button" disabled={Boolean(reason)} onClick={onPrepare}>{prepareLabel}</button>
      </Tooltip>}
    </div>}
    <CollapsibleDetails className="task-result-details" bodyClassName="task-result-detail-body" open={expanded}
      onOpenChange={setExpanded} collapseLabel="收起执行详情" summary={<><ClipboardList size={13} aria-hidden="true" />
        {detailLabel}{summary && <span>{summary}</span>}<ChevronRight className="task-result-chevron" size={13} aria-hidden="true" /></>}>
      {children}
    </CollapsibleDetails>
  </section>;
}
