import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const { ReviewFileLabel } = await import('../components/ReviewFileLabel');
const { ReviewGitFiles } = await import('../components/ReviewGitFiles');

test('两行文件信息保留完整路径与真实计数，Windows和根目录均可读', () => {
  const html = renderToStaticMarkup(<ReviewFileLabel path={'C:\\项目\\src\\entry.tsx'} status="修改" additions={12} deletions={3} />);
  assert.ok(html.includes('title="C:\\项目\\src\\entry.tsx">entry.tsx'));
  assert.match(html, />C:\/项目\/src<\/span>/);
  assert.match(html, /data-file-type="react"/);
  assert.ok(html.includes('+12') && html.includes('−3'));
  const unknown = renderToStaticMarkup(<ReviewFileLabel path="LICENSE" status="未能比较" additions={null} deletions={null} />);
  assert.ok(unknown.includes('项目根目录') && unknown.includes('+?') && unknown.includes('−?'));
  assert.ok(!unknown.includes('+0') && !unknown.includes('−0'));
});

test('文件名悬停显示完整项目路径，绝对路径不重复拼接；无计数仍保留整行名称', () => {
  const relative = renderToStaticMarkup(<ReviewFileLabel path="frontend/electron/provider.ts" workspacePath={'D:\\项目\\'}
    status="修改" additions={115} deletions={0} />);
  assert.ok(relative.includes('title="D:/项目/frontend/electron/provider.ts">provider.ts'));
  assert.match(relative, />frontend\/electron<\/span>/);
  assert.ok(relative.indexOf('review-file-summary') > relative.indexOf('review-file-directory'));
  assert.ok(!relative.slice(0, relative.indexOf('review-file-directory')).includes('+115'));
  for (const path of ['D:/source/provider.ts', '\\\\server\\project\\provider.ts', '/project/provider.ts']) {
    const absolute = renderToStaticMarkup(<ReviewFileLabel path={path} workspacePath="D:/wrong" status="已暂存" />);
    assert.ok(absolute.includes(`title="${path}"`)); assert.ok(!absolute.includes('D:/wrong'));
  }
});

test('Git没有行数就不展示伪造计数，仍标记已暂存、待审与部分暂存', () => {
  const html = renderToStaticMarkup(<ReviewGitFiles selectedPath="src/a.ts" onSelect={() => { throw new Error('SSR不应执行文件操作'); }} files={[
    { path: 'src/a.ts', status: 'modified', staged: false, unstaged: true },
    { path: 'src/b.ts', status: 'modified', staged: true, unstaged: false },
    { path: 'src/c.json', status: 'modified', staged: true, unstaged: true },
  ]} />);
  assert.ok(html.includes('待审') && html.includes('已暂存') && html.includes('部分暂存'));
  assert.ok(html.includes('aria-pressed="true"') && !html.includes('review-file-delta'));
  assert.ok(html.includes('data-file-type="typescript"') && html.includes('>TS</text>'));
});
