import { applyReference } from './agent-quality-reference.mjs';
import { runFixedTrial } from './agent-quality-fixed.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cases } from '../app/scripts/project-eval.mjs';
import { createComparisonTemplate } from './agent-quality-comparison.mjs';
import { prepareQualityEvidence, captureQualityEvidence, compareQualityEvidence,
  runEvidenceCommand } from './agent-quality-evidence.mjs';

const SCRIPT = fileURLToPath(new URL('./agent-quality-evidence.mjs', import.meta.url));
const HASH = 'a'.repeat(64);
const ROUTE_FIELDS = ['provider', 'model', 'protocol', 'reasoningEffort', 'maxOutputTokens',
  'maxContextTokens', 'parametersSha256'];

function registration() {
  const document = createComparisonTemplate();
  document.participants = document.participants.slice(0, 2);
  for (const participant of document.participants) {
    participant.version = 'synthetic-test-1';
    Object.assign(participant.contract, { permissionProfileSha256: HASH,
      environmentSha256: HASH, parametersSha256: HASH });
  }
  return document;
}

function temporary(testContext) {
  const base = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-quality-evidence-test-'));
  const owned = fs.realpathSync(base);
  testContext.after(() => {
    assert.equal(fs.realpathSync(base), owned);
    assert.ok(path.basename(owned).startsWith('codeghost-quality-evidence-test-'));
    fs.readdirSync(base);
    fs.rmSync(base, { recursive: true });
  });
  return base;
}

function fixture(testContext, rounds = 1) {
  const base = temporary(testContext);
  const root = path.join(base, 'session');
  const document = registration();
  prepareQualityEvidence(document, root, rounds);
  return { base, root, document };
}

function workspace(root, participantId = 'codeghost', round = 1) {
  return path.join(root, 'workspaces', 'round-' + round, participantId);
}

function output(root, participantId = 'codeghost', round = 1) {
  return path.join(root, 'evidence', 'round-' + round, participantId);
}

function recordFor(document, participantId = 'codeghost') {
  const record = structuredClone(document);
  const participant = document.participants.find(item => item.id === participantId);
  record.runs = record.taskIds.map(taskId => ({ participantId, taskId, attempt: 1, evidence: 'synthetic',
    outcome: 'success', durationMs: 100, verification: { completed: false, passed: false, evidenceSha256: null },
    requests: [{ ...Object.fromEntries(ROUTE_FIELDS.map(name => [name, participant.contract[name]])),
      inputTokens: 100, outputTokens: 20, usageSource: 'reported', costMicros: 200, costSource: 'billed' }] }));
  return record;
}

test('预登记锁定本地任务及脚本摘要，采集后保留零请求和独立结果', t => {
  const root = path.join(temporary(t), 'session');
  const document = registration();
  document.participants[0].localTasks = { [document.taskIds[0]]: HASH };
  prepareQualityEvidence(document, root, 1);
  const record = recordFor(document);
  record.runs[0].requests = [];
  const changed = structuredClone(record);
  changed.participants[0].localTasks[document.taskIds[0]] = 'b'.repeat(64);
  assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', changed));
  solve(root, 'codeghost', 1);
  captureQualityEvidence(root, 1, 'codeghost', record);
  const [round] = compareQualityEvidence(root).rounds;
  assert.equal(round.summaries[0].localAttempts, 1);
  assert.equal(round.summaries[0].tasksPassed, 4);
  assert.equal(round.summaries[0].costMicros, 600);
  assert.equal(round.status, 'not_comparable');
});

function writeJson(filename, value) {
  fs.writeFileSync(filename, JSON.stringify(value));
}

function receipt(root) {
  return JSON.parse(fs.readFileSync(path.join(output(root), 'receipt.json'), 'utf8')).receipt;
}

function rewriteReceipt(root, value) {
  const sha256 = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  writeJson(path.join(output(root), 'receipt.json'), { sha256, receipt: value });
}

function solve(root, participantId = 'codeghost', round = 1) {
  for (const item of cases) applyReference(workspace(root, participantId, round), item.id);
}

test('固定脚本实跑保留八次计时，空操作退出零仍不通过独立验收', t => {
  const root = path.join(temporary(t), 'trial');
  const report = runFixedTrial(root);
  assert.equal(report.passed, true);
  assert.deepEqual(report.executions.map(item => item.tasksPassed), [4, 0]);
  for (const item of report.executions) {
    const saved = JSON.parse(fs.readFileSync(path.join(output(root, item.participantId), 'receipt.json'), 'utf8'));
    assert.equal(saved.sha256, item.receiptSha256);
    const participant = saved.receipt.record.participants.find(p => p.id === item.participantId);
    assert.equal(item.attempts.length, 4);
    for (const attempt of item.attempts) {
      assert.equal(attempt.sha256, participant.localTasks[attempt.taskId]);
      assert.equal(attempt.exitCode, 0);
      assert.ok(attempt.durationMs > 0);
    }
  }
  assert.throws(() => runFixedTrial(root), { code: 'EEXIST' });
});

test('预登记必须补齐等价合同，不接受旧成绩或无界轮数', testContext => {
  const base = temporary(testContext);
  assert.throws(() => prepareQualityEvidence(createComparisonTemplate(), path.join(base, 'unknown')), /补齐/);
  const mismatched = registration();
  mismatched.participants[1].contract.model = 'different';
  assert.throws(() => prepareQualityEvidence(mismatched, path.join(base, 'different')), /补齐/);
  assert.throws(() => prepareQualityEvidence(recordFor(registration()), path.join(base, 'old')), /既有成绩/);
  for (const rounds of [0, -1, 1.5, 11, NaN]) {
    assert.throws(() => prepareQualityEvidence(registration(), path.join(base, 'invalid'), rounds), /轮数/);
  }
  assert.equal(prepareQualityEvidence(registration(), path.join(base, 'limit'), 10).rounds, 10);
});

test('参与者目录拒绝穿越、Windows保留名和大小写碰撞', testContext => {
  const base = temporary(testContext);
  for (const id of ['../escape', 'AUX', 'con', 'COM1', 'codeghost.']) {
    const document = registration();
    document.participants[1].id = id;
    assert.throws(() => prepareQualityEvidence(document, path.join(base, 'invalid')), /目录/);
  }
  const document = registration();
  document.participants[1].id = 'CodeGhost';
  assert.throws(() => prepareQualityEvidence(document, path.join(base, 'case')), /大小写/);
});

test('每轮每人获得全新相同项目，准备不执行模型或验收', testContext => {
  const { root, document } = fixture(testContext, 2);
  for (let round = 1; round <= 2; round++) {
    for (const participant of document.participants) {
      for (const item of cases) {
        const directory = path.join(workspace(root, participant.id, round), item.id);
        assert.equal(fs.readFileSync(path.join(directory, 'TASK.md'), 'utf8'), item.task + '\n');
        for (const [name, content] of Object.entries(item.files)) {
          assert.equal(fs.readFileSync(path.join(directory, name), 'utf8'), content);
        }
      }
    }
  }
  assert.throws(() => prepareQualityEvidence(document, root), /EEXIST/);
  const report = compareQualityEvidence(root);
  assert.equal(report.status, 'not_run');
  assert.equal(report.rounds.length, 2);
  assert.equal(report.superiorityEstablished, false);
  assert.equal(report.evidenceTrust, 'local-hash-bound-not-independently-authenticated');
});

test('初始缺陷自动判失败，快照独立且禁止覆盖失败后重新提交', testContext => {
  const { root, document } = fixture(testContext);
  const result = captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  assert.equal(result.tasksPassed, 0);
  assert.equal(result.liveAgentVerified, false);
  assert.ok(!fs.existsSync(path.join(output(root), 'verification')));
  assert.ok(receipt(root).results.every(item => !item.passed));
  assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /EEXIST/);
  const report = compareQualityEvidence(root);
  assert.equal(report.rounds[0].summaries[0].tasksPassed, 0);
  assert.ok(report.rounds[0].reasons.includes('missing-task'));
});

test('参考实现经独立验收通过，但合成记录永远不能冒充真实对照', testContext => {
  const { root, document } = fixture(testContext);
  solve(root);
  const originalEntries = fs.readdirSync(path.join(workspace(root), 'task-service'));
  assert.equal(captureQualityEvidence(root, 1, 'codeghost', recordFor(document)).tasksPassed, 4);
  assert.deepEqual(fs.readdirSync(path.join(workspace(root), 'task-service')), originalEntries);
  assert.ok(receipt(root).results.every(item => item.completed && item.passed && !('diagnostics' in item)));
  const report = compareQualityEvidence(root);
  assert.ok(report.rounds[0].reasons.includes('synthetic-evidence'));
  assert.equal(report.rounds[0].summaries[0].tasksPassed, 4);
  assert.equal(report.superiorityEstablished, false);
});

test('多轮保留单轮退步，汇总按全部任务计时，未采集轮次不折算为零', t => {
  const { root, document } = fixture(t, 2);
  for (const round of [1, 2]) {
    for (const participant of document.participants) {
      solve(root, participant.id, round);
      const record = recordFor(document, participant.id);
      const candidate = participant.id === 'codeghost';
      record.runs.forEach((run, i) => {
        run.evidence = 'live';
        run.durationMs = candidate ? 60 : 200;
        run.correctionMs = candidate ? (round === 1 ? [1, 1, 1, 40] : [2, 2, 10, 10])[i] : 20;
        if (candidate && round === 2 && i === 0) run.outcome = 'failed';
      });
      captureQualityEvidence(root, round, participant.id, record);
    }
    if (round === 1) {
      const pending = compareQualityEvidence(root).aggregate;
      assert.deepEqual(pending.participants[0].missingRounds, [2]);
      assert.equal(pending.participants[0].costMicros, null);
      assert.equal(pending.participants[0].durationMsPerPassedTask, null);
      assert.deepEqual(pending.pilot[0].insufficientRounds, [2]);
      assert.deepEqual(pending.pilot[0].regressions, []);
    }
  }
  const { participants, pilot } = compareQualityEvidence(root).aggregate;
  assert.equal(participants[0].medianCorrectionMs, 2);
  assert.equal(participants[0].durationMsPerPassedTask, 480 / 7);
  assert.equal(participants[0].costMicrosPerPassedTask, 1600 / 7);
  assert.equal(participants[0].unsuccessfulAttempts, 1);
  assert.equal(pilot[0].status, 'thresholds_missed');
  assert.deepEqual(pilot[0].missedRounds, [2]);
  assert.deepEqual(pilot[0].regressions, [{ round: 2, taskIds: [document.taskIds[0]] }]);
});

test('仅模拟live声明覆盖多轮元数据分支，不认证实际模型、账单或领先', testContext => {
  const { root, document } = fixture(testContext, 2);
  for (let round = 1; round <= 2; round++) {
    for (const participant of document.participants) {
      solve(root, participant.id, round);
      const record = recordFor(document, participant.id);
      record.runs.forEach(run => { run.evidence = 'live'; });
      captureQualityEvidence(root, round, participant.id, record);
    }
  }
  const report = compareQualityEvidence(root);
  assert.equal(report.status, 'metadata_comparable');
  assert.ok(report.rounds.every(item => item.status === 'metadata_comparable'));
  assert.equal(report.rounds[0].summaries[0].tokens, 480);
  assert.equal(report.aggregate.participants[0].tokens, 960);
  assert.equal(report.aggregate.participants[0].medianCorrectionMs, null);
  assert.equal(report.aggregate.pilot[0].status, 'insufficient_evidence');
  assert.equal(report.superiorityEstablished, false);
});

test('声明失败、取消或超时不能凭源码通过而算完成，成本均保留', testContext => {
  const { root, document } = fixture(testContext);
  solve(root);
  const record = recordFor(document);
  record.runs.forEach((run, offset) => { run.outcome = ['failed', 'cancelled', 'timeout', 'success'][offset]; });
  record.runs[0].requests.push(structuredClone(record.runs[0].requests[0]));
  captureQualityEvidence(root, 1, 'codeghost', record);
  const summary = compareQualityEvidence(root).rounds[0].summaries[0];
  assert.equal(summary.tasksPassed, 1);
  assert.equal(summary.unsuccessfulAttempts, 3);
  assert.equal(summary.requests, 5);
  assert.equal(summary.tokens, 600);
});

test('提交合同、任务、轮次、参与者和验收标记在任何执行前校验', testContext => {
  const { root, document } = fixture(testContext);
  for (const change of [
    record => { record.participants[0].version = 'different'; },
    record => { record.runs.pop(); },
    record => { record.runs[0].taskId = record.runs[1].taskId; },
    record => { record.runs[0].attempt = 2; },
    record => { record.runs[0].participantId = 'codex'; },
    record => { record.runs[0].verification = { completed: true, passed: true, evidenceSha256: HASH }; },
  ]) {
    const record = recordFor(document);
    change(record);
    assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', record));
    assert.ok(!fs.existsSync(output(root)));
  }
  assert.throws(() => captureQualityEvidence(root, 0, 'codeghost', recordFor(document)), /轮次/);
  assert.throws(() => captureQualityEvidence(root, 2, 'codeghost', recordFor(document)), /轮次/);
  assert.throws(() => captureQualityEvidence(root, 1, '../escape', recordFor(document)), /参与者/);
});

test('实际请求路由和费用来源继续由已有比较器审查，不静默纠正', testContext => {
  const { root, document } = fixture(testContext);
  const record = recordFor(document);
  record.runs[0].requests[0].model = 'different-model';
  record.runs[1].requests[0].costSource = 'estimated';
  captureQualityEvidence(root, 1, 'codeghost', record);
  const reasons = compareQualityEvidence(root).rounds[0].reasons;
  assert.ok(reasons.includes('actual-request-mismatch'));
  assert.ok(reasons.includes('unbilled-cost'));
});

test('任务说明或清单被改写时保留采集失败，不重用成功标记', testContext => {
  for (const file of ['pagination/TASK.md', 'evaluation.json']) {
    const { root, document } = fixture(testContext);
    fs.writeFileSync(path.join(workspace(root), file), '{}');
    assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /修改/);
    assert.equal(receipt(root).captureStatus, 'capture_failed');
    assert.equal(receipt(root).sourceSha256, null);
    assert.ok(compareQualityEvidence(root).rounds[0].reasons.includes('capture-failed'));
    assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /EEXIST/);
  }
});

test('采集后修改原工作区不改变成绩，改写证据快照会被发现', testContext => {
  const { root, document } = fixture(testContext);
  captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  fs.appendFileSync(path.join(workspace(root), 'pagination', 'index.mjs'), '\n');
  assert.doesNotThrow(() => compareQualityEvidence(root));
  fs.appendFileSync(path.join(output(root), 'snapshot', 'pagination', 'index.mjs'), '\n');
  assert.throws(() => compareQualityEvidence(root), /快照散列/);
});

test('回执校验和、预登记身份和完整字段不符会拒绝汇总', testContext => {
  const { root, document } = fixture(testContext);
  captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  const filename = path.join(output(root), 'receipt.json');
  const original = fs.readFileSync(filename, 'utf8');
  const envelope = JSON.parse(original);
  envelope.receipt.results[0].passed = true;
  writeJson(filename, envelope);
  assert.throws(() => compareQualityEvidence(root), /回执校验/);
  for (const change of [
    value => { value.planSha256 = 'b'.repeat(64); },
    value => { value.round = 2; },
    value => { value.participantId = 'codex'; },
    value => { value.extra = true; },
    value => { value.sourceSha256 = 'bad'; },
    value => { value.captureStatus = 'unknown'; },
    value => { value.captureError = 'bad'; },
    value => { value.results.pop(); },
    value => { value.results[0].id = 'pagination'; },
    value => { value.results[0].extra = true; },
    value => { value.results[0].passed = true; value.results[0].completed = false; },
    value => { value.results[0].exitCode = '0'; },
    value => { value.results[0].durationMs = -1; },
    value => { value.results[0].error = 'private-error'; },
  ]) {
    const value = JSON.parse(original).receipt;
    change(value);
    rewriteReceipt(root, value);
    assert.throws(() => compareQualityEvidence(root));
  }
  fs.writeFileSync(filename, original);
  assert.doesNotThrow(() => compareQualityEvidence(root));
});

test('失败回执不能带有效源码或伪装已通过结果', testContext => {
  const { root, document } = fixture(testContext);
  fs.writeFileSync(path.join(workspace(root), 'evaluation.json'), '{}');
  assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)));
  const original = receipt(root);
  for (const change of [
    value => { value.captureError = 'bad'; },
    value => { value.sourceSha256 = HASH; },
    value => { value.results[0].passed = true; },
  ]) {
    const value = structuredClone(original);
    change(value);
    rewriteReceipt(root, value);
    assert.throws(() => compareQualityEvidence(root));
  }
});

test('中断留下的占用目录明确不可比较，不能算未运行后直接覆盖', testContext => {
  const { root, document } = fixture(testContext);
  fs.mkdirSync(output(root));
  const report = compareQualityEvidence(root);
  assert.equal(report.status, 'not_comparable');
  assert.ok(report.rounds[0].reasons.includes('capture-incomplete'));
  assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /EEXIST/);
});

test('普通Git元数据不读入快照，空文件和新增辅助目录可以绑定', testContext => {
  const { root, document } = fixture(testContext);
  fs.mkdirSync(path.join(workspace(root), '.git'));
  fs.writeFileSync(path.join(workspace(root), '.git', 'not-source'), Buffer.alloc(2 * 1024 * 1024));
  fs.mkdirSync(path.join(workspace(root), 'pagination', 'helpers'));
  fs.writeFileSync(path.join(workspace(root), 'pagination', 'helpers', 'empty.mjs'), '');
  captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  assert.ok(!fs.existsSync(path.join(output(root), 'snapshot', '.git')));
  assert.ok(fs.existsSync(path.join(output(root), 'snapshot', 'pagination', 'helpers', 'empty.mjs')));
  assert.doesNotThrow(() => compareQualityEvidence(root));
});

test('禁止凭据文件、目录链接和硬链接进入采集快照', testContext => {
  for (const kind of ['.env', '.env.test', '.npmrc', '.NPMRC', 'junction', 'hardlink']) {
    const { root, base, document } = fixture(testContext);
    if (kind === 'junction') {
      const target = path.join(base, 'outside');
      fs.mkdirSync(target);
      fs.symlinkSync(target, path.join(workspace(root), '.git'), 'junction');
    } else if (kind === 'hardlink') {
      fs.linkSync(path.join(workspace(root), 'pagination', 'index.mjs'), path.join(base, 'linked.mjs'));
    } else fs.writeFileSync(path.join(workspace(root), kind), 'fake-fixture-no-credentials');
    assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /链接|凭据/);
    assert.equal(receipt(root).captureStatus, 'capture_failed');
  }
});

test('单文件、总字节、目录项和深度上限均失败关闭并保留记录', testContext => {
  for (const kind of ['file', 'total', 'count', 'depth']) {
    const { root, document } = fixture(testContext);
    const directory = path.join(workspace(root), 'pagination');
    if (kind === 'file') fs.writeFileSync(path.join(directory, 'large'), Buffer.alloc(1024 * 1024 + 1));
    if (kind === 'total') {
      for (let index = 0; index < 5; index++) {
        fs.writeFileSync(path.join(directory, 'large-' + index), Buffer.alloc(1024 * 1024));
      }
    }
    if (kind === 'count') {
      for (let index = 0; index < 256; index++) fs.writeFileSync(path.join(directory, 'file-' + index), '');
    }
    if (kind === 'depth') fs.mkdirSync(path.join(directory, ...Array(9).fill('nested')), { recursive: true });
    assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /超过/);
    assert.equal(receipt(root).captureStatus, 'capture_failed');
  }
});

test('待验收源码修改自己时不能把已经执行过的结果绑定给旧源码', testContext => {
  const { root, document } = fixture(testContext);
  solve(root);
  const filename = path.join(workspace(root), 'pagination', 'index.mjs');
  fs.appendFileSync(filename, "\nimport fs from 'node:fs'; fs.appendFileSync(new URL(import.meta.url), '\\n');\n");
  assert.throws(() => captureQualityEvidence(root, 1, 'codeghost', recordFor(document)), /原始源码/);
  assert.equal(receipt(root).captureStatus, 'capture_failed');
  assert.ok(!fs.existsSync(path.join(output(root), 'verification')));
});

test('提前退出零不能通过，导入异常和过量输出不会泄漏诊断正文', testContext => {
  const { root, document } = fixture(testContext);
  fs.writeFileSync(path.join(workspace(root), 'pagination', 'index.mjs'), 'process.exit(0);');
  fs.writeFileSync(path.join(workspace(root), 'money-rounding', 'index.mjs'), 'throw Error("private-fixture-text");');
  fs.writeFileSync(path.join(workspace(root), 'dependency-order', 'index.mjs'),
    "process.stdout.write('x'.repeat(256 * 1024));");
  captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  const saved = receipt(root);
  assert.equal(saved.results.find(item => item.id === 'pagination').completed, false);
  assert.equal(saved.results.find(item => item.id === 'pagination').exitCode, 0);
  assert.ok(saved.results.every(item => !item.passed));
  assert.ok(!JSON.stringify(saved).includes('private-fixture-text'));
});

test('验收超时有界终止且不会被当成正常完成', { timeout: 20000 }, testContext => {
  const { root, document } = fixture(testContext);
  fs.writeFileSync(path.join(workspace(root), 'pagination', 'index.mjs'), 'while (true) {}');
  captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  const result = receipt(root).results.find(item => item.id === 'pagination');
  assert.equal(result.error, 'execution-error');
  assert.equal(result.completed, false);
  assert.equal(result.passed, false);
  assert.ok(result.durationMs >= 9000 && result.durationMs < 15000);
});

test('验收子进程不继承父级的模型凭据环境', testContext => {
  const { root, document } = fixture(testContext);
  solve(root);
  const old = process.env.CODEGHOST_QUALITY_FAKE_SECRET;
  process.env.CODEGHOST_QUALITY_FAKE_SECRET = 'synthetic-env-only';
  testContext.after(() => {
    if (old === undefined) delete process.env.CODEGHOST_QUALITY_FAKE_SECRET;
    else process.env.CODEGHOST_QUALITY_FAKE_SECRET = old;
  });
  fs.appendFileSync(path.join(workspace(root), 'pagination', 'index.mjs'),
    "\nif (process.env.CODEGHOST_QUALITY_FAKE_SECRET) throw Error('inherited environment');\n");
  assert.equal(captureQualityEvidence(root, 1, 'codeghost', recordFor(document)).tasksPassed, 4);
});

test('预登记与证据父目录拒绝链接，不跟随到另一组工作区', testContext => {
  const { root, base } = fixture(testContext);
  const alias = path.join(base, 'alias');
  fs.symlinkSync(root, alias, 'junction');
  assert.throws(() => compareQualityEvidence(alias), /目录链接/);
  const target = path.join(base, 'outside');
  fs.mkdirSync(target);
  fs.symlinkSync(target, output(root), 'junction');
  assert.throws(() => compareQualityEvidence(root), /目录链接/);
});

test('CLI准备、读取、采集、汇总和错误退出码与声明状态一致', testContext => {
  const base = temporary(testContext);
  const document = registration();
  const contractFile = path.join(base, 'contract.json');
  const recordFile = path.join(base, 'record.json');
  const root = path.join(base, 'cli');
  writeJson(contractFile, document);
  writeJson(recordFile, recordFor(document));
  const run = argumentsList => spawnSync(process.execPath, [SCRIPT, ...argumentsList],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(run(['prepare', contractFile, root, '1']).status, 0);
  const empty = run(['compare', root]);
  assert.equal(empty.status, 2);
  assert.equal(JSON.parse(empty.stdout).status, 'not_run');
  assert.equal(run(['capture', root, '1', 'codeghost', recordFile]).status, 2);
  assert.equal(run(['capture', root, '1', 'codeghost', recordFile]).status, 1);
  solve(root, 'codex');
  writeJson(recordFile, recordFor(document, 'codex'));
  assert.equal(runEvidenceCommand(['capture', root, '1', 'codex', recordFile]).tasksPassed, 4);
  assert.equal(runEvidenceCommand(['compare', root]).status, 'not_comparable');
  assert.equal(run(['compare', root]).status, 2);
  assert.equal(run(['unknown']).status, 1);
  assert.throws(() => runEvidenceCommand(['prepare', contractFile, path.join(base, 'second'), 'bad']), /轮数/);
  assert.equal(runEvidenceCommand(['prepare', contractFile, path.join(base, 'third'), '1']).status, 'not_run');
});

test('CLI成功采集退出零，损坏、超限和非普通JSON文件拒绝读取', testContext => {
  const { root, base, document } = fixture(testContext);
  solve(root);
  const filename = path.join(base, 'record.json');
  writeJson(filename, recordFor(document));
  const result = spawnSync(process.execPath, [SCRIPT, 'capture', root, '1', 'codeghost', filename],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  fs.writeFileSync(filename, '{bad');
  assert.throws(() => runEvidenceCommand(['prepare', filename, path.join(base, 'invalid'), '1']));
  fs.writeFileSync(filename, '{"key":"private-invalid-fixture" trailing');
  const invalid = spawnSync(process.execPath, [SCRIPT, 'prepare', filename, path.join(base, 'invalid'), '1'],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(invalid.status, 1);
  assert.ok(!invalid.stderr.includes('private-invalid-fixture'));
  fs.writeFileSync(filename, Buffer.alloc(1024 * 1024 + 1));
  assert.throws(() => runEvidenceCommand(['prepare', filename, path.join(base, 'large'), '1']), /超过/);
  assert.throws(() => runEvidenceCommand(['prepare', base, path.join(base, 'directory'), '1']), /普通文件/);
  for (const argumentsList of [[], ['compare'], ['capture', root], ['prepare', filename]]) {
    assert.throws(() => runEvidenceCommand(argumentsList), /用法/);
  }
});

test('预登记格式、版本和试验身份不可被空壳或新版本静默替换', testContext => {
  const { root } = fixture(testContext);
  const filename = path.join(root, 'plan.json');
  const original = JSON.parse(fs.readFileSync(filename, 'utf8'));
  for (const change of [
    value => { value.schema = 2; },
    value => { value.experimentId = 'bad'; },
    value => { value.verifier['../app/scripts/project-eval.mjs'] = 'b'.repeat(64); },
    value => { delete value.document; },
  ]) {
    const value = structuredClone(original);
    change(value);
    writeJson(filename, value);
    assert.throws(() => compareQualityEvidence(root));
  }
});

test('空目录也属于源码布局，删除后不能沿用原始快照散列', testContext => {
  const { root, document } = fixture(testContext);
  fs.mkdirSync(path.join(workspace(root), 'pagination', 'empty-directory'));
  captureQualityEvidence(root, 1, 'codeghost', recordFor(document));
  fs.rmdirSync(path.join(output(root), 'snapshot', 'pagination', 'empty-directory'));
  assert.throws(() => compareQualityEvidence(root), /快照散列/);
});
