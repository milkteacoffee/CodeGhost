import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AutoSaveQueue } from '../api/autoSaveQueue';
const { ContextWindowInput, parseContextTokens } = await import('../components/ContextWindowInput');
const { UserMessage } = await import('../components/UserMessage');
const { ResponseMarkdown, hasLongMarkdownProse } = await import('../components/ResponseMarkdown');

test('300ms 防抖只写最新一稿，失焦可提前落盘', async () => {
  const values: number[] = []; const states: string[] = [];
  const queue = new AutoSaveQueue(status => states.push(status));
  queue.schedule('one', async () => { values.push(1); });
  queue.schedule('two', async () => { values.push(2); });
  assert.deepEqual(values, []);
  await new Promise(resolve => setTimeout(resolve, 330));
  assert.deepEqual(values, [2]); assert.equal(states.at(-1), 'saved');
  queue.schedule('three', async () => { values.push(3); });
  assert.equal(await queue.flush(), true); assert.deepEqual(values, [2, 3]);
});

test('改回已保存值撤销失败或等待中的草稿，不重复写入或锁住后续关闭', async () => {
  const writes: string[] = []; const states: string[] = [];
  const queue = new AutoSaveQueue(status => states.push(status));
  queue.schedule('saved', async () => { writes.push('saved'); }, 'provider');
  assert.equal(await queue.flush(), true);
  queue.schedule('broken', async () => { throw new Error('无效草稿'); }, 'provider');
  assert.equal(await queue.flush(), false);
  queue.schedule('saved', async () => { throw new Error('不应重复写'); }, 'provider');
  assert.equal(await queue.flush(), true); assert.equal(states.at(-1), 'saved');
  queue.schedule('pending', async () => { writes.push('pending'); }, 'provider');
  queue.schedule('saved', async () => { throw new Error('不应重复写'); }, 'provider');
  assert.equal(await queue.flush(), true); assert.deepEqual(writes, ['saved']);
});

test('撤销当前作用域的坏草稿保留另一个连接的等待写入', async () => {
  const writes: string[] = []; const queue = new AutoSaveQueue(() => {});
  queue.schedule('a:ok', async () => { writes.push('a'); }, 'a'); await queue.flush();
  queue.schedule('a:bad', async () => { throw new Error('失败'); }, 'a'); await queue.flush();
  queue.schedule('b:ok', async () => { writes.push('b'); }, 'b');
  queue.schedule('a:ok', async () => { writes.push('错误重复'); }, 'a');
  assert.equal(await queue.flush(), true); assert.deepEqual(writes, ['a', 'b']);
  queue.schedule('b:bad', async () => { throw new Error('另一连接仍失败'); }, 'b'); await queue.flush();
  queue.schedule('a:ok', async () => { writes.push('不应写入'); }, 'a');
  assert.equal(await queue.flush(), false, '恢复 A 不能抹掉 B 的真实保存失败');
});

test('在途写入串行，新输入与另一供应商都不丢失', async () => {
  const writes: string[] = []; let finish!: () => void;
  const queue = new AutoSaveQueue(() => undefined);
  queue.schedule('a:1', async () => { writes.push('a:1'); await new Promise<void>(resolve => { finish = resolve; }); }, 'a');
  const first = queue.flush();
  queue.schedule('a:2', async () => { writes.push('a:2'); }, 'a');
  queue.schedule('a:3', async () => { writes.push('a:3'); }, 'a');
  queue.schedule('b:1', async () => { writes.push('b:1'); }, 'b');
  assert.deepEqual(writes, ['a:1']); finish(); assert.equal(await first, true);
  assert.deepEqual(writes, ['a:1', 'a:3', 'b:1']);
});

test('保存失败保留错误状态，不循环重试，修正草稿后恢复', async () => {
  let attempts = 0; const states: string[] = [];
  const queue = new AutoSaveQueue(status => states.push(status));
  queue.schedule('bad', async () => { attempts++; throw new Error('配置已变化'); });
  const first = queue.flush(); const concurrent = queue.flush();
  assert.equal(await first, false); assert.equal(await concurrent, false);
  assert.equal(await queue.flush(), false); assert.equal(attempts, 1); assert.equal(states.at(-1), 'error');
  queue.schedule('fixed', async () => { attempts++; });
  assert.equal(await queue.flush(), true); assert.equal(attempts, 2); assert.equal(states.at(-1), 'saved');
});

test('失败的供应商不被其他保存掩盖，显式重试后才能显示全部已保存', async () => {
  let attempts = 0; const states: string[] = [];
  const queue = new AutoSaveQueue(status => states.push(status));
  queue.schedule('a', async () => { if (++attempts === 1) throw new Error('存储暂不可用'); }, 'a');
  assert.equal(await queue.flush(), false);
  queue.schedule('b', async () => undefined, 'b');
  assert.equal(await queue.flush(), false); assert.equal(states.at(-1), 'error');
  assert.equal(await queue.retry(), true); assert.equal(attempts, 2);
  queue.schedule('a', async () => { attempts++; }, 'a');
  assert.equal(await queue.flush(), true); assert.equal(attempts, 2, '相同已保存草稿不重复写入');
});

test('上下文支持单位与自动识别，拒绝无效或溢出数值', () => {
  for (const [raw, expected] of [['8K', 8000], ['32k', 32000], ['128000', 128000], ['1M', 1000000], ['1.05m', 1050000], ['128,000', 128000]] as const) assert.equal(parseContextTokens(raw), expected);
  assert.equal(parseContextTokens(''), undefined);
  for (const invalid of ['-1', '0', 'foo', '128K!', '1e9', '9007199254740992']) assert.equal(parseContextTokens(invalid), null);
  const html = renderToStaticMarkup(<ContextWindowInput label="上下文窗口" effectiveTokens={128000} onChange={() => undefined} />);
  assert.match(html, /type="text"/); assert.match(html, /value="128000"/); assert.match(html, /Tokens/); assert.doesNotMatch(html, /type="number"/);
});

test('附件在用户文字上方，显式允许折叠的用户长代码保留完整复制内容', () => {
  const html = renderToStaticMarkup(<UserMessage index={0} editing={false} actions={null}
    attachments={[{ name: 'note.txt', kind: 'text', size: 5, content: '附件说明' }]}><ResponseMarkdown text="请查看图片" /></UserMessage>);
  assert.ok(html.indexOf('attachment-card') < html.indexOf('请查看图片'));
  const code = Array.from({ length: 20 }, (_, index) => `select ${index};`).join('\n');
  const markdown = renderToStaticMarkup(<ResponseMarkdown text={'```sql\n' + code + '\n```'} fold />);
  assert.equal(hasLongMarkdownProse('```sql\n' + code + '\n```'), false, '代码自行折叠，不能再套一层正文折叠');
  assert.equal(hasLongMarkdownProse('段落\n'.repeat(20)), true);
  assert.match(markdown, /data-collapsed="true"/); assert.match(markdown, /展开全文（20行 · 209字符）/);
  assert.match(markdown, /aria-expanded="false"/); assert.match(markdown, /select 19;/);
  assert.match(markdown, /复制代码/); assert.match(markdown, /sql/);
});
import './ssr-css-loader';
