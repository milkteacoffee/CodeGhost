import { lazy, Suspense, useState } from 'react';
import { fileSyntaxLanguage } from '../api/syntaxLanguage';
import { bindPreviewClipboardSource } from '../api/previewClipboard';
import './syntax-code.css';

const HighlightedCode = lazy(() => import('./HighlightedCode'));

/** 整页着色保留多行注释/字符串的词法状态，独立行号不混入复制的源代码。 */
export function SyntaxFileContent({ text, path = '', language = fileSyntaxLanguage(path, text) }: { text: string; path?: string; language?: string }) {
  const [notice, setNotice] = useState('');
  const lines = text.split(/\r?\n/).length;
  return <div className="review-file-content cg-code-view" role="region" aria-label="文件内容（本页行号）" tabIndex={0}>
    <pre className="cg-code-gutter" aria-hidden="true">{Array.from({ length: lines }, (_, index) => index + 1).join('\n')}</pre>
    <pre className="cg-code-source" ref={element => bindPreviewClipboardSource(element, text)}>{language ? <Suspense fallback={<code>{text || ' '}</code>}>
      <HighlightedCode text={text} language={language} onFallback={setNotice} /></Suspense> : <code>{text || ' '}</code>}</pre>
    {notice && <p className="cg-syntax-notice" role="status">{notice}</p>}
  </div>;
}
