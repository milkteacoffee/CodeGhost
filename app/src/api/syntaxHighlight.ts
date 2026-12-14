import highlighter from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import csharp from 'highlight.js/lib/languages/csharp';
import cpp from 'highlight.js/lib/languages/cpp';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import go from 'highlight.js/lib/languages/go';
import php from 'highlight.js/lib/languages/php';
import ruby from 'highlight.js/lib/languages/ruby';
import swift from 'highlight.js/lib/languages/swift';
import dart from 'highlight.js/lib/languages/dart';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import ini from 'highlight.js/lib/languages/ini';
import properties from 'highlight.js/lib/languages/properties';
import css from 'highlight.js/lib/languages/css';
import scss from 'highlight.js/lib/languages/scss';
import xml from 'highlight.js/lib/languages/xml';
import markdown from 'highlight.js/lib/languages/markdown';
import sql from 'highlight.js/lib/languages/sql';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import diff from 'highlight.js/lib/languages/diff';
import makefile from 'highlight.js/lib/languages/makefile';
import dos from 'highlight.js/lib/languages/dos';
import { resolveSyntaxLanguage } from './syntaxLanguage';
import { highlightMybatisSyntax } from './mybatisSyntax';
import { highlightConfig } from './configSyntax';
import { highlightGitConfig } from './gitConfigSyntax';
import { highlightSymbols } from './rainbowSyntax';

export const MAX_SYNTAX_CHARACTERS = 32 * 1024;
const grammars = { javascript, typescript, java, kotlin, csharp, cpp, python, rust, go, php, ruby, swift, dart,
  json, yaml, properties, ini, css, scss, xml, markdown, sql, bash, powershell, dockerfile, diff, makefile,
  dos: ((api) => {
    const grammar = dos(api);
    // 上游DOS语法未覆盖引号字符串；保留其注释优先级并补充路径/参数字符串。
    grammar.contains = [...(grammar.contains ?? []), { scope: 'string', begin: /"/, end: /"|$/, contains: [{ begin: /\^./ }] }];
    return grammar;
  }) as typeof dos };
for (const [name, grammar] of Object.entries(grammars)) highlighter.registerLanguage(name, grammar);
/** 有界、显式词法着色；仅生成受控 span 与转义文本，异常回退为原始纯文本。 */
export function highlightSyntax(text: string, language: string): { html?: string; language?: string; reason?: string } {
  const resolved = resolveSyntaxLanguage(language);
  if (!resolved) return { reason: '此文件按纯文本显示' };
  if (text.length > MAX_SYNTAX_CHARACTERS) return { language: resolved, reason: '片段较长，按纯文本显示完整内容' };
  try {
    if (resolved === 'dotenv') return { language: resolved, html: highlightConfig(text) };
    if (resolved === 'gitignore' || resolved === 'gitattributes') return { language: resolved, html: highlightGitConfig(text, resolved) };
    const highlight = (source: string, name: 'xml' | 'sql') => {
      const html = highlighter.highlight(source, { language: name, ignoreIllegals: true }).value;
      return name === 'sql' ? highlightSymbols(html) : html;
    };
    const mixed = language.trim().toLowerCase() === 'xml' ? highlightMybatisSyntax(text, highlight) : undefined;
    return { language: resolved, html: highlightSymbols(mixed ?? highlighter.highlight(text, { language: resolved, ignoreIllegals: true }).value) };
  } catch {
    return { language: resolved, reason: '语法着色暂不可用，已保留完整原文' };
  }
}
