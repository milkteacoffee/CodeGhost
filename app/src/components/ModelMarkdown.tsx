import { memo, useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { splitModelToolContent, type ToolTextBlock } from '../lib/modelToolContent';
import { formatReasoningMarkdown } from '../lib/reasoningMarkdown';
import { ResponseMarkdown } from './ResponseMarkdown';
import './model-tool-content.css';

function UnsupportedToolBlock({ block, live }: { block: ToolTextBlock; live: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="model-tool-block" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><AlertTriangle size={13} aria-hidden="true" /><span>模型工具格式异常</span><span className="model-tool-state">未执行</span>
      {live && block.pending && <span className="model-tool-live">接收中…</span>}
    </summary>
    {open && <div className="model-tool-body">
      <p>这段内容未作为工具调用执行，请以执行记录为准。可在模型设置中检测工具调用能力。</p>
      {block.name && <code className="model-tool-name">{block.name}</code>}
      {block.fields.map((field, index) => <div className="model-tool-field" key={index}>
        {field.name && <span>{field.name}</span>}
        <pre><code>{field.value || '（空值）'}</code></pre>
      </div>)}
      {!block.fields.length && <p>未收到完整参数。</p>}
    </div>}
  </details>;
}

/** 正文和思考共用展示兜底；参数值用纯代码显示，不执行HTML、不自动加载外部内容。 */
export const ModelMarkdown = memo(function ModelMarkdown({ text, live = false, reasoning = false }: {
  text: string; live?: boolean; reasoning?: boolean;
}) {
  const content = useMemo(() => splitModelToolContent(text, live), [text, live]);
  return <>{content.segments.map((segment, index) => segment.kind === 'tool'
    ? <UnsupportedToolBlock key={index} block={segment} live={live} />
    : <ResponseMarkdown key={index} text={reasoning ? formatReasoningMarkdown(segment.text) : segment.text} live={live} />)}</>;
});
