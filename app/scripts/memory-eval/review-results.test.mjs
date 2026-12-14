import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSuite, hash, literalMetrics, auditMechanical, applyReview } from './evaluator.mjs';
import { reviewResults } from './review-results.mjs';
const suite = loadSuite();
function setup(patch = r => r) {
  const dir = mkdtempSync(path.join(tmpdir(), 'CodeGhost-eval-review-'));
  const files = [...['sessionMemory.ts', 'sessionCompressionEvidence.ts', 'compactionSampling.ts', 'providerConfig.ts', 'chat.ts', 'usageAccounting.ts'].map(n => new URL('../../src/api/' + n, import.meta.url)),
    ...['run-eval.mjs', 'evaluator.mjs', 'probe-evaluation.mjs', 'io.mjs', 'probes.json'].map(n => new URL('./' + n, import.meta.url)),
    ...suite.map(f => new URL('./fixtures/' + f.id + '.json', import.meta.url))];
  const report = { schema: 'codeghost.memory-eval.report.v2', mode: 'mechanical', sourceCommit: 'test-only',
    synthetic: true, fixtureCount: 10, factsPerFixture: 20, sourceUnchanged: true, executionPassed: true, qualityPassed: true,
    probeExecution: 'failed', probeMetric: 'exact_match_only', probeLimit: 1, probeJobs: [],
    probeResults: { planned: 0, attempted: 0, exactMatchRate: null, error: 'PROBE_EXECUTION_FAILED' },
    sourceHashes: Object.fromEntries(files.map(url => [url.href, hash(readFileSync(url))])),
    probesSha256: hash(readFileSync(new URL('./probes.json', import.meta.url))), rowFiles: {}, modes: { mechanical: { rows: [] } } };
  for (const f of suite) {
    const records = f.messages.map(m => `${m.t === 'agent' ? 'Agent' : '用户'}：${m.text}`), memory = '[0] ' + records[0];
    const row = { fixtureId: f.id, fixtureSha256: f.fixtureSha256, pathExecuted: true, memory, memorySha256: hash(memory), memoryChars: memory.length,
      degraded: true, usage: [], statuses: ['fallback'], literal: literalMetrics(f, memory), provenance: auditMechanical(memory, records), quality: applyReview(f, memory, undefined) };
    report.modes.mechanical.rows.push(row); const name = 'mechanical-' + f.id + '.json';
    writeFileSync(path.join(dir, name), JSON.stringify(row)); report.rowFiles[name] = hash(readFileSync(path.join(dir, name)));
  }
  patch(report);
  const input = path.join(dir, 'report.json'), review = path.join(dir, 'review.json'), output = path.join(dir, 'reviewed');
  writeFileSync(input, JSON.stringify(report));
  writeFileSync(review, JSON.stringify({ schema: 'codeghost.memory-eval.review.v1', inputReportSha256: hash(readFileSync(input)), modes: {} }));
  return { dir, input, review, output };
}
test('离线重算零网络且不修改原证据，原qualityPassed不可信', () => {
  const x = setup(), before = hash(readFileSync(x.input)), fetch = globalThis.fetch;
  globalThis.fetch = () => { throw Error('NETWORK_FORBIDDEN'); };
  try { const r = reviewResults(x.input, x.review, x.output);
    assert.equal(r.modelRequestsThisRun, 0); assert.equal(r.executionPassed, true); assert.equal(r.qualityPassed, false);
    assert.equal(r.probeExecution, 'failed'); assert.equal(r.probeResults.error, 'PROBE_EXECUTION_FAILED');
    assert.equal(hash(readFileSync(x.input)), before);
  } finally { globalThis.fetch = fetch; }
});
test('源散列变化时执行与质量都不能通过', () => {
  const x = setup(r => { r.sourceHashes[Object.keys(r.sourceHashes)[0]] = '0'.repeat(64); });
  const r = reviewResults(x.input, x.review, x.output);
  assert.equal(r.sourceUnchangedNow, false); assert.equal(r.executionPassed, false); assert.equal(r.qualityPassed, false);
});
test('缺少所需源身份、重复/缺失fixture和额外row不能通过', () => {
  for (const patch of [r => { delete r.sourceHashes[Object.keys(r.sourceHashes)[0]]; },
    r => { r.modes.mechanical.rows[0] = r.modes.mechanical.rows[1]; }, r => { r.rowFiles['extra.json'] = 'x'; }]) {
    const x = setup(patch); assert.throws(() => reviewResults(x.input, x.review, x.output));
  }
});
test('样本被篡改与旧review被套用必须拒绝', () => {
  const a = setup(); writeFileSync(path.join(a.dir, 'mechanical-01-refactor.json'), '{}');
  assert.throws(() => reviewResults(a.input, a.review, a.output));
  const b = setup(); writeFileSync(b.review, JSON.stringify({ schema: 'codeghost.memory-eval.review.v1', inputReportSha256: 'bad', modes: {} }));
  assert.throws(() => reviewResults(b.input, b.review, b.output));
});
