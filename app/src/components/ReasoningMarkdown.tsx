import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { thinkingDisplayText } from '../lib/thinkingContent';
import { ModelMarkdown } from './ModelMarkdown';
import { I } from './Icons';
import './reasoning-markdown.css';
import { CollapsibleDetails } from './CollapsibleDetails';
import { useReasoningLanguage } from './ReasoningLanguageSettings';
import { translateReasoningLocally } from '../api/localReasoningTranslation';
import { useExecutionDisclosure } from './useExecutionDisclosure';
import { copyText } from '../api/copyText';

/** 共用正文的安全 Markdown 渲染器；此组件仅在用户展开摘要时挂载。 */
export const ReasoningMarkdown = memo(function ReasoningMarkdown({ text, live = false }: { text: string; live?: boolean }) {
  const language = useReasoningLanguage();
  const original = thinkingDisplayText(text, live);
  const [translation, setTranslation] = useState<{ original: string; language: string; text: string }>();
  const [showOriginal, setShowOriginal] = useState(false);
  useEffect(() => {
    if (live) return;
    const controller = new AbortController();
    void translateReasoningLocally(original, language, controller.signal).then(translated => {
      if (translated && !controller.signal.aborted) setTranslation({ original, language, text: translated });
    }).catch(() => { /* The provider text is the fallback. */ });
    return () => controller.abort();
  }, [original, language, live]);
  const localized = !live && translation?.original === original && translation.language === language ? translation.text : undefined;
  return <div className="reasoning-markdown text-sm leading-relaxed">
    {localized && <button type="button" className="mb-2 rounded px-1.5 py-1 text-xs text-muted hover:bg-foreground/5"
      aria-pressed={showOriginal} onClick={() => setShowOriginal(value => !value)}>{showOriginal ? '查看本机译文' : '查看原文'}</button>}
    <ModelMarkdown text={showOriginal ? original : localized ?? original} live={live} reasoning />
  </div>;
});

/** 没有执行轨迹的历史/流式回复同样按需展示摘要，不自动加载外部内容。 */
export function ReasoningDetails({ text, live = false, updating = live, disclosureKey, lifecycle }: {
  text: string; live?: boolean; updating?: boolean; disclosureKey?: string; lifecycle?: string;
}) {
  const [open, setOpen] = useExecutionDisclosure(false, (live ? 'live' : 'ended') + (lifecycle ? ':' + lifecycle : ''), disclosureKey);
  const [copyStatus, setCopyStatus] = useState('');
  const body = useRef<HTMLDivElement>(null), following = useRef(true);
  const preview = useRef<HTMLDivElement>(null);
  const display = thinkingDisplayText(text, live);
  useLayoutEffect(() => {
    if (preview.current) preview.current.scrollTop = preview.current.scrollHeight;
    if (live && open && following.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [display, live, open, updating]);
  if (!display) return null;
  return <div className={live ? 'reasoning-latest' : undefined}><CollapsibleDetails className={`reasoning-panel ${live ? 'live' : ''}`} open={open}
    onOpenChange={next => { following.current = true; setOpen(next); }} collapseLabel="收起思考摘要" summary={<><I name="i-bulb" size={12} /><span>{open ? '收起思考摘要' : '展开思考摘要'}</span>
      {live && <span className="reasoning-live">{updating ? '生成中…' : '已更新'}</span>}
    </>}>
    {open && <div ref={body} className="reasoning-content" onScroll={event => {
      const element = event.currentTarget; following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
    }}><button type="button" className="reasoning-copy" onClick={() => {
      void copyText(text).then(() => setCopyStatus('已复制保留的思考摘要'), () => setCopyStatus('未复制，请选择摘要后复制'));
    }}>复制思考摘要</button><span className="sr-only" role="status">{copyStatus}</span><ReasoningMarkdown text={display} live={live} /></div>}
  </CollapsibleDetails>{live && updating && !open && <div ref={preview} className="reasoning-latest-text reasoning-preview">{display}</div>}</div>;
}
