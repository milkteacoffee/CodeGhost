import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { judgeQuality, loadSuite } from './evaluator.mjs';
import { classifyProbeAnswer, executeProbeBatch, recordProbeFailure, scoreProbeResults, selectProbeJobs } from './probe-evaluation.mjs';

const suite = loadSuite();
const probes = (await import('./probes.json', { with: { type: 'json' } })).default.probes;
const fixture = suite[0];
const probe = probes[0];
const runEval = fileURLToPath(new URL('./run-eval.mjs', import.meta.url));

test('固定探针仅严格匹配完整事实值，明确未知和其他回答分开计数且不保存回答正文', () => {
  const exact = classifyProbeAnswer(fixture, probe, fixture.facts[0].value);
  const unknown = classifyProbeAnswer(fixture, probe, '未知');
  const incorrect = classifyProbeAnswer(fixture, probe, `${fixture.facts[0].value} 已全部完成`);
  const whitespaceMismatch = classifyProbeAnswer(fixture, probe, ` ${fixture.facts[0].value}`);
  assert.equal(exact.outcome, 'exact_match');
  assert.equal(unknown.outcome, 'unknown');
  assert.equal(incorrect.outcome, 'incorrect');
  assert.equal(whitespaceMismatch.outcome, 'incorrect');
  assert.equal(JSON.stringify([exact, unknown, incorrect, whitespaceMismatch]).includes(fixture.facts[0].value), false);
  assert.deepEqual(scoreProbeResults([exact, unknown, incorrect]), {
    attempted: 3, evaluated: 3, exactMatches: 1, unknown: 1, incorrect: 1, failed: 0, exactMatchRate: 1 / 3,
  });
});

test('轮询分配在请求上限内均匀覆盖 fixture，且拒绝越界上限', () => {
  const jobs = selectProbeJobs(suite, probes, 27);
  assert.equal(jobs.length, 27);
  const counts = new Map(suite.map(item => [item.id, 0]));
  for (const job of jobs) counts.set(job.fixtureId, counts.get(job.fixtureId) + 1);
  assert.deepEqual([...counts.values()], [3, 3, 3, 3, 3, 3, 3, 2, 2, 2]);
  assert.throws(() => selectProbeJobs(suite, probes, 0), /INVALID_PROBE_LIMIT/);
  assert.throws(() => selectProbeJobs(suite, probes, 201), /INVALID_PROBE_LIMIT/);
});

test('注入回答器只收到压缩记忆和固定问题，按序执行且聚合不进入质量复核', async () => {
  const jobs = [{ fixtureId: fixture.id, probe }];
  const memories = new Map([[fixture.id, `compressed ${fixture.id}`]]);
  const calls = [];
  const batch = await executeProbeBatch([fixture], memories, jobs, async input => {
    calls.push(input);
    return fixture.facts[0].value;
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ['fixtureId', 'memory', 'probe', 'question']);
  assert.equal(calls[0].memory, memories.get(fixture.id));
  assert.equal(calls[0].question, probe.question);
  assert.equal(batch.exactMatches, 1);
  assert.equal(batch.perFixture[fixture.id].exactMatchRate, 1);
  assert.equal(batch.perFixture[fixture.id].results[0].outcome, 'exact_match');
});

test('缺少压缩记忆的题目留在计划数但不计为请求或错误', async () => {
  const jobs = [
    { fixtureId: fixture.id, probe },
    { fixtureId: suite[1].id, probe: probes[1] },
  ];
  const memories = new Map([[fixture.id, 'compressed memory']]);
  const batch = await executeProbeBatch(suite.slice(0, 2), memories, jobs, async () => fixture.facts[0].value);
  assert.equal(batch.planned, 2);
  assert.equal(batch.attempted, 1);
  assert.equal(batch.notAttempted, 1);
  assert.equal(batch.failed, 0);
  assert.equal(batch.perFixture[suite[1].id].notAttempted, 1);
});

test('探针失败记录仅改探针状态，不改变压缩执行或人工质量结论', () => {
  const rows = [{ pathExecuted: true, error: undefined, quality: { reviewStatus: 'not_run' } }];
  const before = judgeQuality(rows, 'model');
  const report = { executionPassed: true, qualityPassed: true, probeExecution: 'pending', probeResults: null };
  recordProbeFailure(report, [fixture], [{ fixtureId: fixture.id, probe }]);
  assert.deepEqual(judgeQuality(rows, 'model'), before);
  assert.equal(report.executionPassed, true);
  assert.equal(report.qualityPassed, true);
  assert.equal(report.probeExecution, 'failed');
  assert.equal(report.probeResults.notAttempted, 1);
  assert.equal(report.probeResults.error, 'PROBE_EXECUTION_FAILED');
});

test('压缩已触发安全停止时，即使存在先前记忆也不发任何探针请求', async () => {
  const jobs = [probe, probes[1]].map(item => ({ fixtureId: fixture.id, probe: item }));
  const memories = new Map([[fixture.id, 'earlier successful memory']]);
  let calls = 0;
  const batch = await executeProbeBatch([fixture], memories, jobs, async () => {
    calls++;
    return fixture.facts[0].value;
  }, { stopRequests: true });
  assert.equal(calls, 0);
  assert.equal(batch.attempted, 0);
  assert.equal(batch.notAttempted, 2);
  assert.equal(batch.stoppedAfterFailure, true);
  assert.equal(batch.error, 'SKIPPED_AFTER_SECURITY_FAILURE');
});

test('失败或异常回答停止后续请求，未尝试问题不充作错误或未命中', async () => {
  const jobs = [probe, probes[1]].map(item => ({ fixtureId: fixture.id, probe: item }));
  const memories = new Map([[fixture.id, 'compressed memory']]);
  let calls = 0;
  const batch = await executeProbeBatch([fixture], memories, jobs, async () => {
    calls += 1;
    throw new Error('synthetic responder failure');
  });
  assert.equal(calls, 1);
  assert.equal(batch.stoppedAfterFailure, true);
  assert.equal(batch.failed, 1);
  assert.equal(batch.notAttempted, 1);
  assert.equal(batch.incorrect, 0);
  assert.equal(batch.exactMatchRate, null);
  assert.equal(JSON.stringify(batch).includes('synthetic responder failure'), false);
});

test('CLI 默认不启用探针，启用时必须显式限额、模型模式和 stdin 连接', () => {
  const cases = [
    [['--probes'], 'PROBE_LIMIT_REQUIRED'],
    [['--probes', '--probe-limit', '0', '--mode', 'model', '--stdin-connection'], 'INVALID_PROBE_LIMIT'],
    [['--probes', '--probe-limit', '201', '--mode', 'model', '--stdin-connection'], 'INVALID_PROBE_LIMIT'],
    [['--probes', '--probe-limit', '1.5', '--mode', 'model', '--stdin-connection'], 'INVALID_PROBE_LIMIT'],
    [['--probes', '--probe-limit', '1e2', '--mode', 'model', '--stdin-connection'], 'INVALID_PROBE_LIMIT'],
    [['--probes', '--probe-limit', '-1', '--mode', 'model', '--stdin-connection'], 'INVALID_PROBE_LIMIT'],
    [['--probes', '--probe-limit', '1', '--mode', 'both', '--stdin-connection'], 'PROBES_REQUIRE_MODEL_ONLY'],
    [['--probes', '--probe-limit', '1', '--mode', 'model'], 'PROBES_REQUIRE_MODEL_ONLY'],
  ];
  for (const [args, expected] of cases) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', runEval, ...args], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.ok((result.stderr + result.stdout).includes(expected));
  }
});
