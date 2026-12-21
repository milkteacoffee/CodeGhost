import { createContext, useContext, isValidElement, lazy, memo, Suspense, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import { invoke } from '@tauri-apps/api/core';
import { getLoginBrowser } from '../api/browserPreference';
import { isTauri } from '../api/keyring';
import { I } from './Icons';
import { ExternalLink, Square, SquareCheck } from 'lucide-react';
import { Tooltip } from './Tooltip';
import './response-markdown.css';
import { ExpandableContent } from './ExpandableContent';
import { copyText } from '../api/copyText';
import { useMarkdownResources } from '../lib/markdownResources';
import { HistoryMarkdownContext, MAX_HISTORY_MARKDOWN_CHARS } from './historyMarkdownCache';
import { inlineCodeKind, remarkSemanticText } from '../api/markdownSemantics';
const HighlightedCode = lazy(() => import('./HighlightedCode'));
// 长代码独立折叠，最终文字结论不随代码一起收起。
const FoldCodeContext = createContext(true);

function CodeBlock({ children }: { children?: ReactNode }) {
  const foldCode = useContext(FoldCodeContext);
  const pre = useRef<HTMLPreElement>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null;
  const language = /language-([\w+-]+)/.exec(code?.props.className ?? '')?.[1] ?? '';
  const text = typeof code?.props.children === 'string' ? code.props.children : null;
  return <div className="response-code-block">
    <div className="response-code-head"><span>{language || '代码'}</span>
    <Tooltip label="复制代码" description="复制此代码块的完整内容。"><button type="button" aria-label="复制代码" onClick={() => {
      void copyText(text ?? pre.current?.textContent ?? '').then(() => { setCopyStatus('已复制'); setTimeout(() => setCopyStatus(''), 1800); }, () => setCopyStatus('请选择代码后复制'));
    }}><I name="i-copy" size={12} />{copyStatus || '复制'}</button></Tooltip><span className="sr-only" role="status">{copyStatus}</span></div>
    <ExpandableContent code collapsible={foldCode && (text?.trimEnd().split('\n').length ?? 0) > 15}
      summary={text === null ? undefined : `${text.trimEnd().split('\n').length}行 · ${text.trimEnd().length.toLocaleString()}字符`}>
      <pre ref={pre}>{text !== null && language ? <Suspense fallback={children}><HighlightedCode text={text} language={language} /></Suspense> : children}</pre>
    </ExpandableContent>
  </div>;
}

/** 远程图片按用户选择加载；正文渲染不会自动向图片站点发送请求。 */
function ResponseImage({ src, alt }: { src?: string; alt?: string }) {
  const loadImage = useMarkdownResources();
  const [localSource, setLocalSource] = useState('');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const local = Boolean(src && loadImage && !/^[a-z][\w+.-]*:/i.test(src.replace(/^[a-z]:[\\/]/i, '')));
  const allowed = Boolean(src && /^https:\/\//i.test(src)) || local;
  const label = alt || '图片';
  return <span className="response-image" data-loaded={loaded && !failed}>
    <span className="response-image-heading"><I name="i-image" size={14} /><strong>{label}</strong><span className="response-image-kind">图片</span></span>
    {allowed && <Tooltip label={loaded ? '收起图片' : failed ? '重试加载图片' : '查看图片'} description={local ? '通过本地程序读取当前项目图片' : `加载时将向图片来源发送请求：${src}`}>
      <button type="button" disabled={loading} className="response-image-toggle" onClick={event => {
        event.preventDefault(); event.stopPropagation(); setFailed(false);
        if (local && !loaded && !localSource) {
          setLoading(true); void loadImage!(src!).then(source => { setLocalSource(source); setLoaded(true); }, () => setFailed(true)).finally(() => setLoading(false));
        } else setLoaded(value => !value);
      }} aria-expanded={loaded}>
        {loading ? '读取中…' : loaded ? '收起图片' : failed ? '重试加载' : '查看图片'}
      </button>
    </Tooltip>}
    {!allowed && <span className="response-image-alt">此图片地址暂不支持预览</span>}
    {loaded && <img src={local ? localSource : src} alt={label} referrerPolicy="no-referrer" onError={() => { setLoaded(false); setFailed(true); setLocalSource(''); }} />}
    {failed && <span className="response-image-alt" role="status">图片加载失败</span>}
  </span>;
}

// 模型文本只生成受控 React 元素，不执行 HTML，也不自动加载外部图片。
export const MarkdownComponents: Components = {
  p: ({ children }) => <p className="md-paragraph">{children}</p>,
  h1: ({ children }) => <h1 className="md-heading">{children}</h1>,
  h2: ({ children }) => <h2 className="md-heading">{children}</h2>,
  h3: ({ children }) => <h3 className="md-heading">{children}</h3>,
  h4: ({ children }) => <h4 className="md-heading">{children}</h4>,
  h5: ({ children }) => <h5 className="md-heading">{children}</h5>,
  h6: ({ children }) => <h6 className="md-heading">{children}</h6>,
  ul: ({ children, className }) => <ul className={className}>{children}</ul>,
  ol: ({ children, className, start }) => <ol className={className} start={start}>{children}</ol>,
  li: ({ children, className }) => <li className={className}>{children}</li>,
  input: ({ type, checked }) => type === 'checkbox' ? <span className="md-task-check">
    <input type="checkbox" checked={Boolean(checked)} disabled aria-label="任务" />
    {checked ? <SquareCheck size={14} aria-hidden="true" /> : <Square size={14} aria-hidden="true" />}
  </span> : null,
  blockquote: ({ children }) => <blockquote className="md-quote">{children}</blockquote>,
  strong: ({ children }) => <strong>{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  hr: () => <hr />,
  code: ({ className, children, node }) => <code className={className || (!node?.position || node.position.start.line === node.position.end.line
    ? `md-inline-${inlineCodeKind(String(children ?? ''))}` : undefined)}>{children}</code>,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => <div className="response-table" tabIndex={0} role="region" aria-label="回复表格"><table>{children}</table></div>,
  a: ({ href, children }) => href ? <Tooltip label="打开链接" description={href}><a className="response-link" href={href} target="_blank" rel="noopener noreferrer"
    onClick={event => { if (isTauri() && !href.startsWith('#')) { event.preventDefault(); if (/^https:\/\//i.test(href)) void invoke('open_external_https_url', { browser: getLoginBrowser(), url: href }).catch(() => undefined); } }}>
    {children}{/^https?:\/\//i.test(href) && <ExternalLink className="response-link-mark" size={12} aria-hidden="true" />}</a></Tooltip> : <span>{children}</span>,
  img: ({ src, alt }) => <ResponseImage key={src} src={src} alt={alt} />,
};
const plugins = [remarkGfm, remarkSemanticText];
const safeUrl = (url: string) => /^(https?:\/\/|mailto:|#)/i.test(url) ? url : '';

export function hasLongMarkdownProse(text: string) {
  let fence = ''; const prose: string[] = [];
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (!fence || marker[0] === fence[0] && marker.length >= fence.length)) { fence = fence ? '' : marker; continue; }
    if (!fence) prose.push(line);
  }
  return prose.length > 15 || prose.join('\n').length > 1400;
}

/** 流式正文和历史正文共用排版，未闭合的代码块也能逐步显示。 */
export const ResponseMarkdown = memo(function ResponseMarkdown({ text, tree, fold = false, live = false }: { text: string; tree?: Root; fold?: boolean; live?: boolean }) {
  const resources = useMarkdownResources();
  const history = useContext(HistoryMarkdownContext);
  const cache = !tree && !live && text.length <= MAX_HISTORY_MARKDOWN_CHARS ? history : null;
  const renderTree = tree ?? cache?.get(text);
  const remarkPlugins = renderTree ? [() => () => renderTree]
    : cache ? [...plugins, () => (parsed: Root) => cache.store(text, parsed)] : plugins;
  const markdown = <div className="response-markdown md-typography"><Markdown remarkPlugins={remarkPlugins} components={MarkdownComponents}
    urlTransform={(url, key, node) => resources && key === 'src' && node.tagName === 'img' && url.length <= 2048
      && !Array.from(url).some(character => character.charCodeAt(0) < 32) ? url : safeUrl(url)} skipHtml>{renderTree ? '' : text}</Markdown></div>;
  return <FoldCodeContext.Provider value={!live}>{fold
    ? <ExpandableContent collapsible={hasLongMarkdownProse(text)}>{markdown}</ExpandableContent>
    : markdown}</FoldCodeContext.Provider>;
});
