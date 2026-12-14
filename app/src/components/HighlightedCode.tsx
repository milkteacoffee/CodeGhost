import { useEffect, useMemo } from 'react';
import { highlightSyntax } from '../api/syntaxHighlight';
import './syntax-code.css';

/** 只高亮显式语言且限制长度；不自动探测，不执行模型 HTML。 */
export default function HighlightedCode({ text, language, onFallback }: {
  text: string; language: string; onFallback?: (reason: string) => void;
}) {
  const result = useMemo(() => highlightSyntax(text, language), [text, language]);
  useEffect(() => { onFallback?.(result.reason ?? ''); }, [result.reason, onFallback]);
  return result.html === undefined ? <code data-highlight-state="plain" aria-description={result.reason}>{text}</code>
    : <code className="hljs" data-language={result.language} dangerouslySetInnerHTML={{ __html: result.html }} />;
}
