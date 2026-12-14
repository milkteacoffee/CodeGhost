import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewFileIcon } from '../components/ReviewFileIcon';

Object.assign(globalThis, { React });

test('审查文件按扩展名显示统一细线图标，兼容Windows路径及大写后缀', () => {
  for (const [path, kind] of [['demo_b/summarize.py', 'python'], ['C:\\project\\README.MD', 'text'],
    ['src/app.tsx', 'react'], ['src/App.JSX', 'react'], ['types.d.ts', 'typescript'], ['config.yaml', 'config'], ['assets/icon.svg', 'image'], ['LICENSE', 'text'],
    ['init', 'launcher'], ['gii', 'launcher'], ['init.bat', 'terminal'], ['setup.CMD', 'terminal'], ['run.ps1', 'terminal'], ['run.sh', 'terminal'],
    ['Makefile', 'build'], ['Dockerfile.dev', 'build'], ['Main.java', 'java'], ['index.php', 'php'], ['main.go', 'go'], ['lib.rs', 'rust']]) {
    const html = renderToStaticMarkup(<ReviewFileIcon path={path} />);
    assert.match(html, new RegExp('data-file-type="' + kind + '"'));
    assert.match(html, /stroke-width="1.5"/);
    assert.match(html, /aria-hidden="true"/);
  }
});
