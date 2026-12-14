import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResponsesThinkingReplay } from '../api/responsesReplay';
import { matchingReplay, reasoningReplayCount, type ReasoningReplay } from '../api/reasoningReplay';
import { responsesInputHistory, type ChatMessage } from '../api/chat';

const target = { providerId: 'synthetic', model: 'gpt-5.2-codex' };
const reason = (id = 'r1', encrypted = 'synthetic-private-cipher') => ({
  type: 'reasoning', id, summary: [{ type: 'summary_text', text: '公开摘要' }], encrypted_content: encrypted,
});
const call = { type: 'function_call', id: 'fc1', call_id: 'c1', name: 'read_file', arguments: '{ "path": "a.ts" }' };
const message = { type: 'message', id: 'm1', role: 'assistant',
  content: [{ type: 'output_text', text: '先读取文件', annotations: [] }] };

test('原生message的commentary和final_answer阶段按原样续接，不把进展改成最终答案', () => {
  for (const phase of ['commentary', 'final_answer']) {
    const state = new ResponsesThinkingReplay();
    const original = { ...message, phase, status: 'completed',
      content: [{ type: 'output_text', text: phase, annotations: [{ type: 'synthetic-reference', index: 1 }] }] };
    const output = [reason(), original];
    state.observe({ type: 'response.completed', response: { status: 'completed', output } });
    const history: ChatMessage[] = [{ role: 'assistant', content: phase,
      reasoningReplay: { ...target, protocol: 'responses', output: state.outputSnapshot() } }];
    const input = responsesInputHistory(history, target);
    assert.deepEqual(input, output);
    assert.equal(input[1].phase, phase);
    (input[1].content as Array<{ text: string }>)[0].text = '调用方修改';
    assert.deepEqual(state.outputSnapshot(), output);
    assert.equal(responsesInputHistory(history, target)[1].phase, phase);
  }
});

test('增量、完成快照与重复终态合并，原生reasoning/文本/工具顺序不丢失', () => {
  const state = new ResponsesThinkingReplay();
  state.observe({ type: 'response.output_item.added', output_index: 0, item: { ...reason(), summary: [] } });
  state.observe({ type: 'response.output_item.done', output_index: 0, item: reason() });
  const output = [reason(), message, call, reason('r2', 'second-private-cipher')];
  for (let repeat = 0; repeat < 2; repeat += 1) {
    state.observe({ type: 'response.completed', response: { status: 'completed', output } });
  }
  assert.deepEqual(state.outputSnapshot(), output);
  assert.equal(state.snapshot().length, 2);
  const replay: ReasoningReplay = { ...target, protocol: 'responses', output: state.outputSnapshot() };
  const history: ChatMessage[] = [{ role: 'user', content: '检查文件' }, { role: 'assistant', content: '先读取文件',
    reasoningReplay: replay, toolExchange: [{ call: { id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } },
      content: 'export const answer = 42;' }] }];
  assert.deepEqual(responsesInputHistory(history, target), [
    { role: 'user', content: '检查文件' }, ...output,
    { type: 'function_call_output', call_id: 'c1', output: 'export const answer = 42;' },
  ]);
  const copy = state.snapshot();
  copy[0].summary[0].text = '被调用方修改';
  assert.equal(state.snapshot()[0].summary[0].text, '公开摘要');
});

test('同ID索引迁移、缺失索引与最终位置快照去重', () => {
  const state = new ResponsesThinkingReplay();
  state.observe({ type: 'response.output_item.added', item: reason() });
  state.observe({ type: 'response.output_item.done', output_index: 3,
    item: { type: 'reasoning', id: 'r1', summary: [], status: 'completed' } });
  assert.equal(state.snapshot().length, 1);
  assert.equal(state.snapshot()[0].encrypted_content, 'synthetic-private-cipher');
  state.observe({ type: 'response.completed', response: { output: [reason()] } });
  assert.deepEqual(state.snapshot(), [{ ...reason(), status: 'completed' }]);
});

test('畸形/无关事件不能成为回放，失败或未完成快照不覆盖成功数据', () => {
  const state = new ResponsesThinkingReplay();
  for (const item of [undefined, null, [], 'raw', { type: 'reasoning', encrypted_content: 123 },
    { type: 'function_call', call_id: 1 }, { type: 'message', role: 'user', content: [] }]) {
    state.observe({ type: 'response.output_item.done', item });
  }
  assert.deepEqual(state.outputSnapshot(), []);
  state.observe({ type: 'response.output_item.done', item: reason() });
  for (const status of ['incomplete', 'failed', 'cancelled']) {
    state.observe({ type: 'response.completed', response: { status, output: [reason('bad')] } });
  }
  state.observe({ type: 'response.failed', response: { output: [reason('bad')] } });
  assert.equal(state.snapshot()[0].id, 'r1');
  state.observe({ type: 'response.output_item.done', output_index: 1,
    item: { type: 'reasoning', id: 'safe', summary: [null, {}, { type: 'summary_text', text: 1 }],
      secret: 'never-copy', status: 'unsafe' } });
  assert.deepEqual(state.snapshot()[1], { type: 'reasoning', id: 'safe', summary: [] });
});

test('供应商/模型/协议精确隔离，旧回放与多工具文本仍可正常转换', () => {
  const replay: ReasoningReplay = { ...target, protocol: 'responses', items: [reason() as never] };
  const input: ChatMessage[] = [{ role: 'assistant', content: '先读两个文件', reasoningReplay: replay,
    toolExchange: ['a', 'b'].map(id => ({ call: { id, name: 'read_file', arguments: { path: id } }, content: id })) }];
  const converted = responsesInputHistory(input, target);
  assert.deepEqual(converted.map(item => item.type ?? item.role),
    ['reasoning', 'assistant', 'function_call', 'function_call', 'function_call_output', 'function_call_output']);
  for (const changed of [{ ...target, providerId: 'other' }, { ...target, model: 'other' }, undefined]) {
    assert.ok(!responsesInputHistory(input, changed).some(item => item.type === 'reasoning'));
    assert.equal(matchingReplay(replay, changed, 'responses'), undefined);
  }
  assert.equal(matchingReplay(replay, target, 'openai'), undefined);
  assert.equal(reasoningReplayCount(replay, { ...target, protocol: 'responses' }), 1);
  assert.equal(reasoningReplayCount(replay, { ...target, protocol: 'anthropic' }), 0);
  assert.deepEqual(responsesInputHistory([{ role: 'assistant', content: '' }], target), []);
});

test('回放不匹配必须明确失败，数量和字节上限防止无限保留', () => {
  assert.throws(() => responsesInputHistory([{ role: 'assistant', content: '',
    reasoningReplay: { ...target, protocol: 'responses', output: [call as never] } }], target),
  /REASONING_REPLAY_MISMATCH/);
  const count = new ResponsesThinkingReplay();
  assert.throws(() => {
    for (let index = 0; index < 129; index += 1) {
      count.observe({ type: 'response.output_item.done', output_index: index, item: reason(String(index)) });
    }
  }, /STREAM_REASONING_REPLAY_TOO_LARGE/);
  assert.throws(() => new ResponsesThinkingReplay().observe({ type: 'response.output_item.done',
    item: reason('huge', 'x'.repeat(4_194_305)) }), /STREAM_REASONING_REPLAY_TOO_LARGE/);
});
