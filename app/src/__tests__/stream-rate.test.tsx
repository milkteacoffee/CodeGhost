import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createStreamBatch } from '../api/streamBatch';
import { createStreamRate } from '../api/streamRate';

Object.assign(globalThis, { React });
const { StreamRate } = await import('../components/StreamRate');

test('流速只估算累积快照的增量，首包历史摘要与小片段取整不放大结果', () => {
  let now = 0;
  const meter = createStreamRate(() => now);
  const display = () => renderToStaticMarkup(<StreamRate source={meter} />);
  const previous = '上轮摘要'.repeat(1000);
  meter.sample({ streamThinking: previous + '先' });
  assert.equal(display(), '');
  now = 250;
  meter.sample({ streamThinking: previous + '先核对' });
  assert.equal(display(), '');
  for (let n = 1; n <= 4; n++) {
    now += 100;
    meter.sample({ streamText: 'abcd'.slice(0, n) });
  }
  now = 1000;
  meter.sample({ streamText: 'abcd验证' });
  assert.equal(meter.getSnapshot(), 5);
  assert.match(display(), /约 5.0 Token\/s/);
  assert.match(display(), /估算/);
  assert.doesNotMatch(display(), /上轮|核对/);
  meter.reset();
  assert.equal(display(), '');
});

test('速度窗口淘汰早期突发，发布频率独立于单字符更新，相同快照不重复计量', () => {
  let now = 0;
  const meter = createStreamRate(() => now);
  const rates: Array<number | undefined> = [];
  const unsubscribe = meter.subscribe(() => rates.push(meter.getSnapshot()));
  let text = '首';
  meter.sample({ streamText: text });
  for (let n = 1; n <= 80; n++) {
    now = n * 50;
    text += n === 1 ? '快'.repeat(200) : '常';
    meter.sample({ streamText: text });
    meter.sample({ streamText: text });
  }
  assert.equal(meter.getSnapshot(), 20);
  assert.ok(rates.length <= 12);
  unsubscribe();
  meter.sample({ streamText: '' });
  assert.equal(meter.getSnapshot(), undefined);
  assert.equal(rates.at(-1), 20);
});

test('停流后自动消失，恢复时不将整个旧摘要计为新增内容', context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const meter = createStreamRate(Date.now);
  meter.sample({ streamThinking: '旧'.repeat(100) });
  context.mock.timers.tick(500);
  meter.sample({ streamText: '开始' });
  assert.equal(meter.getSnapshot(), 4);
  context.mock.timers.tick(1000);
  meter.sample({ streamText: '开始输出' });
  context.mock.timers.tick(1200);
  assert.ok(meter.getSnapshot());
  context.mock.timers.tick(600);
  assert.equal(meter.getSnapshot(), undefined);
  meter.sample({ streamText: '开始输出正文' });
  context.mock.timers.tick(500);
  meter.sample({ streamThinking: '旧'.repeat(100) + '新' });
  assert.equal(meter.getSnapshot(), 2);
  meter.reset();
});

test('并行会话速率隔离，工具、重试、换轮和关闭后迟到回调不复活', context => {
  let now = 0;
  context.mock.method(performance, 'now', () => now);
  const first = createStreamBatch(() => {});
  const second = createStreamBatch(() => {});
  for (const stream of [first, second]) {
    stream.push({ streamText: '首' });
    stream.flush();
  }
  now = 500;
  first.push({ streamText: '首先' });
  second.push({ streamText: '首个片段' });
  first.flush();
  second.flush();
  assert.equal(first.rate.getSnapshot(), 2);
  assert.equal(second.rate.getSnapshot(), 6);
  first.clear();
  assert.equal(first.rate.getSnapshot(), undefined);
  assert.equal(second.rate.getSnapshot(), 6);
  second.rate.reset();
  assert.equal(second.rate.getSnapshot(), undefined);
  first.push({ streamThinking: '重试' });
  first.flush();
  assert.equal(first.rate.getSnapshot(), undefined);
  now = 1000;
  first.push({ streamThinking: '重试成功' });
  first.flush();
  assert.equal(first.rate.getSnapshot(), 4);
  first.close();
  first.push({ streamThinking: '迟到' });
  first.flush();
  assert.equal(first.rate.getSnapshot(), undefined);
  second.close();
});
