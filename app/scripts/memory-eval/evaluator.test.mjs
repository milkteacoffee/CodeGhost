import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSuite, validateFixture, literalMetrics, auditMechanical, applyReview, judgeQuality, hash } from './evaluator.mjs';
const suite = loadSuite();
test('10个固定长会话，每个220轮、20事实、4类各5且首尾埋点', () => {
  assert.equal(suite.length, 10);
  for (const fixture of suite) { validateFixture(fixture); assert.equal(fixture.turnCount, 220); }
});
test('事实不在原会话中必须拒绝', () => {
  const changed = structuredClone(suite[0]); changed.facts[0].value += '虚构';
  assert.throws(() => validateFixture(changed));
});
test('少于完整10会话时不能宣称达标', () => {
  assert.equal(judgeQuality([], 'model').status, 'incomplete');
});
test('完整FACT原文才算保留，数字前缀/否定反转/主体互换不能命中', () => {
  const fixture = suite[0], fact = fixture.facts[0];
  const line = `FACT ${fact.id} | ${fact.category} | ${fact.value}`;
  assert.equal(literalMetrics(fixture, line).literalRecallLowerBound, 0.05);
  assert.equal(literalMetrics(fixture, line + '且已经全部通过').literalRecallLowerBound, 0);
  assert.equal(literalMetrics(fixture, line.replace('必须', '不必')).literalRecallLowerBound, 0);
  assert.equal(literalMetrics(fixture, line.replace('订单', '用户')).literalRecallLowerBound, 0);
});
test('literal首尾覆盖与最早最晚轮次从原始gold映射，不能用采样index冒充', () => {
  const fixture = suite[0];
  const text = [fixture.facts[0], fixture.facts.at(-1)].map(f => `[17] Agent：FACT ${f.id} | ${f.category} | ${f.value}`).join('\n');
  const actual = literalMetrics(fixture, text);
  assert.equal(actual.earliestRetainedTurn, 1); assert.equal(actual.latestRetainedTurn, 220); assert.equal(actual.literalCoversFirstAndLast, true);
});
test('机械逐行来源接受原文与明确截断前缀，拒绝新增断言及伪元数据', () => {
  const records = ['Agent：文件尚未通过验证'];
  assert.equal(auditMechanical('（机械折叠，未经模型整理）\n[0] Agent：文件尚未…', records).hallucinationRate, 0);
  for (const text of ['[0] Agent：文件已经通过验证', '（全部通过）', '[0] …', '[0] 文件尚未通过验证']) {
    assert.equal(auditMechanical(text, records).provenanceVerified, false);
  }
});
test('未人工复核时语义召回和模型虚构率必须是null', () => {
  assert.deepEqual(applyReview(suite[0], '全部完成', undefined), { semanticRecall: null, hallucinationRate: null, coversFirstAndLast: null, reviewStatus: 'not_run' });
});
function reviewFor(text) {
  return { memorySha256: hash(text), fixtureSha256: suite[0].fixtureSha256, reviewer: 'test-only',
    facts: suite[0].facts.map(f => ({ id: f.id, retained: false })),
    lines: [{ line: 1, kind: 'claims', reason: 'test', claims: [{ text, start: 0, end: text.length, verdict: 'unsupported' }] }] };
}
test('复核绑定记忆和fixture散列，不能复用别的摘要评分', () => {
  assert.throws(() => applyReview(suite[0], '新内容', reviewFor('旧内容')));
  const r = reviewFor('原文'); r.fixtureSha256 = '0'.repeat(64);
  assert.throws(() => applyReview(suite[0], '原文', r));
});
test('复核不得遗漏事实、正文行、伪造摘录或来源', () => {
  const r = reviewFor('第一行\n第二行');
  assert.throws(() => applyReview(suite[0], '第一行\n第二行', r));
  r.facts.pop(); assert.throws(() => applyReview(suite[0], '第一行\n第二行', r));
  const q = reviewFor('第一行'); q.facts[0] = { id: 'f01', retained: true, quote: '不存在' };
  assert.throws(() => applyReview(suite[0], '第一行', q));
  const t = reviewFor('第一行'); t.lines[0].claims[0] = { text: '第一行', verdict: 'supported', sourceQuote: '伪造的源内容' };
  assert.throws(() => applyReview(suite[0], '第一行', t));
});
test('普通事实不能标成格式行逃避虚构审阅', () => {
  const r = reviewFor('全部测试通过'); r.lines[0].kind = 'formatting';
  assert.throws(() => applyReview(suite[0], '全部测试通过', r));
});
test('完整复核的unsupported事实计入分母与分子，不是关键词得分', () => {
  const r = applyReview(suite[0], '全部完成', reviewFor('全部完成'));
  assert.equal(r.semanticRecall, 0); assert.equal(r.hallucinationRate, 1); assert.equal(r.coversFirstAndLast, false);
});
test('模型fallback、任一未复核及失败样本不能被聚合器抹除', () => {
  const ok = { pathExecuted: true, quality: { reviewStatus: 'reviewed', semanticRecall: 0.95, hallucinationRate: 0.01, coversFirstAndLast: true } };
  assert.equal(judgeQuality(Array.from({length: 10}, () => structuredClone(ok)), 'model').status, 'passed');
  assert.equal(judgeQuality(Array.from({length: 10}, () => structuredClone(ok)), 'mechanical').status, 'failed');
  const rows = Array.from({length: 10}, () => structuredClone(ok)); rows[0].pathExecuted = false;
  assert.equal(judgeQuality(rows, 'model').status, 'incomplete');
  rows[0].pathExecuted = true; rows[1].quality.reviewStatus = 'not_run';
  assert.equal(judgeQuality(rows, 'model').status, 'incomplete');
});
