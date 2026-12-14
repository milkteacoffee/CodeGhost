import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { loadSuite, hash, applyReview, judgeQuality, literalMetrics, auditMechanical } from './evaluator.mjs';
import { writeEvidence } from './io.mjs';

// 只读原结果并重新评分；不导入应用网络/凭据模块，也不调用模型。
export function reviewResults(inputPath, reviewPath, output) {
  const originalBytes = readFileSync(inputPath), original = JSON.parse(originalBytes);
  const reviewBytes = readFileSync(reviewPath), review = JSON.parse(reviewBytes);
  assert.equal(original.schema, 'codeghost.memory-eval.report.v2');
  assert.equal(review.schema, 'codeghost.memory-eval.review.v1');
  assert.equal(review.inputReportSha256, hash(originalBytes));
  const suite = loadSuite();
  assert.equal(original.fixtureCount, 10); assert.equal(original.factsPerFixture, 20);
  assert.equal(original.synthetic, true);
  const modes = original.mode === 'both' ? ['mechanical', 'model'] : [original.mode];
  assert.ok(modes.every(mode => ['mechanical', 'model'].includes(mode)));
  assert.deepEqual(Object.keys(original.modes).sort(), modes.slice().sort());
  const required = [...['sessionMemory.ts', 'sessionCompressionEvidence.ts', 'compactionSampling.ts', 'providerConfig.ts', 'chat.ts', 'usageAccounting.ts'].map(n => new URL('../../src/api/' + n, import.meta.url)),
    ...['run-eval.mjs', 'evaluator.mjs', 'probe-evaluation.mjs', 'io.mjs', 'probes.json'].map(n => new URL('./' + n, import.meta.url)),
    ...suite.map(f => new URL('./fixtures/' + f.id + '.json', import.meta.url))];
  assert.deepEqual(Object.keys(original.sourceHashes).sort(), required.map(u => u.href).sort());
  const sourceUnchangedNow = required.every(url => hash(readFileSync(url)) === original.sourceHashes[url.href]);
  assert.equal(original.probesSha256, hash(readFileSync(new URL('./probes.json', import.meta.url))));
  const result = { schema: 'codeghost.memory-eval.reviewed.v1', inputReportSha256: hash(originalBytes), reviewSha256: hash(reviewBytes),
    sourceCommit: original.sourceCommit, sourceUnchangedAtRun: original.sourceUnchanged === true, sourceUnchangedNow,
    ...(original.probeExecution ? { probeExecution: original.probeExecution, probeMetric: original.probeMetric,
      probeLimit: original.probeLimit, probeJobs: original.probeJobs, probeResults: original.probeResults } : {}),
    reviewEvidence: review, modelRequestsThisRun: 0, modes: {}, rowFiles: {},
    scope: '离线重算，不补造执行证据；支持性与完整性结论属于明确署名复核者的语义判断，不是自动真值证明。',
    executionPassed: false, qualityPassed: false };
  const expectedFiles = [];
  for (const mode of modes) {
    const oldRows = original.modes[mode].rows;
    assert.deepEqual(oldRows.map(r => r.fixtureId), suite.map(f => f.id));
    const rows = [];
    for (const [index, fixture] of suite.entries()) {
      const old = oldRows[index], name = `${mode}-${fixture.id}.json`; expectedFiles.push(name);
      const bytes = readFileSync(path.join(path.dirname(inputPath), name));
      assert.equal(hash(bytes), original.rowFiles[name]);
      assert.ok(isDeepStrictEqual(JSON.parse(bytes), old));
      assert.equal(old.fixtureSha256, fixture.fixtureSha256);
      if (old.pathExecuted) {
        assert.ok(!old.error && typeof old.memory === 'string' && old.memory.length > 0 && old.memory.length <= 6000);
        assert.equal(old.memorySha256, hash(old.memory)); assert.equal(old.memoryChars, old.memory.length);
        assert.deepEqual(old.literal, literalMetrics(fixture, old.memory));
        if (mode === 'mechanical') {
          assert.equal(old.degraded, true); assert.equal(old.usage.length, 0); assert.ok(old.statuses.includes('fallback'));
          const records = fixture.messages.map(m => `${m.t === 'agent' ? 'Agent' : '用户'}：${m.text}`);
          assert.deepEqual(old.provenance, auditMechanical(old.memory, records));
          assert.equal(old.provenance.provenanceVerified, true);
        } else {
          assert.equal(old.degraded, false); assert.equal(old.usage.length, 1); assert.ok(old.statuses.includes('completed'));
          assert.equal(old.usage[0].providerId, original.route.providerId); assert.equal(old.usage[0].model, original.route.model);
        }
      }
      const quality = applyReview(fixture, old.memory ?? '', review.modes?.[mode]?.[fixture.id]);
      rows.push({ ...old, quality });
    }
    result.modes[mode] = { rows, quality: judgeQuality(rows, mode) };
  }
  assert.deepEqual(Object.keys(original.rowFiles).sort(), expectedFiles.sort());
  result.executionPassed = original.executionPassed === true && result.sourceUnchangedAtRun && sourceUnchangedNow
    && Object.values(result.modes).every(m => m.rows.length === 10 && m.rows.every(r => r.pathExecuted && !r.error));
  result.qualityPassed = result.executionPassed && modes.length === 2 && modes.every(mode => result.modes[mode].quality.status === 'passed');
  assert.ok(!existsSync(output), 'EVIDENCE_EXISTS'); mkdirSync(output, { recursive: true });
  for (const mode of modes) for (const row of result.modes[mode].rows) {
    const name = `${mode}-${row.fixtureId}.json`; writeEvidence(path.join(output, name), row); result.rowFiles[name] = hash(readFileSync(path.join(output, name)));
  }
  writeEvidence(path.join(output, 'report.json'), result);
  assert.equal(hash(readFileSync(inputPath)), hash(originalBytes));
  return result;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), values = {};
  for (let i = 0; i < args.length; i += 2) { assert.ok(['--input', '--review', '--output'].includes(args[i]) && args[i + 1] && !(args[i] in values)); values[args[i]] = path.resolve(args[i + 1]); }
  assert.ok(values['--input'] && values['--review'] && values['--output']);
  const result = reviewResults(values['--input'], values['--review'], values['--output']);
  console.log(JSON.stringify({ executionPassed: result.executionPassed, qualityPassed: result.qualityPassed, modelRequestsThisRun: 0 }));
  process.exitCode = !result.executionPassed ? 1 : result.qualityPassed ? 0 : 2;
}
