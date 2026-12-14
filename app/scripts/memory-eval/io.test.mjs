import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readConnection, safeJson, writeEvidence } from './io.mjs';
import { applyReview, loadSuite, hash } from './evaluator.mjs';
test('合法单行先结算再关闭，不触发close误拒绝', async () => {
  const stream = new PassThrough(), p = readConnection(stream); stream.end('{"providerId":"test"}\n');
  assert.deepEqual(await p, { providerId: 'test' });
});
test('EOF、错误JSON和超时保持稳定错误码', async () => {
  for (const [input, expected] of [['', 'CONNECTION_INPUT_CLOSED'], ['not-json\n', 'CONNECTION_INPUT_INVALID']]) {
    const stream = new PassThrough(), p = readConnection(stream); stream.end(input);
    await assert.rejects(p, { message: expected });
  }
  const stream = new PassThrough(); await assert.rejects(readConnection(stream, 10), { message: 'CONNECTION_INPUT_TIMEOUT' }); stream.destroy();
});
test('凭据或其JSON转义形式在写文件前拒绝', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'CodeGhost-eval-io-')), file = path.join(dir, 'refused.json');
  for (const key of ['test-secret-value', 'test-\"\\value']) {
    assert.throws(() => writeEvidence(file, { memory: key }, [key]), /SECRET_IN_OUTPUT_REFUSED/);
    assert.equal(existsSync(file), false);
  }
  writeEvidence(path.join(dir, 'ok.json'), { memory: 'safe' }, ['not-present']);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'ok.json'))).memory, 'safe');
  assert.throws(() => safeJson({ x: 'hidden-key' }, ['hidden-key']), /SECRET_IN_OUTPUT_REFUSED/);
});
const fixture = loadSuite()[0];
const base = text => ({ memorySha256: hash(text), fixtureSha256: fixture.fixtureSha256, reviewer: 'test-only',
  facts: fixture.facts.map(f => ({ id: f.id, retained: false })),
  lines: [{ line: 1, kind: 'claims', reason: 'test', claims: [{ text, start: 0, end: text.length, verdict: 'unsupported' }] }] });
test('虚构标题不能按格式逃过逐行复核', () => {
  const text = '# 全部测试已经通过', r = base(text); r.lines[0].kind = 'formatting';
  assert.throws(() => applyReview(fixture, text, r));
});
test('本行无关摘录不能证明20个事实全部召回', () => {
  const text = '全部完成', r = base(text);
  r.facts = fixture.facts.map(f => ({ id: f.id, retained: true, line: 1, quote: text, sourceTurn: f.turn, sourceQuote: f.value, reason: 'test' }));
  assert.throws(() => applyReview(fixture, text, r));
});
test('断言必须覆盖本行完整连续区间', () => {
  for (const patch of [{ start: 1 }, { end: 1 }, { text: '无关内容' }]) {
    const r = base('全部完成'); Object.assign(r.lines[0].claims[0], patch);
    assert.throws(() => applyReview(fixture, '全部完成', r));
  }
});
test('真实摘录绑定精确来源消息和事实轮次', () => {
  const f = fixture.facts[0], text = f.value, r = base(text);
  r.facts[0] = { id: f.id, retained: true, line: 1, quote: text, sourceTurn: f.turn, sourceQuote: f.value, reason: 'verbatim' };
  r.lines[0].claims[0] = { text, start: 0, end: text.length, verdict: 'supported', factId: f.id, sourceMessageIndex: (f.turn - 1) * 2 + 1, sourceQuote: f.value };
  assert.equal(applyReview(fixture, text, r).semanticRecall, 0.05);
  r.lines[0].claims[0].sourceMessageIndex = 0; assert.throws(() => applyReview(fixture, text, r));
});
