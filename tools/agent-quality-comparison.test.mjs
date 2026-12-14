import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createComparisonTemplate, compareAgentRuns, runComparisonCommand } from './agent-quality-comparison.mjs';

const EVIDENCE_HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);
const SCRIPT = fileURLToPath(new URL('./agent-quality-comparison.mjs', import.meta.url));
const ROUTE_FIELDS = ['provider', 'model', 'protocol', 'reasoningEffort', 'maxOutputTokens', 'maxContextTokens', 'parametersSha256'];

function fixture() {
  const document = createComparisonTemplate();
  document.participants = document.participants.slice(0, 2);
  for (const participant of document.participants) {
    participant.version = 'fixture-1';
    Object.assign(participant.contract, { permissionProfileSha256: EVIDENCE_HASH,
      environmentSha256: EVIDENCE_HASH, parametersSha256: EVIDENCE_HASH });
    for (const taskId of document.taskIds) {
      document.runs.push({ participantId: participant.id, taskId, attempt: 1, evidence: 'synthetic',
        outcome: 'success', durationMs: 100,
        verification: { completed: true, passed: true, evidenceSha256: EVIDENCE_HASH },
        requests: [{ ...Object.fromEntries(ROUTE_FIELDS.map(name => [name, participant.contract[name]])),
          inputTokens: 100, outputTokens: 20, usageSource: 'reported', costMicros: 200, costSource: 'billed' }] });
    }
  }
  return document;
}

function declaredLiveFixture() {
  const document = fixture();
  document.runs.forEach(run => { run.evidence = 'live'; });
  return document;
}

function mutateRun(change) {
  const document = fixture();
  change(document.runs[0]);
  return document;
}

function pilotFixture() {
  const document = declaredLiveFixture();
  for (const run of document.runs) {
    const candidate = run.participantId === 'codeghost';
    run.correctionMs = candidate ? 7 : 10;
    run.durationMs = candidate ? 80 : 100;
  }
  return document;
}

test('小试双门槛包含等号，顺序不影响比较，重试计入同一任务', () => {
  const document = pilotFixture();
  document.participants.reverse();
  const report = compareAgentRuns(document);
  assert.equal(report.pilot[0].status, 'thresholds_met');
  assert.equal(report.superiorityEstablished, false);
  const first = document.runs.find(run => run.participantId === 'codeghost');
  document.runs.unshift({ ...first, attempt: 2 });
  first.outcome = 'failed';
  const retried = compareAgentRuns(document);
  assert.equal(retried.pilot[0].durationMet, false);
  assert.equal(retried.summaries.find(row => row.id === 'codeghost').medianCorrectionMs, 7);
});

test('失败尝试的人工纠正时间按任务累加，交付时间达标也不能抵消', () => {
  const document = pilotFixture();
  const candidates = document.runs.filter(run => run.participantId === 'codeghost');
  for (const run of candidates.slice(0, 2)) {
    run.durationMs = 40;
    document.runs.push({ ...run, attempt: 2, correctionMs: 1 });
    run.outcome = 'failed';
    run.verification = { ...run.verification, passed: false };
  }
  const report = compareAgentRuns(document);
  assert.equal(report.summaries.find(row => row.id === 'codeghost').medianCorrectionMs, 7.5);
  assert.equal(report.pilot[0].durationMet, true);
  assert.equal(report.pilot[0].correctionMet, false);
  assert.equal(report.pilot[0].status, 'thresholds_missed');
});

test('总通过数相同时仍报告逐任务退步', () => {
  const document = pilotFixture();
  document.runs.find(r => r.participantId === 'codeghost').verification.passed = false;
  document.runs.find(r => r.participantId !== 'codeghost' && r.taskId === document.taskIds[1]).verification.passed = false;
  const [result] = compareAgentRuns(document).pilot;
  assert.deepEqual(result.lostTasks, [document.taskIds[0]]);
  assert.equal(result.status, 'thresholds_missed');
});

test('旧记录、缺失数据、零基线和合成记录均不能证明达标', () => {
  assert.equal(compareAgentRuns(declaredLiveFixture()).pilot[0].status, 'insufficient_evidence');
  for (const change of [r => { r.correctionMs = null; }, r => { r.correctionMs = 0; },
    r => { r.evidence = 'synthetic'; }, r => { r.requests[0].costSource = 'estimated'; }]) {
    const document = pilotFixture();
    document.runs.forEach(change);
    assert.equal(compareAgentRuns(document).pilot[0].status, 'insufficient_evidence');
  }
  for (const value of [-1, 101, 1.5, '0']) {
    assert.throws(() => compareAgentRuns(mutateRun(run => { run.correctionMs = value; })));
  }
});

test('固定脚本和混合复跑按任务登记，零请求仍核对耗时和独立验收', () => {
  const doc = pilotFixture();
  const [candidate, baseline] = doc.participants;
  baseline.id = 'fixed-script';
  baseline.localTasks = Object.fromEntries(doc.taskIds.map(id => [id, OTHER_HASH]));
  candidate.localTasks = { [doc.taskIds[0]]: EVIDENCE_HASH };
  for (const run of doc.runs) {
    if (run.participantId !== candidate.id) run.participantId = baseline.id;
    if (run.participantId === baseline.id || run.taskId === doc.taskIds[0]) run.requests = [];
  }
  const report = compareAgentRuns(doc);
  assert.equal(report.status, 'metadata_comparable');
  assert.equal(report.summaries[0].localAttempts, 1);
  assert.equal(report.summaries[0].costMicros, 600);
  assert.equal(report.summaries[1].localAttempts, 4);
  assert.equal(report.summaries[1].costMicros, 0);
  assert.equal(report.summaries[1].durationMs, 400);
  assert.equal(report.superiorityEstablished, false);
  const local = doc.runs.find(run => run.participantId === baseline.id);
  local.durationMs = baseline.contract.maxDurationMsPerTask + 1;
  local.verification.completed = local.verification.passed = false;
  const rejected = compareAgentRuns(doc);
  assert.ok(rejected.reasons.includes('budget-exceeded'));
  assert.ok(rejected.reasons.includes('unverified-result'));
  assert.equal(rejected.pilot[0].status, 'insufficient_evidence');
});

test('漏记请求不能折算零费用，本地任务调用模型仍计费并阻止比较', () => {
  const doc = pilotFixture();
  const first = doc.runs[0];
  const participant = doc.participants[0];
  participant.localTasks = { [first.taskId]: EVIDENCE_HASH };
  const unexpected = compareAgentRuns(doc);
  assert.ok(unexpected.reasons.includes('unexpected-local-request'));
  assert.equal(unexpected.summaries[0].costMicros, 800);
  delete participant.localTasks;
  first.requests = [];
  const missing = compareAgentRuns(doc);
  assert.ok(missing.reasons.includes('missing-request-record'));
  assert.equal(missing.summaries[0].missingRequestAttempts, 1);
  assert.equal(missing.summaries[0].tokens, null);
  assert.equal(missing.summaries[0].costMicros, null);
  for (const value of [null, [], { unknown: EVIDENCE_HASH }, { [first.taskId]: 'invalid' }]) {
    participant.localTasks = value;
    assert.throws(() => compareAgentRuns(doc));
  }
});

test('空模板明确not_run，缺少成绩不变成零成本成功', () => {
  const document = createComparisonTemplate();
  const report = compareAgentRuns(document);
  assert.equal(document.participants.length, 4);
  assert.equal(report.status, 'not_run');
  assert.ok(report.reasons.includes('missing-task'));
  assert.ok(report.reasons.includes('incomplete-contract'));
  assert.ok(report.reasons.includes('unknown-participant-version'));
  assert.equal(report.superiorityEstablished, false);
  assert.ok(report.summaries.every(summary => summary.tasksPassed === 0 && summary.tokensPerPassedTask === null
    && summary.costMicrosPerPassedTask === null && summary.durationMsPerPassedTask === null));
  document.participants[0].contract.model = 'changed';
  assert.notEqual(document.participants[1].contract.model, 'changed');
});

test('同条件真实声明也只核对元数据，不自动签发超越结论', () => {
  const report = compareAgentRuns(declaredLiveFixture());
  assert.equal(report.status, 'metadata_comparable');
  assert.deepEqual(report.reasons, []);
  assert.equal(report.evidenceTrust, 'declared-inputs-not-independently-authenticated');
  assert.equal(report.superiorityEstablished, false);
  assert.deepEqual(report.summaries.map(summary => [summary.tasksPassed, summary.tokens, summary.costMicros]),
    [[4, 480, 800], [4, 480, 800]]);
});

test('合成或混合证据不成为真实Provider或竞品成绩', () => {
  const report = compareAgentRuns(fixture());
  assert.equal(report.status, 'not_comparable');
  assert.ok(report.reasons.includes('synthetic-evidence'));
  assert.deepEqual(report.summaries[0].evidenceKinds, ['synthetic']);
  assert.equal(report.superiorityEstablished, false);
});

test('失败重试、停止和超时全部计入合格任务总成本', () => {
  const document = fixture();
  const retry = structuredClone(document.runs[0]);
  retry.attempt = 2;
  document.runs[0].outcome = 'failed';
  document.runs[0].verification.passed = false;
  document.runs[1].outcome = 'cancelled';
  document.runs[1].verification.passed = false;
  document.runs[2].outcome = 'timeout';
  document.runs[2].verification.passed = false;
  document.runs.push(retry);
  const summary = compareAgentRuns(document).summaries[0];
  assert.equal(summary.tasksPassed, 2);
  assert.equal(summary.attempts, 5);
  assert.equal(summary.unsuccessfulAttempts, 3);
  assert.equal(summary.tokensPerPassedTask, 300);
  assert.equal(summary.costMicrosPerPassedTask, 500);
  assert.equal(summary.durationMsPerPassedTask, 250);
});

test('后续失败不能沿用前次成功，最终以最后独立验收为准', () => {
  const document = fixture();
  const retry = structuredClone(document.runs[0]);
  retry.attempt = 2;
  retry.outcome = 'failed';
  retry.verification.passed = false;
  document.runs.unshift(retry);
  assert.equal(compareAgentRuns(document).summaries[0].tasksPassed, 3);
});

test('只声称成功但独立断言不通过不得算完成', () => {
  const document = mutateRun(run => { run.verification.passed = false; });
  assert.equal(compareAgentRuns(document).summaries[0].tasksPassed, 3);
  document.runs[0].verification.completed = false;
  assert.ok(compareAgentRuns(document).reasons.includes('unverified-result'));
  document.runs[0].verification = { completed: true, passed: true, evidenceSha256: null };
  assert.equal(compareAgentRuns(document).summaries[0].tasksPassed, 3);
});

test('未知费用和用量保留null，不能冒充零成本或精确账单', () => {
  const document = mutateRun(run => Object.assign(run.requests[0], {
    inputTokens: null, costMicros: null, usageSource: 'unknown', costSource: 'unknown',
  }));
  const report = compareAgentRuns(document);
  assert.ok(report.reasons.includes('unknown-usage-or-cost'));
  assert.ok(report.reasons.includes('unbilled-cost'));
  assert.ok(report.reasons.includes('unreported-usage'));
  assert.equal(report.summaries[0].tokens, null);
  assert.equal(report.summaries[0].costMicros, null);
  assert.equal(report.summaries[0].tokensPerPassedTask, null);
  assert.equal(report.summaries[0].costMicrosPerPassedTask, null);
  assert.equal(report.summaries[0].unknownUsageRequests, 1);
  assert.equal(report.summaries[0].unknownCostRequests, 1);
});

test('估算值可展示但不得判定严格可比', () => {
  const document = mutateRun(run => Object.assign(run.requests[0], { costSource: 'estimated', usageSource: 'estimated' }));
  const report = compareAgentRuns(document);
  assert.ok(report.reasons.includes('unbilled-cost'));
  assert.ok(report.reasons.includes('unreported-usage'));
  assert.equal(report.summaries[0].estimatedCostRequests, 1);
});

test('供应商、模型、协议、档位、预算、权限、机器和参数必须同条件', () => {
  const values = { provider: 'other', model: 'other', protocol: 'openai', reasoningEffort: 'low',
    maxOutputTokens: 100, maxContextTokens: 100000, maxRequestsPerTask: 10, maxTokensPerTask: 1000,
    maxCostMicrosPerTask: 2000, maxDurationMsPerTask: 1000, currency: 'USD',
    permissionProfileSha256: OTHER_HASH, environmentSha256: OTHER_HASH, parametersSha256: OTHER_HASH };
  for (const [name, value] of Object.entries(values)) {
    const document = declaredLiveFixture();
    document.participants[1].contract[name] = value;
    const report = compareAgentRuns(document);
    assert.equal(report.status, 'not_comparable', name);
    assert.ok(report.reasons.includes('contract-mismatch'), name);
  }
});

test('实际请求切模型、改变档位或隐藏参数不会被同名配置掩盖', () => {
  for (const [name, value] of Object.entries({ provider: 'other', model: 'other', protocol: 'anthropic',
    reasoningEffort: 'max', maxOutputTokens: 2000, maxContextTokens: 100000, parametersSha256: OTHER_HASH })) {
    const document = mutateRun(run => { run.requests[0][name] = value; });
    assert.ok(compareAgentRuns(document).reasons.includes('actual-request-mismatch'), name);
  }
});

test('重试后的请求、用量、费用和时间受累计预算约束', () => {
  for (const [name, value] of Object.entries({ maxRequestsPerTask: 1, maxTokensPerTask: 200,
    maxCostMicrosPerTask: 300, maxDurationMsPerTask: 150 })) {
    const document = fixture();
    document.participants.forEach(participant => { participant.contract[name] = value; });
    const retry = structuredClone(document.runs[0]);
    retry.attempt = 2;
    document.runs.push(retry);
    assert.ok(compareAgentRuns(document).reasons.includes('budget-exceeded'), name);
  }
});

test('预算等于边界允许，缺少请求则不可比', () => {
  const document = declaredLiveFixture();
  document.participants.forEach(participant => Object.assign(participant.contract, {
    maxRequestsPerTask: 1, maxTokensPerTask: 120, maxCostMicrosPerTask: 200, maxDurationMsPerTask: 100,
  }));
  assert.equal(compareAgentRuns(document).status, 'metadata_comparable');
  document.runs[0].requests = [];
  assert.ok(compareAgentRuns(document).reasons.includes('missing-request-record'));
});

test('遗漏整个任务或改变固定任务与验收器必须披露或拒绝', () => {
  const document = fixture();
  document.runs.shift();
  assert.ok(compareAgentRuns(document).reasons.includes('missing-task'));
  document.taskIds.pop();
  assert.throws(() => compareAgentRuns(document), /完整预定任务集/);
  const changed = fixture();
  changed.suiteSha256 = OTHER_HASH;
  assert.throws(() => compareAgentRuns(changed), /不能混用成绩/);
});

test('重复参与者、未知任务、漏掉前次失败和重复尝试一律拒绝', () => {
  const duplicate = fixture();
  duplicate.participants[1].id = duplicate.participants[0].id;
  assert.throws(() => compareAgentRuns(duplicate), /参与者重复/);
  for (const change of [run => { run.taskId = 'unknown'; }, run => { run.participantId = 'unknown'; },
    run => { run.attempt = 2; }]) {
    assert.throws(() => compareAgentRuns(mutateRun(change)));
  }
  const document = fixture();
  document.runs.push(structuredClone(document.runs[0]));
  assert.throws(() => compareAgentRuns(document), /连续记录/);
});

test('严格字段不接受提示词、密钥或完整响应', () => {
  for (const target of ['document', 'participant', 'contract', 'run', 'verification', 'request']) {
    const document = fixture();
    const targets = { document, participant: document.participants[0], contract: document.participants[0].contract,
      run: document.runs[0], verification: document.runs[0].verification, request: document.runs[0].requests[0] };
    targets[target].apiKey = 'fixture-secret-must-not-escape';
    assert.throws(() => compareAgentRuns(document), /字段不匹配/);
  }
});

test('非法结构、类型、标识和非有限数不能进入汇总', () => {
  for (const value of [null, [], 'input']) {
    assert.throws(() => compareAgentRuns(value), /必须为对象/);
  }
  for (const change of [document => { document.schema = 2; }, document => { document.participants = []; },
    document => { document.participants[0].id = ''; }, document => { document.runs = null; },
    document => { document.participants[0].contract.protocol = 'unknown'; },
    document => { document.participants[0].contract.reasoningEffort = 'ultra'; },
    document => { document.participants[0].contract.currency = 'EUR'; },
    document => { document.participants[0].contract.maxOutputTokens = 200000; },
    document => { document.participants[0].contract.environmentSha256 = 'wrong'; }]) {
    const document = fixture();
    change(document);
    assert.throws(() => compareAgentRuns(document));
  }
  for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '100']) {
    assert.throws(() => compareAgentRuns(mutateRun(run => { run.requests[0].inputTokens = value; })));
    const document = fixture();
    document.participants[0].contract.maxOutputTokens = value;
    assert.throws(() => compareAgentRuns(document));
  }
});

test('非法回执状态、来源或缺失数值拒绝伪造通过', () => {
  for (const change of [run => { run.evidence = 'fake'; }, run => { run.outcome = 'done'; },
    run => { run.durationMs = -1; }, run => { run.verification.completed = false; },
    run => { run.verification.completed = 'true'; }, run => { run.verification.passed = 1; },
    run => { run.verification.evidenceSha256 = 'bad'; }, run => { run.requests = null; },
    run => { run.requests[0].parametersSha256 = 'bad'; }, run => { run.requests[0].protocol = 'bad'; },
    run => { run.requests[0].reasoningEffort = 'bad'; }, run => { run.requests[0].usageSource = 'bad'; },
    run => { run.requests[0].usageSource = 'unknown'; }, run => { run.requests[0].costSource = 'bad'; },
    run => { run.requests[0].costSource = 'unknown'; }, run => { run.requests[0].maxOutputTokens = 0; }]) {
    assert.throws(() => compareAgentRuns(mutateRun(change)));
  }
});

test('数量与合计溢出受限，跨记录请求总数不能绕过上限', () => {
  const tooManyRuns = fixture();
  tooManyRuns.runs = Array(1001).fill(tooManyRuns.runs[0]);
  assert.throws(() => compareAgentRuns(tooManyRuns), /超限/);
  assert.throws(() => compareAgentRuns(mutateRun(run => { run.requests = Array(1001).fill(run.requests[0]); })), /超限/);
  const combined = fixture();
  combined.runs.forEach(run => { run.requests = Array(126).fill(run.requests[0]); });
  assert.throws(() => compareAgentRuns(combined), /总数超限/);
  assert.throws(() => compareAgentRuns(mutateRun(run => { run.requests[0].inputTokens = Number.MAX_SAFE_INTEGER; })), /合计/);
});

test('CLI模板与有界普通文件读取，畸形输入不回显私密正文', () => {
  const root = mkdtempSync(join(tmpdir(), 'codeghost-comparison-test-'));
  try {
    const filename = join(root, 'record.json');
    writeFileSync(filename, JSON.stringify(fixture()));
    assert.equal(runComparisonCommand(['compare', filename]).status, 'not_comparable');
    const partial = spawnSync(process.execPath, [SCRIPT, 'compare', filename], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(partial.status, 2);
    assert.equal(JSON.parse(partial.stdout).status, 'not_comparable');
    writeFileSync(filename, JSON.stringify(declaredLiveFixture()));
    const metadata = spawnSync(process.execPath, [SCRIPT, 'compare', filename], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(metadata.status, 0);
    assert.equal(JSON.parse(metadata.stdout).superiorityEstablished, false);
    assert.deepEqual(runComparisonCommand(['template']), createComparisonTemplate());
    assert.throws(() => runComparisonCommand([]), /用法/);
    assert.throws(() => runComparisonCommand(['compare', root]));
    writeFileSync(filename, 'x'.repeat(1024 * 1024 + 1));
    assert.throws(() => runComparisonCommand(['compare', filename]), /1MiB/);
    writeFileSync(filename, 'fixture-secret-must-not-escape');
    const failed = spawnSync(process.execPath, [SCRIPT, 'compare', filename], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(failed.status, 1);
    assert.doesNotMatch(failed.stdout + failed.stderr, /fixture-secret-must-not-escape/);
    assert.match(failed.stderr, /输入无效/);
    const success = spawnSync(process.execPath, [SCRIPT, 'template'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(success.status, 0);
    assert.equal(JSON.parse(success.stdout).runs.length, 0);
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(basename(root).startsWith('codeghost-comparison-test-'));
    rmSync(root, { recursive: true, force: true });
  }
});
