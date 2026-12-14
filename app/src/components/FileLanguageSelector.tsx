import { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import { SYNTAX_LANGUAGE_OPTIONS, syntaxLanguageLabel } from '../api/syntaxLanguage';

/** 仅当前标签将控件放到复制按钮旁，后台标签保留各自选择但不占据工具栏。 */
export const FileLanguageControlHost = createContext<{ path: string; target: HTMLElement | null } | null>(null);

export function FileLanguageSelector({ path, value, detected, onChange }: {
  path: string; value: string; detected?: string; onChange: (value: string) => void;
}) {
  const host = useContext(FileLanguageControlHost);
  const selector = <select className="cg-file-language-select" aria-label="代码语言" value={value}
    title="仅改变当前文件的预览高亮，不修改文件或额外读取内容"
    onChange={event => onChange(event.target.value)}>
    <option value="auto">自动 · {syntaxLanguageLabel(detected)}</option>
    <option value="plaintext">纯文本 / Plain Text</option>
    {SYNTAX_LANGUAGE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>;
  if (!host) return selector;
  return host.path === path && host.target ? createPortal(selector, host.target) : null;
}
