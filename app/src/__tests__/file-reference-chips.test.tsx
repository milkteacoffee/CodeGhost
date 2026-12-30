import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { splitFileReferences, joinFileReferences, appendLocalFileReference, resolveLocalReferencePath } from '../api/localFileBrowser';
import { FileReferenceChips } from '../components/FileReferenceChips';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import type { RunActivity } from '../api/agentActivity';

test('中文空格引号路径、旧格式和去重保留正文；发送仅包含JSON路径行', () => {
  const path = 'D:\\合成项目\\a "quoted".tsx';
  const once = appendLocalFileReference('请检查\n这段代码', path);
  assert.equal(appendLocalFileReference(once, path), once);
  assert.deepEqual(splitFileReferences(once), { text: '请检查\n这段代码', paths: [path] });
  assert.equal(joinFileReferences(splitFileReferences(once).text, [path]), once);
  assert.deepEqual(splitFileReferences('引用本地路径： ' + JSON.stringify(path)), { text: '', paths: [path] });
  for (const input of ['"未完成', '"普通文字"', JSON.stringify('D:/bad\nfile'), '文字 /path 不拆开']) assert.deepEqual(splitFileReferences(input), { text: input, paths: [] });
  assert.equal(once.includes('引用本地路径'), false);
  for (const text of ['尾部空格 ', '保留换行\n', '两行\n\n', ' \n', '']) {
    assert.equal(splitFileReferences(joinFileReferences(text, [path])).text, text, '不能因路径块裁剪用户空格和换行');
  }
  const markup = renderToStaticMarkup(<FileReferenceChips paths={[path, '/fixture/README.md']} onRemove={() => {}} />);
  assert.match(markup, /data-file-type="react"/); assert.match(markup, /data-file-type="text"/); assert.match(markup, /移除文件引用/);
  assert.equal(renderToStaticMarkup(<FileReferenceChips paths={[]} />), '');
  assert.equal(resolveLocalReferencePath('引用示例 file.ts', 'D:/fixture/project'), 'D:/fixture/project/引用示例 file.ts');
  assert.equal(resolveLocalReferencePath('src', 'D:\\fixture\\project\\'), 'D:\\fixture\\project\\src');
  assert.equal(resolveLocalReferencePath('/fixture/code.ts', 'D:/fixture'), '/fixture/code.ts');
  assert.equal(resolveLocalReferencePath('C:\\fixture\\code.ts', 'D:/fixture'), 'C:\\fixture\\code.ts');
  assert.equal(resolveLocalReferencePath('src'), 'src');
});

test('仅本轮思考期间在过程内显示预览；工具、回复及收尾不重播旧摘要', () => {
  const activity: RunActivity = { runId: 1, workspacePath: '/fixture', phase: 'thinking', detail: '正在分析', ended: false,
    startedAt: 0, updatedAt: 0, entries: [], omittedEntries: 0, failedTools: 0, blockedTools: 0 };
  for (const phase of ['thinking', 'reading', 'responding'] as const) {
    const markup = renderToStaticMarkup(<DevelopmentActivity activity={{ ...activity, phase }} thinking={'第一段\n\n**最新进度**'} thinkingLive={phase === 'thinking'} />);
    assert.equal(markup.includes('reasoning-latest-text'), phase === 'thinking');
    assert.equal(markup.includes('**最新进度**'), phase === 'thinking');
    if (phase === 'thinking') assert.ok(markup.indexOf('reasoning-latest') < markup.indexOf('</section>'));
    assert.ok(!markup.includes('reasoning-content'));
  }
  const ended = renderToStaticMarkup(<DevelopmentActivity activity={{ ...activity, ended: true, phase: 'done' }} thinking="历史思考" />);
  assert.equal(ended.includes('reasoning-latest'), false, '历史思考仍在默认收起的执行记录内');
});
