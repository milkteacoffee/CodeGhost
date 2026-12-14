import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStreamBatch, type StreamPatch } from '../api/streamBatch';

const wait = (duration: number) => new Promise(resolve => setTimeout(resolve, duration));

test('高频正文与思考只发布最新快照，不丢最后一个片段', async () => {
  const emitted: StreamPatch[] = [];
  const stream = createStreamBatch(patch => emitted.push(patch), 20);
  for (let position = 0; position < 500; position++) {
    stream.push({ streamText: `正文${position}` });
    stream.push({ streamThinking: `思考${position}` });
  }
  assert.equal(emitted.length, 0);
  await wait(40);
  assert.deepEqual(emitted, [{ streamText: '正文499', streamThinking: '思考499' }]);
  stream.push({ streamText: '最终完整正文' });
  stream.flush();
  assert.deepEqual(emitted.at(-1), { streamText: '最终完整正文' });
  stream.close();
});

test('下一请求丢弃旧片段，结束或停止后迟到回调不能复活', async () => {
  const emitted: StreamPatch[] = [];
  const stream = createStreamBatch(patch => emitted.push(patch), 10);
  stream.push({ streamText: '上轮' }); stream.clear();
  stream.push({ streamThinking: '本轮' }); stream.flush();
  stream.close(); stream.push({ streamText: '迟到' }); stream.flush();
  await wait(30);
  assert.deepEqual(emitted, [{ streamThinking: '本轮' }]);
});

test('并行会话的定时器、正文和生命周期互不串线', async () => {
  const first: StreamPatch[] = [], second: StreamPatch[] = [];
  const alpha = createStreamBatch(patch => first.push(patch), 10);
  const beta = createStreamBatch(patch => second.push(patch), 10);
  alpha.push({ streamText: '甲' }); beta.push({ streamText: '乙' });
  alpha.close(); await wait(30); beta.close();
  assert.deepEqual(first, []); assert.deepEqual(second, [{ streamText: '乙' }]);
});

test('未发布批次与已发布快照都可读，读取副本不改变运行数据', async () => {
  const emitted: StreamPatch[] = [];
  const stream = createStreamBatch(patch => emitted.push(patch), 10);
  assert.deepEqual(stream.snapshot(), {});
  stream.push({ streamText: '已接收正文' });
  stream.push({ streamThinking: '展示摘要' });
  assert.equal(emitted.length, 0);
  const snapshot = stream.snapshot();
  assert.deepEqual(snapshot, { streamText: '已接收正文', streamThinking: '展示摘要' });
  snapshot.streamText = '外部修改';
  await wait(30);
  assert.deepEqual(stream.snapshot(), { streamText: '已接收正文', streamThinking: '展示摘要' });
  stream.push({ streamText: '最后批次' });
  stream.flush();
  assert.equal(stream.snapshot().streamText, '最后批次');
  stream.close();
});

test('停止后保留最后快照用于一次性收尾，迟到片段不覆盖，清理后不复活', async () => {
  const emitted: StreamPatch[] = [];
  const stream = createStreamBatch(patch => emitted.push(patch), 10);
  stream.push({ streamText: '尚未发布的最后片段' });
  stream.close();
  stream.close();
  stream.push({ streamText: '迟到正文' });
  stream.flush();
  await wait(30);
  assert.equal(stream.snapshot().streamText, '尚未发布的最后片段');
  assert.deepEqual(emitted, []);
  stream.clear();
  assert.deepEqual(stream.snapshot(), {});
  stream.push({ streamText: '再次迟到' });
  assert.deepEqual(stream.snapshot(), {});
});

test('换轮清理同时移除正文与思考，不继承上一次请求的快照', () => {
  const stream = createStreamBatch(() => {}, 10);
  stream.push({ streamText: '上一请求', streamThinking: '上一摘要' });
  stream.flush();
  stream.clear();
  stream.push({ streamThinking: '新请求仅思考' });
  assert.deepEqual(stream.snapshot(), { streamThinking: '新请求仅思考' });
  stream.push({ streamText: '' });
  assert.equal(stream.snapshot().streamText, '');
  stream.close();
});
