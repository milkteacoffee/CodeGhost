import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { detectLanguage, fileSyntaxLanguage, MAX_LANGUAGE_SAMPLE_CHARACTERS, SYNTAX_LANGUAGE_OPTIONS } from '../api/syntaxLanguage';
import { highlightSyntax } from '../api/syntaxHighlight';
import { FileIcon, fileIconColor, fileIconKind } from '../components/FileIcon';
import { LocalFileTree } from '../components/LocalFileTree';
import { TextFilePager } from '../components/TextFilePager';
Object.assign(globalThis, { React });

test('标准后缀优先于名称特征与内容，所有入口共用识别函数', () => {
  assert.equal(fileSyntaxLanguage, detectLanguage);
  for (const [name, content, language] of [
    ['settings.json', 'KEY=value', 'json'], ['component.ts', '{"key":42}', 'typescript'],
    ['.env.json', 'KEY=value', 'json'], ['config.yaml', 'KEY=value', 'yaml'],
    ['C:\\synthetic\\OPTIONS.PROPERTIES', '<?php echo 42;', 'properties'],
  ]) assert.equal(detectLanguage(name, content), language);
});

test('自定义配置、JSON、PHP和解释器声明在首段识别且保持原文转义', () => {
  for (const [name, content, language] of [
    ['.version', 'version=demo\nversion_code=10', 'properties'],
    ['.constant', '# sample\napp.name = "synthetic"', 'properties'],
    ['unknown.configdata', '\uFEFF{\n  "name" : "sample"\n}', 'json'],
    ['.constant', '{"count":42}', 'json'], ['.php-entry', '\n<?php echo "sample";', 'php'],
    ['.launcher', '#!/usr/bin/env bash\nNAME=sample', 'bash'],
    ['.launcher', '#!/usr/bin/env python3\nNAME=42', 'python'],
    ['.launcher', '#!/usr/bin/env node\nconst value=42;', 'javascript'],
    ['.launcher', '#!/usr/bin/ruby\nputs 42', 'ruby'],
    ['.example.env', '# sample\nAPP=synthetic', 'dotenv'],
  ]) assert.equal(detectLanguage(name, content), language, name);
  const html = highlightSyntax('version=demo\nunsafe=<script>never()</script>', 'properties').html!;
  assert.match(html, /hljs-attr/); assert.match(html, /hljs-string/);
  assert.doesNotMatch(html, /<script>/); assert.match(html, /&lt;script&gt;/);
});

test('嗅探限制为前五行和1024字符，空内容、普通文本与二进制后缀保守回退', () => {
  assert.equal(MAX_LANGUAGE_SAMPLE_CHARACTERS, 1024);
  assert.equal(detectLanguage('.custom', '# first\n# second\n# third\n# fourth\nKEY=value'), 'properties');
  assert.equal(detectLanguage('.custom', '# first\n# second\n# third\n# fourth\n# fifth\nKEY=value'), undefined);
  assert.equal(detectLanguage('.custom', ' '.repeat(1024) + 'KEY=value'), undefined);
  for (const name of ['binary.bin', 'image.png', 'payload.exe', '.env.exe']) assert.equal(detectLanguage(name, '#!/bin/bash\nKEY=value'), undefined);
  assert.equal(detectLanguage('.version', ''), undefined);
  assert.equal(detectLanguage('.custom', 'ordinary synthetic text'), undefined);
  assert.equal(detectLanguage('.custom', '# KEY=value'), undefined);
});

test('env包含匹配、配置图标及仅已知零字节未知文件的透明兜底', () => {
  for (const name of ['.env', '.env.local', '.example.env', 'sample.env.backup', 'C:\\test\\.EXAMPLE.ENV']) {
    assert.equal(fileIconKind(name), 'settings'); assert.equal(fileIconColor(name), '#72b98b');
  }
  for (const name of ['.constant', '.version']) {
    assert.equal(fileIconColor(name), '#8da7c4');
    assert.match(renderToStaticMarkup(<FileIcon filename={name} />), /lucide-file-cog/);
  }
  assert.match(renderToStaticMarkup(<FileIcon filename=".gitignore" />), /lucide-git-branch/);
  assert.match(renderToStaticMarkup(<FileIcon filename=".unknown" bytes={0} />), /opacity:0/);
  for (const props of [{ filename: '.unknown' }, { filename: '.unknown', bytes: 1 }, { filename: 'empty.ts', bytes: 0 }, { filename: 'folder', bytes: 0, isFolder: true }]) {
    assert.doesNotMatch(renderToStaticMarkup(<FileIcon {...props} />), /opacity:0/);
  }
  const tree = renderToStaticMarkup(<LocalFileTree directory={{ path: '', omitted: false, entries: [
    { name: 'empty-unknown', path: 'empty-unknown', directory: false, bytes: 0 },
  ] }} cache={{}} expanded={new Set()} selected="" root="D:/synthetic" disabled={false} onOpen={() => {}} onMenu={() => {}} />);
  assert.match(tree, /opacity:0/); assert.match(tree, /empty-unknown/);
});

test('独立分页预览提供自动、纯文本以及全部已注册语言，无额外读取', () => {
  const html = renderToStaticMarkup(<TextFilePager path=".version" loadPage={async () => { throw new Error('SSR不得读取'); }} />);
  assert.match(html, /aria-label="代码语言"/); assert.match(html, /value="auto"/);
  assert.match(html, /value="plaintext"/);
  for (const option of SYNTAX_LANGUAGE_OPTIONS) assert(html.includes('value="' + option.value + '"'));
});
