import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { detectLanguage, resolveSyntaxLanguage, syntaxLanguageLabel } from '../api/syntaxLanguage';
import { highlightSyntax, MAX_SYNTAX_CHARACTERS } from '../api/syntaxHighlight';
import { FileIcon, fileIconKind, fileIconColor } from '../components/FileIcon';
import { FileLanguageSelector } from '../components/FileLanguageSelector';
import HighlightedCode from '../components/HighlightedCode';
Object.assign(globalThis, { React });
const decode = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const color = (text: string, language = 'gitignore') => { const result = highlightSyntax(text, language); assert(result.html !== undefined); assert.equal(decode(result.html), text); return result.html; };

test('Git文件按精确basename映射图标，文件树与标签共用橙色GitBranch', () => {
  for (const file of ['.gitignore', '.gitattributes', '.gitmodules', 'D:\\synthetic\\.GITIGNORE', 'nested/.gitmodules']) {
    assert.equal(fileIconKind(file), 'git'); assert.equal(fileIconColor(file), '#f97316');
    assert.match(renderToStaticMarkup(<FileIcon filename={file} />), /lucide-git-branch/);
  }
  for (const file of ['.gitignore.bak', 'my.gitignore.notes', 'README.md', '.dockerignore']) assert.notEqual(fileIconKind(file), 'git');
  assert.match(renderToStaticMarkup(<FileIcon filename=".gitignore" isFolder />), /lucide-folder/);
});

test('Git Ignore优先于内容嗅探，语言菜单及手动alias使用同一注册表', () => {
  for (const file of ['.gitignore', 'nested/.gitignore', 'C:\\synthetic\\.GITIGNORE']) assert.equal(detectLanguage(file, 'KEY=value\n<?php'), 'gitignore');
  assert.equal(detectLanguage('.gitattributes', 'KEY=value'), 'gitattributes');
  assert.equal(detectLanguage('.gitmodules', '[submodule "demo"]\npath = demo'), 'ini');
  assert.equal(resolveSyntaxLanguage('ignore'), 'gitignore'); assert.equal(resolveSyntaxLanguage('git-ignore'), 'gitignore');
  assert.equal(syntaxLanguageLabel('gitignore'), 'Git Ignore');
  const html = renderToStaticMarkup(<FileLanguageSelector path=".gitignore" value="auto" detected="gitignore" onChange={() => {}} />);
  assert.match(html, /自动 · Git Ignore/); assert.match(html, /value="gitignore">Git Ignore/);
  assert.match(html, /value="plaintext"/);
});

test('忽略规则区分注释、取反、glob、目录和普通路径，保留CRLF与空白', () => {
  const text = '# project files\r\n.idea\r\n/vendor/\r\n*.log\r\n!important.log\r\n**/cache?.[ch]\r\n trailing space  \r\n';
  const html = color(text);
  for (const name of ['hljs-comment', 'cg-ignore-negation', 'cg-ignore-glob', 'cg-ignore-separator']) assert(html.includes(name));
  assert.match(html, /cg-ignore-negation">!<\/span>important.log/);
  assert.doesNotMatch(html, /hljs-(?:variable|built_in|keyword)|cg-bracket/);
});

test('转义首字符与行中#不是注释，取反只认未转义行首', () => {
  for (const text of ['\\#literal', '\\!literal', 'folder/#name', 'leading space #name', '  #literal', 'literal!name', '\\*literal']) {
    const html = color(text); assert.doesNotMatch(html, /hljs-comment|cg-ignore-negation/);
  }
  assert.doesNotMatch(color('\\*literal'), /cg-ignore-glob/);
  assert.match(color('\uFEFF# first\n!keep'), /hljs-comment/);
  assert.equal((color('!!literal').match(/cg-ignore-negation/g) || []).length, 1);
});

test('字符类、POSIX类、引号与括号均保真，无Shell插值或彩虹误报', () => {
  const html = color('[a-z]?[[:digit:]]/\\[literal\\]\n[unclosed\n"literal"\n$(do-not-run){test}\n');
  assert.match(html, /cg-ignore-glob">\[\[:digit:\]\]/);
  assert.doesNotMatch(html, /hljs-variable|cg-bracket-unmatched/);
});

test('Git Attributes独立区分路径、属性状态与值，GitModules沿用INI', () => {
  const html = color('  # attributes\n*.txt text eol=lf -diff !merge\n"path with space/*" filter=lfs\n[attr]binary -text\n', 'gitattributes');
  for (const name of ['hljs-comment', 'cg-ignore-glob', 'hljs-attr', 'hljs-string', 'cg-git-equals']) assert(html.includes(name));
  assert.match(html, /hljs-meta">\[attr\]/);
  const module = color('[submodule "demo"]\npath = thirdparty/demo\nurl = https://example.invalid/demo.git\n', 'ini');
  assert.match(module, /hljs-/);
});

test('恶意HTML、边界与超长片段安全回退，仍保留完整原文', () => {
  const text = '# <script>never()</script>\n!<img src=x onerror=bad()>\n[<>&"\']\n';
  const html = color(text); assert.doesNotMatch(html, /<script|<img|onerror="/);
  assert.match(html, /&lt;script&gt;/);
  const markup = renderToStaticMarkup(<HighlightedCode text={text} language="gitignore" />);
  assert.match(markup, /data-language="gitignore"/); assert.doesNotMatch(markup, /<script|<img/);
  assert.doesNotThrow(() => color('['.repeat(MAX_SYNTAX_CHARACTERS)));
  const long = 'x'.repeat(MAX_SYNTAX_CHARACTERS + 1); assert.equal(highlightSyntax(long, 'gitignore').html, undefined);
  assert.match(renderToStaticMarkup(<HighlightedCode text={long} language="gitignore" />), /data-highlight-state="plain"/);
});
