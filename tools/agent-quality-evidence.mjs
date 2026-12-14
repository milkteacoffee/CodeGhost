import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cases, evaluate } from '../app/scripts/project-eval.mjs';
import { compareAgentRuns } from './agent-quality-comparison.mjs';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 4 * MAX_FILE_BYTES;
const MAX_ENTRIES = 256;
const MAX_DEPTH = 8;
const MAX_ROUNDS = 10;
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const RESERVED_ID_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const RECEIPT_KEYS = ['schema', 'planSha256', 'round', 'participantId', 'captureStatus', 'captureError',
  'sourceSha256', 'record', 'results'];

function hash(value) {
  return createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value)
    ? value : JSON.stringify(value)).digest('hex');
}

function exactKeys(value, keys) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), '证据必须为对象');
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), '证据字段不匹配');
}

function directory(filename) {
  const stat = fs.lstatSync(filename);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), '只允许普通目录，不跟随目录链接');
}

function readBytes(filename) {
  const entry = fs.lstatSync(filename);
  assert.ok(entry.isFile() && !entry.isSymbolicLink() && entry.nlink === 1, '只允许单链接普通文件');
  assert.ok(entry.size <= MAX_FILE_BYTES, '单文件超过1MiB');
  const descriptor = fs.openSync(filename, 'r');
  try {
    const before = fs.fstatSync(descriptor);
    assert.equal(before.ino, entry.ino, '读取前文件身份变化');
    assert.equal(before.dev, entry.dev, '读取前文件设备变化');
    const buffer = Buffer.alloc(entry.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(descriptor, buffer, offset, buffer.length - offset, offset);
      if (!count) break;
      offset += count;
    }
    const after = fs.fstatSync(descriptor);
    assert.ok(after.isFile() && after.nlink === 1 && after.size === entry.size
      && before.size === entry.size && after.mtimeMs === entry.mtimeMs && offset === entry.size,
    '读取期间文件发生变化');
    return buffer.subarray(0, offset);
  } finally {
    fs.closeSync(descriptor);
  }
}

function readJson(filename) {
  return JSON.parse(readBytes(filename).toString('utf8'));
}

function writeJson(filename, value) {
  fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}

function verifierIdentity() {
  return Object.fromEntries(['../app/scripts/project-eval.mjs', './agent-quality-comparison.mjs',
    './agent-quality-evidence.mjs'].map(filename => [filename,
    hash(readBytes(fileURLToPath(new URL(filename, import.meta.url))))]));
}

function inspectTree(root, target) {
  const entries = [];
  let entryCount = 0;
  let bytes = 0;
  function visit(relative, depth) {
    assert.ok(depth <= MAX_DEPTH, '样本目录超过8层');
    const current = path.join(root, relative);
    directory(current);
    for (const name of fs.readdirSync(current).sort()) {
      assert.ok(++entryCount <= MAX_ENTRIES, '样本目录超过256项');
      const child = relative ? relative + '/' + name : name;
      const filename = path.join(root, child);
      const stat = fs.lstatSync(filename);
      assert.ok(!stat.isSymbolicLink(), '样本中不允许链接');
      assert.ok(!/^\.env(?:\.|$)/i.test(name) && name.toLowerCase() !== '.npmrc', '样本中不允许凭据配置');
      if (name === '.git' && stat.isDirectory()) continue;
      if (stat.isDirectory()) {
        entries.push({ path: child + '/', bytes: 0, sha256: null });
        if (target) fs.mkdirSync(path.join(target, child));
        visit(child, depth + 1);
        continue;
      }
      const content = readBytes(filename);
      bytes += content.length;
      assert.ok(bytes <= MAX_SNAPSHOT_BYTES, '样本快照超过4MiB');
      entries.push({ path: child, bytes: content.length, sha256: hash(content) });
      if (target) fs.writeFileSync(path.join(target, child), content, { flag: 'wx' });
    }
  }
  visit('', 0);
  return entries;
}

function validateRegistration(document, rounds) {
  const report = compareAgentRuns(document);
  assert.ok(document.runs.length === 0, '预登记不能包含既有成绩');
  assert.deepEqual(report.reasons, ['missing-task'], '先补齐等价合同、版本及三个真实散列再登记');
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= MAX_ROUNDS, '轮数必须为1至10');
  const ids = document.participants.map(participant => participant.id);
  assert.ok(ids.every(id => ID_PATTERN.test(id) && !RESERVED_ID_PATTERN.test(id)), '参与者ID不适合目录名');
  assert.equal(new Set(ids.map(id => id.toLowerCase())).size, ids.length, '目录ID不能仅大小写不同');
}

function participantDirectory(root, kind, round, participantId) {
  const parent = path.join(root, kind);
  directory(parent);
  const roundDirectory = path.join(parent, 'round-' + round);
  directory(roundDirectory);
  return path.join(roundDirectory, participantId);
}

function readPlan(root) {
  root = path.resolve(root);
  directory(root);
  const plan = readJson(path.join(root, 'plan.json'));
  exactKeys(plan, ['schema', 'experimentId', 'rounds', 'verifier', 'document']);
  assert.equal(plan.schema, 1, '预登记版本无效');
  assert.match(plan.experimentId, /^[a-f0-9-]{36}$/, '试验ID无效');
  validateRegistration(plan.document, plan.rounds);
  assert.deepEqual(plan.verifier, verifierIdentity(), '验收器或采集工具已变更，必须使用预登记版本');
  return { root, plan, planSha256: hash(plan) };
}

export function prepareQualityEvidence(document, destination, rounds = 1) {
  validateRegistration(document, rounds);
  const root = path.resolve(destination);
  const plan = { schema: 1, experimentId: randomUUID(), rounds, verifier: verifierIdentity(),
    document: structuredClone(document) };
  fs.mkdirSync(root);
  writeJson(path.join(root, 'plan.json'), plan);
  for (const kind of ['workspaces', 'evidence']) {
    fs.mkdirSync(path.join(root, kind));
    for (let round = 1; round <= rounds; round++) {
      fs.mkdirSync(path.join(root, kind, 'round-' + round));
    }
  }
  for (let round = 1; round <= rounds; round++) {
    for (const participant of document.participants) {
      const workspace = participantDirectory(root, 'workspaces', round, participant.id);
      fs.mkdirSync(workspace);
      for (const item of cases) {
        fs.mkdirSync(path.join(workspace, item.id));
        for (const [name, content] of Object.entries({ ...item.files, 'TASK.md': item.task + '\n' })) {
          fs.writeFileSync(path.join(workspace, item.id, name), content, { flag: 'wx' });
        }
      }
      writeJson(path.join(workspace, 'evaluation.json'), { schema: 1, cases: document.taskIds });
    }
  }
  return { root, planSha256: hash(plan), rounds, status: 'not_run', liveAgentVerified: false };
}

function validateSlot(context, round, participantId, record) {
  assert.ok(Number.isSafeInteger(round) && round >= 1 && round <= context.plan.rounds, '轮次超出预登记');
  assert.ok(context.plan.document.participants.some(participant => participant.id === participantId),
    '参与者不在预登记中');
  compareAgentRuns(record);
  assert.deepEqual({ ...record, runs: [] }, context.plan.document, '提交记录不能改变预登记合同');
  assert.equal(record.runs.length, cases.length, '每轮必须提交全部四项任务，不得遗漏失败');
  assert.deepEqual(record.runs.map(run => run.taskId).sort(), [...record.taskIds].sort(), '任务不得重复');
  for (const run of record.runs) {
    assert.ok(run.participantId === participantId && run.attempt === 1, '每轮固定一次提交，重试请求仍须计入');
    assert.deepEqual(run.verification, { completed: false, passed: false, evidenceSha256: null },
      '不得提交手填的验收通过标记');
  }
}

function checkProtectedFiles(snapshot) {
  assert.deepEqual(readJson(path.join(snapshot, 'evaluation.json')), { schema: 1, cases: cases.map(item => item.id) },
    '任务清单被修改');
  for (const item of cases) {
    assert.equal(readBytes(path.join(snapshot, item.id, 'TASK.md')).toString('utf8'), item.task + '\n',
      '任务说明被修改');
  }
}

function blankResults() {
  return cases.map(item => ({ id: item.id, completed: false, passed: false, exitCode: null,
    durationMs: 0, error: 'capture-error' }));
}

function runVerification(workspace, receiptDirectory) {
  const snapshot = path.join(receiptDirectory, 'snapshot');
  fs.mkdirSync(snapshot);
  const entries = inspectTree(workspace, snapshot);
  checkProtectedFiles(snapshot);
  const staging = path.join(receiptDirectory, 'verification');
  fs.mkdirSync(staging);
  const ownedStaging = fs.realpathSync(staging);
  try {
    inspectTree(snapshot, staging);
    const results = evaluate(staging).map(result => ({ id: result.id, completed: result.completed,
      passed: result.passed, exitCode: result.exitCode, durationMs: result.durationMs,
      error: result.error === null ? null : 'execution-error' }));
    assert.equal(hash(inspectTree(snapshot)), hash(entries), '验收期间证据快照发生变化');
    for (const entry of entries) {
      if (entry.path.endsWith('/')) {
        directory(path.join(staging, entry.path));
        continue;
      }
      assert.equal(hash(readBytes(path.join(staging, entry.path))), entry.sha256, '验收期间原始源码发生变化');
    }
    return { sourceSha256: hash(entries), results };
  } finally {
    const resolved = fs.realpathSync(staging);
    assert.equal(resolved, ownedStaging, '清理路径身份变化');
    directory(staging);
    fs.rmSync(staging, { recursive: true });
  }
}

export function captureQualityEvidence(root, round, participantId, record) {
  const context = readPlan(root);
  validateSlot(context, round, participantId, record);
  const workspace = participantDirectory(context.root, 'workspaces', round, participantId);
  directory(workspace);
  const output = participantDirectory(context.root, 'evidence', round, participantId);
  fs.mkdirSync(output);
  const receipt = { schema: 1, planSha256: context.planSha256, round, participantId,
    captureStatus: 'capture_failed', captureError: 'snapshot-or-verifier-failed', sourceSha256: null,
    record: structuredClone(record), results: blankResults() };
  try {
    Object.assign(receipt, runVerification(workspace, output), { captureStatus: 'captured', captureError: null });
  } finally {
    writeJson(path.join(output, 'receipt.json'), { sha256: hash(receipt), receipt });
  }
  return { round, participantId, captureStatus: receipt.captureStatus,
    tasksPassed: receipt.results.filter(result => result.passed).length, tasksTotal: cases.length,
    receiptSha256: hash(receipt), liveAgentVerified: false };
}

function validateReceipt(context, round, participantId, receipt) {
  exactKeys(receipt, RECEIPT_KEYS);
  assert.ok(receipt.schema === 1 && receipt.round === round && receipt.participantId === participantId
    && receipt.planSha256 === context.planSha256, '回执与预登记身份不匹配');
  validateSlot(context, round, participantId, receipt.record);
  assert.ok(['captured', 'capture_failed'].includes(receipt.captureStatus), '采集状态无效');
  if (receipt.captureStatus === 'capture_failed') {
    assert.equal(receipt.captureError, 'snapshot-or-verifier-failed', '失败原因无效');
    assert.equal(receipt.sourceSha256, null, '失败采集不能认证源码');
    assert.deepEqual(receipt.results, blankResults(), '失败采集不能沿用通过结果');
    return;
  }
  assert.equal(receipt.captureError, null, '成功采集不能带失败原因');
  assert.ok(typeof receipt.sourceSha256 === 'string' && HASH_PATTERN.test(receipt.sourceSha256), '源码散列无效');
  assert.ok(Array.isArray(receipt.results) && receipt.results.length === cases.length, '验收结果数量无效');
  for (const [offset, result] of receipt.results.entries()) {
    exactKeys(result, ['id', 'completed', 'passed', 'exitCode', 'durationMs', 'error']);
    assert.equal(result.id, cases[offset].id, '验收任务顺序不匹配');
    assert.ok(typeof result.completed === 'boolean' && typeof result.passed === 'boolean'
      && (!result.passed || result.completed && result.exitCode === 0 && result.error === null), '验收通过状态无效');
    assert.ok(result.exitCode === null || Number.isSafeInteger(result.exitCode), '退出码无效');
    assert.ok(Number.isSafeInteger(result.durationMs) && result.durationMs >= 0, '验收耗时无效');
    assert.ok(result.error === null || result.error === 'execution-error', '验收错误无效');
  }
}

function verifiedRuns(context, round, participantId, receipt) {
  validateReceipt(context, round, participantId, receipt);
  if (receipt.captureStatus === 'captured') {
    const snapshot = path.join(participantDirectory(context.root, 'evidence', round, participantId), 'snapshot');
    assert.equal(hash(inspectTree(snapshot)), receipt.sourceSha256, '源码快照散列不匹配');
    checkProtectedFiles(snapshot);
  }
  return receipt.record.runs.map(run => {
    const result = receipt.results.find(item => item.id === run.taskId);
    const evidence = { planSha256: context.planSha256, round, participantId,
      sourceSha256: receipt.sourceSha256, result };
    return { ...run, verification: { completed: result.completed, passed: result.passed,
      evidenceSha256: receipt.sourceSha256 === null ? null : hash(evidence) } };
  });
}

function summarizeRounds(reports, runs) {
  const participants = reports[0].summaries.map(({ id, currency }) => {
    const rows = reports.map(report => report.summaries.find(row => row.id === id));
    const sum = key => {
      if (rows.some(row => row[key] === null)) return null;
      const value = rows.reduce((acc, row) => acc + row[key], 0);
      assert.ok(Number.isSafeInteger(value), '跨轮合计超出安全范围');
      return value;
    };
    const missingRounds = reports.filter((_, i) => rows[i].tasksRun !== rows[i].tasksTotal).map(r => r.round);
    // Each evidence slot accepts exactly one submission per task.
    const corrections = runs.filter(run => run.participantId === id).map(run => run.correctionMs ?? null);
    const complete = missingRounds.length === 0;
    let medianCorrectionMs = null;
    if (complete && !corrections.includes(null)) {
      corrections.sort((a, b) => a - b);
      medianCorrectionMs = (corrections[Math.floor((corrections.length - 1) / 2)]
        + corrections[Math.floor(corrections.length / 2)]) / 2;
    }
    const passed = sum('tasksPassed');
    const durationMs = complete ? sum('durationMs') : null;
    const costMicros = complete ? sum('costMicros') : null;
    return { id, currency, missingRounds, medianCorrectionMs, tasksPassed: passed,
      tasksTotal: sum('tasksTotal'), tasksRun: sum('tasksRun'), unsuccessfulAttempts: sum('unsuccessfulAttempts'),
      requests: sum('requests'), localAttempts: sum('localAttempts'), unknownCostRequests: sum('unknownCostRequests'),
      estimatedCostRequests: sum('estimatedCostRequests'), tokens: complete ? sum('tokens') : null,
      durationMs, costMicros, durationMsPerPassedTask: complete && passed ? durationMs / passed : null,
      costMicrosPerPassedTask: costMicros !== null && passed ? costMicros / passed : null };
  });
  const pilot = reports[0].pilot.map(({ baselineId, candidateId }) => {
    const missedRounds = [], insufficientRounds = [], regressions = [];
    for (const report of reports) {
      const row = report.pilot.find(item => item.baselineId === baselineId);
      if (report.status !== 'metadata_comparable' || row.status === 'insufficient_evidence') {
        insufficientRounds.push(report.round);
      } else if (row.status === 'thresholds_missed') missedRounds.push(report.round);
      if (report.status === 'metadata_comparable' && row.lostTasks.length) {
        regressions.push({ round: report.round, taskIds: row.lostTasks });
      }
    }
    return { baselineId, candidateId, missedRounds, insufficientRounds, regressions,
      status: insufficientRounds.length ? 'insufficient_evidence'
        : missedRounds.length ? 'thresholds_missed' : 'thresholds_met' };
  });
  return { participants, pilot };
}

export function compareQualityEvidence(root) {
  const context = readPlan(root);
  const reports = [];
  const runs = [];
  for (let round = 1; round <= context.plan.rounds; round++) {
    const document = structuredClone(context.plan.document);
    const captureReasons = new Set();
    for (const participant of document.participants) {
      const output = participantDirectory(context.root, 'evidence', round, participant.id);
      if (!fs.lstatSync(output, { throwIfNoEntry: false })) continue;
      directory(output);
      const filename = path.join(output, 'receipt.json');
      if (!fs.lstatSync(filename, { throwIfNoEntry: false })) {
        captureReasons.add('capture-incomplete');
        continue;
      }
      const envelope = readJson(filename);
      exactKeys(envelope, ['sha256', 'receipt']);
      assert.equal(envelope.sha256, hash(envelope.receipt), '回执校验散列不匹配');
      const receipt = envelope.receipt;
      document.runs.push(...verifiedRuns(context, round, participant.id, receipt));
      if (receipt.captureStatus === 'capture_failed') captureReasons.add('capture-failed');
    }
    const report = compareAgentRuns(document);
    runs.push(...document.runs);
    report.reasons = [...new Set([...report.reasons, ...captureReasons])].sort();
    if (captureReasons.size) report.status = 'not_comparable';
    reports.push({ round, ...report });
  }
  return { schema: 1, planSha256: context.planSha256, rounds: reports,
    aggregate: summarizeRounds(reports, runs),
    status: reports.every(report => report.status === 'not_run') ? 'not_run'
      : reports.every(report => report.status === 'metadata_comparable') ? 'metadata_comparable' : 'not_comparable',
    evidenceTrust: 'local-hash-bound-not-independently-authenticated', superiorityEstablished: false };
}

export function runEvidenceCommand(argumentsList) {
  const [command, ...argumentsRest] = argumentsList;
  if (command === 'prepare' && argumentsRest.length === 3) {
    return prepareQualityEvidence(readJson(argumentsRest[0]), argumentsRest[1], Number(argumentsRest[2]));
  }
  if (command === 'capture' && argumentsRest.length === 4) {
    return captureQualityEvidence(argumentsRest[0], Number(argumentsRest[1]), argumentsRest[2],
      readJson(argumentsRest[3]));
  }
  if (command === 'compare' && argumentsRest.length === 1) return compareQualityEvidence(argumentsRest[0]);
  throw new Error('用法：prepare <等价合同.json> <全新目录> <轮数> | capture <试验目录> <轮次> <参与者ID> <记录.json> | compare <试验目录>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const report = runEvidenceCommand(process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    const completed = report.status === 'metadata_comparable'
      || report.status === 'not_run' && process.argv[2] === 'prepare'
      || report.captureStatus === 'captured' && report.tasksPassed === cases.length;
    process.exitCode = completed ? 0 : 2;
  } catch {
    console.error('工程证据操作失败：请检查输入、预登记身份和文件完整性；不回显私密正文，也不覆盖既有采集。');
    process.exitCode = 1;
  }
}
