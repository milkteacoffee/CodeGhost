import assert from 'node:assert/strict';
import { test } from 'node:test';
import './ssr-css-loader';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { validateTextPage, readTextFilePage, readTaskFilePage, type TextFilePage } from '../api/textFilePage';
import { fileIconColor } from '../components/FileIcon';
const { ResultTaskChanges } = await import('../components/ResultTaskChanges');
const { FileDifference } = await import('../components/TaskFileDifference');

Object.assign(globalThis, { React });
const revision = 'a'.repeat(64);
const page = (patch: Partial<TextFilePage> = {}): TextFilePage => ({ text: '中文🙂', offset: 0, next: null, totalBytes: 10, revision, ...patch });

test('分页保留中文和emoji，空文件合法，字节边界而非字符数决定下一页', () => {
  assert.equal(validateTextPage(page(), { offset: 0 }).text, '中文🙂');
  assert.equal(validateTextPage(page({ next: 10, totalBytes: 30 }), { offset: 0 }).next, 10);
  assert.equal(validateTextPage(page({ text: '', totalBytes: 0 }), { offset: 0 }).next, null);
});

test('损坏、过期、无进展和超过单帧上限的分页不能显示为成功', () => {
  for (const patch of [{ offset: -1 }, { offset: 4 }, { revision: 'invalid' }, { totalBytes: -1 },
    { next: 0 }, { next: 9 }, { next: 11 }, { totalBytes: 100 }, { text: 'x'.repeat(32769), totalBytes: 32769 },
    { next: Number.MAX_SAFE_INTEGER + 1 }, { text: '', next: 3, totalBytes: 3 },
    { text: '中'.repeat(12000), totalBytes: 36000 }]) {
    assert.throws(() => validateTextPage(page(patch), { offset: 0 }), /分页/);
  }
  assert.throws(() => validateTextPage(page(), { offset: 0, revision: 'b'.repeat(64) }), /分页/);
  assert.throws(() => validateTextPage(null as unknown as TextFilePage, { offset: 0 }), /分页/);
});

test('只读分页准确传递项目、任务、文件与前像修订', async () => {
  const calls: unknown[] = [];
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => {
    calls.push({ command, args }); return page();
  } } } });
  await readTextFilePage('D:/fixture', 'large.md', { offset: 0 });
  await readTaskFilePage('D:/fixture', { runId: 'run', path: 'large.md', side: 'before', offset: 10, revision });
  assert.deepEqual(calls, [
    { command: 'read_file_page', args: { workspacePath: 'D:/fixture', path: 'large.md', request: { offset: 0 } } },
    { command: 'read_task_file_page', args: { workspacePath: 'D:/fixture', request: { runId: 'run', path: 'large.md', side: 'before', offset: 10, revision } } },
  ]);
  Reflect.deleteProperty(globalThis, 'window');
});

test('每轮审查默认收起不触发读取，缺失元数据正文不能伪装为空差异', () => {
  const html = renderToStaticMarkup(<ResultTaskChanges workspacePath="D:/fixture" checkpointRunId="run" revision={0}
    loadReport={async () => { throw new Error('折叠状态不应读取'); }} />);
  assert.match(html, /本轮变更与审查/); assert.doesNotMatch(html, /<details[^>]* open/);
  assert.doesNotMatch(html, /正在比较文件|task-change-files/);
  const pending = renderToStaticMarkup(<FileDifference file={{ path: 'demo.ts', status: 'modified' } as never} loadFile={async () => { throw new Error(); }} />);
  assert.match(pending, /正在读取所选文件差异/); assert.doesNotMatch(pending, /末尾换行/);
  assert.notEqual(fileIconColor('demo.ts'), fileIconColor('demo.js'));
  assert.notEqual(fileIconColor('demo.py'), fileIconColor('demo.json'));
});
