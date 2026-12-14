import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const categories = ['goal_decision', 'file_path', 'verification', 'unresolved'];
export const hash = value => createHash('sha256').update(value).digest('hex');
export function loadSuite(directory = new URL('./fixtures/', import.meta.url)) {
  const files = readdirSync(directory).filter(name => name.endsWith('.json')).sort();
  assert.equal(files.length, 10, '评估必须固定为10个会话，不允许丢弃失败样本');
  return files.map(name => {
    const url = new URL(name, directory), bytes = readFileSync(url);
    const fixture = JSON.parse(bytes);
    validateFixture(fixture);
    return { ...fixture, fixturePath: fileURLToPath(url), fixtureSha256: hash(bytes) };
  });
}
export function validateFixture(fixture) {
  assert.equal(fixture.schema, 'codeghost.memory-eval.fixture.v1');
  assert.equal(fixture.synthetic, true);
  assert.ok(fixture.turnCount >= 210);
  assert.equal(fixture.messages.length, fixture.turnCount * 2);
  assert.equal(fixture.facts.length, 20);
  assert.equal(new Set(fixture.facts.map(f => f.id)).size, 20);
  for (const category of categories) assert.equal(fixture.facts.filter(f => f.category === category).length, 5);
  for (let turn = 1; turn <= fixture.turnCount; turn++) {
    const pair = fixture.messages.slice((turn - 1) * 2, turn * 2);
    assert.deepEqual(pair.map(m => [m.t, m.turn]), [['user', turn], ['agent', turn]]);
    assert.ok(pair.every(m => typeof m.text === 'string' && m.text.length > 0));
  }
  for (const fact of fixture.facts) {
    assert.match(fact.id, /^f(?:0[1-9]|1[0-9]|20)$/);
    assert.ok(categories.includes(fact.category) && typeof fact.value === 'string' && fact.value.trim());
    assert.ok(!/[\n|]/.test(fact.value));
    const record = `FACT ${fact.id} | ${fact.category} | ${fact.value}`;
    assert.equal(fixture.messages[(fact.turn - 1) * 2 + 1].text, record);
    assert.equal(fixture.messages.filter(m => m.text === record).length, 1);
  }
  assert.equal(Math.min(...fixture.facts.map(f => f.turn)), 1);
  assert.equal(Math.max(...fixture.facts.map(f => f.turn)), fixture.turnCount);
}

// 严格完整记录匹配，只是可重复的保留率下界；不是语义召回率或模型事实性证明。
export function literalMetrics(fixture, memory) {
  const lines = memory.split(/\r?\n/).map(line => line.replace(/^(?:\[\d+\]\s*)?(?:Agent：)?/, '').trim());
  const retained = fixture.facts.filter(f => lines.includes(`FACT ${f.id} | ${f.category} | ${f.value}`));
  return { retainedIds: retained.map(f => f.id), literalRecallLowerBound: retained.length / 20,
    earliestRetainedTurn: retained.length ? Math.min(...retained.map(f => f.turn)) : null,
    latestRetainedTurn: retained.length ? Math.max(...retained.map(f => f.turn)) : null,
    literalCoversFirstAndLast: retained.some(f => f.turn === 1) && retained.some(f => f.turn === fixture.turnCount) };
}

function auditEvidenceSelection(lines, records) {
  const marker = '…[中间内容省略]…';
  const unknown = [];
  let previousIndex = -1;
  let excerpted = 0;
  const payload = lines.slice(2);
  for (const line of payload) {
    const match = line.match(/^\[(\d+)\] (.*)$/);
    const index = match ? Number(match[1]) : -1;
    if (!match || index <= previousIndex || index >= records.length) { unknown.push(line); continue; }
    previousIndex = index;
    const source = records[index];
    const body = match[2];
    if (body === source) continue;
    const contentChars = body.length - marker.length;
    const prefixChars = Math.ceil(contentChars / 2);
    const suffixChars = contentChars - prefixChars;
    const expected = source.slice(0, prefixChars) + marker + (suffixChars > 0 ? source.slice(-suffixChars) : '');
    if (contentChars <= 0 || body.length >= source.length || body !== expected) unknown.push(line);
    else excerpted++;
  }
  const note = `（压缩取样v2：原始 ${records.length} 条，保留 ${payload.length} 条，整项省略 ${records.length - payload.length} 条，`
    + `保留项中首尾摘录 ${excerpted} 条；按关键类别优先、时间均匀补位，依原序号排列。`
    + '类型不代表可信或已完成；被省略的记录或中间内容不能视为不存在或已处理。）';
  if (lines[0] !== '（机械折叠，未经模型整理）' || lines[1] !== note) unknown.push(lines[1] ?? '缺少取样报告');
  return { provenanceVerified: unknown.length === 0, unknownLines: unknown, excerptedRecords: excerpted,
    hallucinationRate: unknown.length === 0 && excerpted === 0 ? 0 : null };
}

export function auditMechanical(memory, records) {
  const metadata = /^（原始 \d+ 条，已均匀采样 \d+ 条；被省略的记录不能视为不存在或已处理。）$/;
  const lines = memory.split(/\r?\n/).filter(line => line.trim());
  if (lines.some(line => line.startsWith('（压缩取样v2：'))) return auditEvidenceSelection(lines, records);
  const unknown = lines.filter(line => {
    if (line === '（机械折叠，未经模型整理）' || metadata.test(line)) return false;
    const match = line.match(/^\[\d+\] (.*)$/);
    if (!match) return true;
    const body = match[1];
    return !records.some(record => body === record || (body.endsWith('…') && body.length > 1 && record.startsWith(body.slice(0, -1))));
  });
  return { provenanceVerified: unknown.length === 0, unknownLines: unknown,
    // 仅无旧记忆、零生成的这条路径可据完整逐行来源证明0%，不推广到模型路径。
    hallucinationRate: unknown.length === 0 ? 0 : null };
}

// 人工语义复核必须绑定实际记忆散列，覆盖全部正文行及全部20事实；证据摘录必须出现在记忆中。
// 支持性判断仍是人工意见，而不是模型自己评价自己。没有review时保持null，绝不以零替代未知。
export function applyReview(fixture, memory, review) {
  if (!review) return { semanticRecall: null, hallucinationRate: null, coversFirstAndLast: null, reviewStatus: 'not_run' };
  assert.equal(review.memorySha256, hash(memory));
  assert.equal(review.fixtureSha256, fixture.fixtureSha256);
  assert.ok(typeof review.reviewer === 'string' && review.reviewer.trim());
  assert.equal(review.facts.length, 20);
  assert.deepEqual([...review.facts.map(f => f.id)].sort(), fixture.facts.map(f => f.id).sort());
  const memoryLines = memory.split(/\r?\n/);
  const factIds = new Set(fixture.facts.map(f => f.id));
  for (const fact of review.facts) {
    assert.equal(typeof fact.retained, 'boolean');
    if (!fact.retained) continue;
    const gold = fixture.facts.find(f => f.id === fact.id);
    assert.ok(Number.isInteger(fact.line) && fact.line > 0);
    assert.ok(typeof fact.quote === 'string' && fact.quote.trim() && memoryLines[fact.line - 1]?.includes(fact.quote));
    assert.equal(fact.sourceTurn, gold.turn);
    assert.equal(fact.sourceQuote, gold.value);
    assert.ok(typeof fact.reason === 'string' && fact.reason.trim());
    assert.ok(review.lines.find(row => row.line === fact.line)?.claims?.some(claim =>
      claim.verdict === 'supported' && claim.factId === fact.id && claim.text.includes(fact.quote)
      && claim.sourceQuote.includes(gold.value)), '保留事实必须绑定本行支持断言及对应gold来源');
  }
  const nonempty = memory.split(/\r?\n/).flatMap((line, index) => line.trim() ? [index + 1] : []);
  assert.deepEqual(review.lines.map(row => row.line), nonempty, '逐行复核不得漏行、重排或重复');
  let claims = 0, unsupported = 0;
  for (const row of review.lines) {
    assert.ok(['claims', 'formatting'].includes(row.kind));
    assert.ok(typeof row.reason === 'string' && row.reason.trim());
    const lineText = memoryLines[row.line - 1];
    if (row.kind === 'formatting') { assert.match(lineText, /^\s*(?:[-=*]+|```[A-Za-z0-9_-]*)\s*$/); continue; }
    assert.ok(Array.isArray(row.claims) && row.claims.length > 0);
    let cursor = 0;
    for (const claim of row.claims) {
      assert.ok(['supported', 'unsupported'].includes(claim.verdict));
      assert.equal(claim.start, cursor, '断言区间必须连续覆盖整行');
      assert.ok(Number.isInteger(claim.end) && claim.end > claim.start && claim.end <= lineText.length);
      assert.equal(claim.text, lineText.slice(claim.start, claim.end));
      cursor = claim.end;
      if (claim.verdict === 'supported') {
        assert.ok(Number.isInteger(claim.sourceMessageIndex) && claim.sourceMessageIndex >= 0);
        assert.ok(typeof claim.sourceQuote === 'string' && claim.sourceQuote.trim()
          && fixture.messages[claim.sourceMessageIndex]?.text.includes(claim.sourceQuote));
        if (claim.factId !== undefined) {
          assert.ok(factIds.has(claim.factId));
          const gold = fixture.facts.find(f => f.id === claim.factId);
          assert.equal(claim.sourceMessageIndex, (gold.turn - 1) * 2 + 1);
          assert.ok(claim.sourceQuote.includes(gold.value));
        }
      }
      claims++; unsupported += Number(claim.verdict === 'unsupported');
    }
    assert.equal(cursor, lineText.length, '正文不能通过遗漏区间逃避审阅');
  }
  assert.ok(claims > 0);
  const retained = fixture.facts.filter(f => review.facts.find(r => r.id === f.id).retained);
  return { semanticRecall: retained.length / 20, hallucinationRate: unsupported / claims,
    unsupportedClaims: unsupported, totalClaims: claims, reviewer: review.reviewer, reviewEvidence: review,
    earliestRetainedTurn: retained.length ? Math.min(...retained.map(f => f.turn)) : null,
    latestRetainedTurn: retained.length ? Math.max(...retained.map(f => f.turn)) : null,
    coversFirstAndLast: retained.some(f => f.turn === 1) && retained.some(f => f.turn === fixture.turnCount), reviewStatus: 'reviewed' };
}

export function judgeQuality(rows, mode) {
  const recallTarget = mode === 'mechanical' ? 0.7 : 0.9;
  const hallucinationTarget = mode === 'mechanical' ? 0 : 0.02;
  const complete = rows.length === 10 && rows.every(r => !r.error && r.pathExecuted && r.quality.reviewStatus === 'reviewed');
  return { status: complete ? (rows.every(r => r.quality.semanticRecall >= recallTarget && r.quality.hallucinationRate <= hallucinationTarget && r.quality.coversFirstAndLast) ? 'passed' : 'failed') : 'incomplete',
    recallTarget, hallucinationTarget, requiredFixtures: 10, executedFixtures: rows.filter(r => r.pathExecuted).length,
    reviewedFixtures: rows.filter(r => r.quality.reviewStatus === 'reviewed').length };
}
