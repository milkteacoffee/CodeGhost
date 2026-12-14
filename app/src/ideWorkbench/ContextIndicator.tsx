import * as Popover from '@radix-ui/react-popover';
import { AtSign, X } from 'lucide-react';
import { ActionButton, ActionTooltip } from '../components/ActionTooltip';
import { ComposerContextGauge } from '../components/ComposerContextGauge';
import { ContextPopover } from '../components/ContextPopover';
import { FileIcon } from '../components/FileIcon';
import { composerContextView } from '../lib/composerContext';
import { projectContextCacheUsage } from '../api/ideContextUsage';
import { ideContextView, type ContextRuntime } from './contextPresentation';
import type { ExecutionEvent } from './protocol';
import '../components/context-meter.css';

/** 发送旁的共享圆环按需展示真实计量和引用，打开面板不会额外读取磁盘。 */
export function ContextIndicator({ context, usage, runtime, english, limitTokens, references = [], onRemoveReference, onReference }: {
  context?: ExecutionEvent['context']; usage?: ExecutionEvent['usage']; english: boolean; limitTokens?: number;
  runtime?: ContextRuntime;
  references?: string[]; onRemoveReference?: (index: number) => void; onReference?: () => void;
}) {
  const limit = context?.limitTokens ?? limitTokens;
  const { snapshot, total } = ideContextView(context, runtime);
  const view = composerContextView(total, limit);
  const format = (value: number | undefined) => value === undefined ? '—' : value.toLocaleString();
  const label = [total !== undefined && `${english ? 'Context' : '上下文'} ${snapshot?.reportedTotal === undefined ? '≈' : ''}${format(total)}${limit ? ' / ' + format(limit) : ''}`,
    usage && `${english ? 'Usage' : '用量'} ${usage.estimated ? '≈' : ''}${usage.inputTokens === undefined && usage.outputTokens === undefined
      ? '—' : format((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0))} Tokens`].filter(Boolean).join(' · ');
  const description = label || (english ? 'Context has not been measured yet' : '上下文尚未测量');
  return <Popover.Root><ActionTooltip label={description}><Popover.Trigger asChild>
    <button type="button" className="context-meter ide-context-indicator" data-level={view.level}
      aria-label="上下文用量" aria-description={description}>
      <ComposerContextGauge percent={view.percent} label={description + (view.percent === undefined ? '' : ` · ${view.percent}%`)} />
      {!!references.length && <i className="cg-context-reference-dot" />}
    </button>
  </Popover.Trigger></ActionTooltip><Popover.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
    <Popover.Content className="context-popover ide-context-popover" data-level={view.level} aria-labelledby="context-popover-title"
      side="top" align="end" sideOffset={8} collisionPadding={10}>
      <ContextPopover snapshot={snapshot} total={total} limit={limit ?? 0}
        cacheUsage={projectContextCacheUsage(usage) ?? context?.cacheUsage} showCompact={false} />
      <section className="ide-context-references" aria-label={english ? 'Referenced context' : '当前引用'}>
      <h4>{english ? 'Referenced context' : '当前引用'}<span>{references.length}</span></h4>
      {references.map((reference, index) => <div className="ide-context-item" key={index}>
        <FileIcon filename={reference} size={14} /><span>{reference}</span>
        {onRemoveReference && <ActionButton aria-label={`移除引用 ${reference}`} onClick={() => onRemoveReference(index)}><X size={13} /></ActionButton>}
      </div>)}
      {!references.length && <p className="context-popover-note">{english ? 'No files referenced yet' : '尚未引用文件，可用 @ 添加'}</p>}
      {onReference && <button type="button" className="ide-context-add" onClick={onReference}><AtSign size={13} />{english ? 'Add reference' : '添加文件或目录'}</button>}
      </section>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
