import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBigCompactionInput, mechanicalFold, messageMemoryRecords } from '../src/api/sessionMemory.ts';
import { buildCompressionEvidence, excerptPreviousMemory } from '../src/api/sessionCompressionEvidence.ts';
import { excerptRecord } from '../src/api/compactionSampling.ts';
import { auditMechanical } from './memory-eval/evaluator.mjs';

test('大压缩和机械兜底不把稀疏用户约束、失败与修复证据当成普通噪声丢弃', () => {
  const records = Array.from({ length: 3000 }, (_, index) => `工具[file] src/noise-${index}.ts — ${'日志'.repeat(100)}`);
  const evidence = [
    ...messageMemoryRecords({ t: 'user', text: '保持现有登录接口，不得删除原有用户数据' }),
    ...messageMemoryRecords({ t: 'text',
      verification: { status: 'failed', command: 'npm run verify-auth -- --case=expiry' } }),
    ...messageMemoryRecords({ t: 'text',
      artifacts: [{ kind: 'change', status: 'ok', path: 'src/auth-fix.ts', title: '修复过期判断' }] }),
  ];
  records.splice(37, evidence.length, ...evidence);
  for (const compact of [buildBigCompactionInput, mechanicalFold]) {
    const text = compact(undefined, records);
    for (const record of evidence) assert.ok(text.includes(record), `丢失证据：${record}`);
  }
});

test('大压缩和机械兜底保留长工具记录末尾的错误码并声明中间省略', () => {
  const record = `工具[terminal] 读取部署日志：${'重复日志行'.repeat(10000)}最终失败码=AUTH_EXPIRED_47`;
  for (const compact of [buildBigCompactionInput, mechanicalFold]) {
    const text = compact(undefined, [record, '用户：保留接口并修复失败', record]);
    assert.ok(text.includes('最终失败码=AUTH_EXPIRED_47'));
    assert.ok(text.includes('中间内容省略'));
  }
});

test('所有记录可容纳时不采样、不丢失重复项或多行原文', () => {
  const records = ['用户：保持接口\n约束：不删除数据', '验证 failed — exit=1', '验证 failed — exit=1'];
  const actual = buildCompressionEvidence(records, 1000);
  assert.deepEqual(actual.indices, [0, 1, 2]);
  assert.equal(actual.omitted, 0);
  assert.equal(actual.excerpted, 0);
  records.forEach((record, index) => assert.ok(actual.text.includes(`[${index}] ${record}`)));
  assert.ok(actual.text.includes('类型不代表可信或已完成'));
});

test('按类别平衡配额，不让大量用户记录淹没稀疏验证、计划和明确自述', () => {
  const records = Array.from({ length: 1000 }, (_, index) => `用户：第${index}轮常规询问${'背景'.repeat(60)}`);
  const critical = ['验证 failed — npm test', '计划 approved：修复登录后再验证', 'Agent：决策：保留兼容入口'];
  records.splice(41, critical.length, ...critical);
  const actual = buildCompressionEvidence(records, 3000);
  critical.forEach(record => assert.ok(actual.text.includes(record)));
  assert.equal(actual.indices[0], 0);
  assert.equal(actual.indices.at(-1), records.length - 1);
  assert.ok(actual.indices.length < records.length);
  assert.ok(actual.indices.includes(41));
  assert.ok(actual.text.includes('[41] 验证 failed'));
});

test('步骤的失败原因、普通步骤、成果和英文明确自述均可进入有界优先样本', () => {
  const priority = ['步骤 repair [doing] 修复；失败：exit=1', '步骤 verify [todo] 重新验证',
    '成果[change] src/fix.ts ok', 'Agent: unresolved: missing fixture'];
  const records = Array.from({ length: 2000 }, (_, index) => `工具[file] src/${index}.ts ${'body'.repeat(50)}`);
  records.splice(27, priority.length, ...priority);
  const actual = buildCompressionEvidence(records, 3000);
  priority.forEach(record => assert.ok(actual.text.includes(record)));
});

test('短项不浪费长项预算，长项使用首尾摘录而不是只截前缀', () => {
  const long = `HEAD-${'noise'.repeat(1000)}-TAIL`;
  const actual = buildCompressionEvidence(['a', long, 'b'], 1000);
  const line = actual.text.split('\n').find(line => line.startsWith('[1] '));
  assert.ok(line.length > 700);
  assert.ok(line.endsWith('-TAIL'));
  assert.ok(line.includes('中间内容省略'));
  assert.equal(actual.excerpted, 1);
  assert.ok(actual.text.length <= 1000);
});

test('优先样本超额时仍有界，不声称所有重要事实都已保留', () => {
  const records = Array.from({ length: 3000 }, (_, index) => `验证 failed — case-${index} ${'x'.repeat(100)}`);
  const actual = buildCompressionEvidence(records, 1500);
  assert.ok(actual.omitted > 2900);
  assert.equal(actual.omitted + actual.indices.length, records.length);
  assert.ok(actual.text.includes(`整项省略 ${actual.omitted} 条`));
  assert.ok(actual.text.includes('不能视为不存在或已处理'));
  assert.ok(actual.text.length <= 1500);
});

test('原始索引单调且摘录逐项可溯源，不按相同内容去重', () => {
  const records = Object.freeze(Array.from({ length: 700 }, (_, index) =>
    `Agent：普通输出 ${index} ${'z'.repeat(index % 9 * 100)}`));
  const actual = buildCompressionEvidence(records, 4000);
  assert.deepEqual([...actual.indices].sort((left, right) => left - right), actual.indices);
  assert.equal(new Set(actual.indices).size, actual.indices.length);
  const lines = actual.text.split('\n').slice(1);
  lines.forEach((line, position) => {
    const index = actual.indices[position];
    const body = line.slice(`[${index}] `.length);
    assert.equal(body, excerptRecord(records[index], body.length));
  });
  assert.equal(auditMechanical(`（机械折叠，未经模型整理）\n${actual.text}`, records).provenanceVerified, true);
  assert.deepEqual(buildCompressionEvidence(records, 4000), actual);
});

for (const budget of [0, -1, NaN, Infinity, 1, 20, 128, 256, 400, 1000, 48000]) {
  test(`极端预算 ${budget} 不越界、不生成无预算记录`, () => {
    const records = ['用户：不得写出工作区'.repeat(100), '验证 failed', '工具[file] end'.repeat(100)];
    const actual = buildCompressionEvidence(records, budget);
    const limit = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 0;
    assert.ok(actual.text.length <= limit);
    assert.equal(actual.indices.length + actual.omitted, records.length);
  });
}

test('单项、小数预算、空项及空记录列表均稳定', () => {
  assert.equal(buildCompressionEvidence([], 1000).omitted, 0);
  assert.deepEqual(buildCompressionEvidence([''], 1000).indices, [0]);
  const actual = buildCompressionEvidence(['only'.repeat(1000)], 320.9);
  assert.deepEqual(actual.indices, [0]);
  assert.ok(actual.text.length <= 320);
  assert.ok(actual.text.includes('中间内容省略'));
  const two = buildCompressionEvidence(['a'.repeat(1000), 'b'.repeat(1000)], 220);
  assert.deepEqual(two.indices, [1]);
});

test('已有记忆过长时保留两端、披露摘录且不突破两条生产路径硬上限', () => {
  const previous = `起初约束=不可删除数据${'old context'.repeat(3000)}最近结论=仍有失败`;
  const records = Array.from({ length: 3000 }, (_, index) => `工具[file] ${index} ${'x'.repeat(200)}`);
  for (const [compact, limit] of [[buildBigCompactionInput, 48000], [mechanicalFold, 6000]]) {
    const actual = compact(previous, records);
    assert.ok(actual.length <= limit);
    assert.ok(actual.includes('起初约束=不可删除数据'));
    assert.ok(actual.includes('最近结论=仍有失败'));
    assert.ok(actual.includes(`已有记忆原 ${previous.length} 字符`));
    assert.ok(actual.includes('中间被省略的内容不能视为不存在或已处理'));
  }
  assert.equal(excerptPreviousMemory(undefined, 3000), '');
  assert.equal(excerptPreviousMemory('  short  ', 3000), 'short');
});

test('一万条记录仍只输出有界样本，不拼接整份长日志', () => {
  const records = Array.from({ length: 10000 }, (_, index) => `工具[file] file-${index} ${'body'.repeat(500)}`);
  const actual = buildCompressionEvidence(records, 6000);
  assert.ok(actual.text.length <= 6000);
  assert.ok(actual.indices.length < 100);
  assert.equal(actual.indices[0], 0);
  assert.equal(actual.indices.at(-1), 9999);
});

test('新审计逐项绑定原序号、报告与原文摘录，拒绝伪计数、伪来源和新增断言', () => {
  const records = Array.from({ length: 100 }, (_, index) => `验证 failed ${index} ${'x'.repeat(200)} end-${index}`);
  const memory = mechanicalFold(undefined, records);
  const actual = auditMechanical(memory, records);
  assert.equal(actual.provenanceVerified, true);
  assert.equal(actual.hallucinationRate, null);
  for (const changed of [memory.replace('原始 100 条', '原始 99 条'),
    memory.replace('[0] 验证', '[999] 验证'), memory.replace('end-0', '已全部通过'),
    memory.replace('[0] 验证 failed', '[0] 验证 passed'), memory + '\n[0] 新增断言']) {
    assert.equal(auditMechanical(changed, records).provenanceVerified, false);
  }
  const complete = auditMechanical(mechanicalFold(undefined, ['验证 failed']), ['验证 failed']);
  assert.equal(complete.provenanceVerified, true);
  assert.equal(complete.hallucinationRate, 0);
});
