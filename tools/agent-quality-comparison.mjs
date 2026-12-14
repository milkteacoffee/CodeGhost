import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases } from '../app/scripts/project-eval.mjs';

const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_RECORDS = 1000;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const LABEL_PATTERN = /^[a-zA-Z0-9._:/-]{1,120}$/;
const PROTOCOLS = ['openai', 'responses', 'anthropic'];
const EFFORTS = ['default', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];
const TASK_IDS = cases.map(item => item.id);
const SUITE_HASH = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
const CONTRACT_FIELDS = ['provider', 'model', 'protocol', 'reasoningEffort', 'maxOutputTokens',
  'maxContextTokens', 'maxRequestsPerTask', 'maxTokensPerTask', 'maxCostMicrosPerTask', 'maxDurationMsPerTask', 'currency',
  'permissionProfileSha256', 'environmentSha256', 'parametersSha256'];
const ROUTE_FIELDS = ['provider', 'model', 'protocol', 'reasoningEffort', 'maxOutputTokens',
  'maxContextTokens', 'parametersSha256'];

function exactKeys(value, expected, name) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), name + '必须为对象');
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort(), name + '字段不匹配，不接收提示词、密钥或完整请求');
}

function integer(value, name, minimum = 0) {
  assert.ok(Number.isSafeInteger(value) && value >= minimum, name + '必须为安全整数');
}

function label(value, name) {
  assert.ok(typeof value === 'string' && LABEL_PATTERN.test(value), name + '必须为不含凭据的短标识');
}

function validateContract(contract) {
  exactKeys(contract, CONTRACT_FIELDS, '运行合同');
  for (const name of ['provider', 'model']) {
    label(contract[name], name);
  }
  assert.ok(PROTOCOLS.includes(contract.protocol), '协议无效');
  assert.ok(EFFORTS.includes(contract.reasoningEffort), '推理档位无效');
  assert.ok(['CNY', 'USD'].includes(contract.currency), '计价币种无效');
  for (const name of ['maxOutputTokens', 'maxContextTokens', 'maxRequestsPerTask', 'maxTokensPerTask', 'maxDurationMsPerTask']) {
    integer(contract[name], name, 1);
  }
  integer(contract.maxCostMicrosPerTask, '费用上限');
  assert.ok(contract.maxOutputTokens < contract.maxContextTokens, '输出上限必须小于上下文窗口');
  for (const name of ['permissionProfileSha256', 'environmentSha256', 'parametersSha256']) {
    assert.ok(contract[name] === null || typeof contract[name] === 'string' && HASH_PATTERN.test(contract[name]), name + '必须为SHA-256或未填写的null');
  }
}

function validateRequest(request) {
  exactKeys(request, [...ROUTE_FIELDS, 'inputTokens', 'outputTokens', 'usageSource', 'costMicros', 'costSource'], '请求记录');
  label(request.provider, '实际供应商');
  label(request.model, '实际模型');
  assert.ok(PROTOCOLS.includes(request.protocol) && EFFORTS.includes(request.reasoningEffort), '实际协议或档位无效');
  for (const name of ['maxOutputTokens', 'maxContextTokens']) {
    integer(request[name], name, 1);
  }
  assert.ok(request.parametersSha256 === null || typeof request.parametersSha256 === 'string' && HASH_PATTERN.test(request.parametersSha256), '实际参数散列无效');
  for (const name of ['inputTokens', 'outputTokens', 'costMicros']) {
    if (request[name] !== null) {
      integer(request[name], name);
    }
  }
  assert.ok(['reported', 'estimated', 'unknown'].includes(request.usageSource), '用量来源无效');
  assert.equal(request.usageSource === 'unknown', request.inputTokens === null || request.outputTokens === null, '缺失用量必须标记unknown');
  assert.ok(['billed', 'estimated', 'unknown'].includes(request.costSource), '费用来源无效');
  assert.equal(request.costSource === 'unknown', request.costMicros === null, '未知费用必须为null，不得用零替代');
}

function validateRun(run, participants) {
  const fields = ['participantId', 'taskId', 'attempt', 'evidence', 'outcome', 'durationMs', 'verification', 'requests'];
  if (run && Object.hasOwn(run, 'correctionMs')) {
    fields.push('correctionMs');
    if (run.correctionMs !== null) {
      integer(run.correctionMs, '人工纠正耗时');
      assert.ok(run.correctionMs <= run.durationMs, '人工纠正耗时不能超出端到端耗时');
    }
  }
  exactKeys(run, fields, '尝试记录');
  assert.ok(participants.has(run.participantId) && TASK_IDS.includes(run.taskId), '参与者或任务不存在');
  integer(run.attempt, '尝试序号', 1);
  integer(run.durationMs, '端到端耗时');
  assert.ok(['live', 'synthetic'].includes(run.evidence), '证据必须区分真实或合成');
  assert.ok(['success', 'failed', 'cancelled', 'timeout'].includes(run.outcome), '尝试状态无效');
  exactKeys(run.verification, ['completed', 'passed', 'evidenceSha256'], '独立验收');
  assert.equal(typeof run.verification.completed, 'boolean', '验收完成状态无效');
  assert.equal(typeof run.verification.passed, 'boolean', '验收通过状态无效');
  assert.ok(run.verification.evidenceSha256 === null || typeof run.verification.evidenceSha256 === 'string' && HASH_PATTERN.test(run.verification.evidenceSha256), '验收证据散列无效');
  assert.ok(!run.verification.passed || run.verification.completed, '未执行完断言不能通过');
  assert.ok(Array.isArray(run.requests) && run.requests.length <= MAX_RECORDS, '请求记录超限或无效');
  run.requests.forEach(validateRequest);
}

function total(values) {
  if (values.some(value => value === null)) {
    return null;
  }
  const result = values.reduce((sum, value) => sum + value, 0);
  integer(result, '合计');
  return result;
}

function pilotComparisons(summaries, comparable) {
  const candidate = summaries.find(item => item.id === 'codeghost');
  if (!candidate) return [];
  return summaries.filter(item => item !== candidate).map(baseline => {
    const lostTasks = baseline.passedTaskIds.filter(id => !candidate.passedTaskIds.includes(id));
    const blockers = [];
    if (!comparable) blockers.push('not-comparable');
    if (baseline.medianCorrectionMs === null || candidate.medianCorrectionMs === null) blockers.push('missing-correction');
    if (baseline.medianCorrectionMs === 0) blockers.push('zero-correction-baseline');
    if (!baseline.durationMsPerPassedTask || !candidate.durationMsPerPassedTask) blockers.push('missing-delivery-time');
    const result = { baselineId: baseline.id, candidateId: candidate.id, blockers, lostTasks };
    if (blockers.length) return { ...result, status: 'insufficient_evidence' };
    const correctionMet = BigInt(candidate.medianCorrectionMs * 2) * 10n <= BigInt(baseline.medianCorrectionMs * 2) * 7n;
    // Compare exact totals before rounding per-delivery durations.
    const durationMet = BigInt(candidate.durationMs) * BigInt(baseline.tasksPassed) * 5n
      <= BigInt(baseline.durationMs) * BigInt(candidate.tasksPassed) * 4n;
    return { ...result, correctionMet, durationMet,
      status: correctionMet && durationMet && !lostTasks.length ? 'thresholds_met' : 'thresholds_missed' };
  });
}

function summarizeParticipant(participant, runs) {
  const requests = runs.flatMap(run => run.requests);
  const lastAttempts = TASK_IDS.map(taskId => runs.filter(run => run.taskId === taskId).at(-1));
  const passedTaskIds = lastAttempts.filter(run => run && run.outcome === 'success'
    && run.verification.completed && run.verification.passed && run.verification.evidenceSha256 !== null).map(run => run.taskId);
  const passed = passedTaskIds.length;
  const corrections = TASK_IDS.map(id => {
    const attempts = runs.filter(run => run.taskId === id);
    return attempts.length ? total(attempts.map(run => run.correctionMs ?? null)) : null;
  });
  corrections.sort((a, b) => a - b);
  const middle = Math.floor(corrections.length / 2);
  const medianCorrectionMs = corrections.includes(null) ? null
    : (corrections[middle] + corrections[Math.floor((corrections.length - 1) / 2)]) / 2;
  const localTasks = participant.localTasks ?? {};
  const missing = runs.filter(run => !run.requests.length && !Object.hasOwn(localTasks, run.taskId));
  const known = runs.length > 0 && !missing.length;
  const tokens = known ? total(requests.flatMap(request => [request.inputTokens, request.outputTokens])) : null;
  const costMicros = known ? total(requests.map(request => request.costMicros)) : null;
  const durationMs = total(runs.map(run => run.durationMs));
  return { id: participant.id, version: participant.version, tasksRun: lastAttempts.filter(Boolean).length,
    evidenceKinds: [...new Set(runs.map(run => run.evidence))].sort(),
    localTasks, missingRequestAttempts: missing.length,
    localAttempts: runs.filter(run => Object.hasOwn(localTasks, run.taskId) && !run.requests.length).length,
    tasksPassed: passed, passedTaskIds, medianCorrectionMs, tasksTotal: TASK_IDS.length, attempts: runs.length,
    unsuccessfulAttempts: runs.filter(run => run.outcome !== 'success').length,
    requests: requests.length, durationMs, tokens, costMicros, currency: participant.contract.currency,
    estimatedCostRequests: requests.filter(request => request.costSource === 'estimated').length,
    unknownUsageRequests: requests.filter(request => request.usageSource !== 'reported').length,
    unknownCostRequests: requests.filter(request => request.costMicros === null).length,
    durationMsPerPassedTask: passed ? durationMs / passed : null,
    tokensPerPassedTask: passed && tokens !== null ? tokens / passed : null,
    costMicrosPerPassedTask: passed && costMicros !== null ? costMicros / passed : null };
}

function inspectTask(participant, taskRuns, reasons) {
  for (const [offset, run] of taskRuns.entries()) {
    assert.equal(run.attempt, offset + 1, '尝试序号必须从1连续记录，不能省略失败或重复序号');
    if (run.evidence !== 'live') {
      reasons.add('synthetic-evidence');
    }
    if (!run.verification.completed || run.verification.evidenceSha256 === null) {
      reasons.add('unverified-result');
    }
    if (Object.hasOwn(participant.localTasks ?? {}, run.taskId)) {
      if (run.requests.length) reasons.add('unexpected-local-request');
    } else if (!run.requests.length) {
      reasons.add('missing-request-record');
    }
    for (const request of run.requests) {
      if (ROUTE_FIELDS.some(name => request[name] !== participant.contract[name])) {
        reasons.add('actual-request-mismatch');
      }
    }
  }
  const requests = taskRuns.flatMap(run => run.requests);
  const tokens = total(requests.flatMap(request => [request.inputTokens, request.outputTokens]));
  const cost = total(requests.map(request => request.costMicros));
  const duration = total(taskRuns.map(run => run.durationMs));
  if (tokens === null || cost === null) {
    reasons.add('unknown-usage-or-cost');
  }
  if (requests.some(request => request.costSource !== 'billed')) {
    reasons.add('unbilled-cost');
  }
  if (requests.some(request => request.usageSource !== 'reported')) {
    reasons.add('unreported-usage');
  }
  if (requests.length > participant.contract.maxRequestsPerTask
    || tokens !== null && tokens > participant.contract.maxTokensPerTask
    || cost !== null && cost > participant.contract.maxCostMicrosPerTask
    || duration > participant.contract.maxDurationMsPerTask) {
    reasons.add('budget-exceeded');
  }
}

function inspectParticipant(participant, runs, reasons) {
  if (participant.version === 'not-run') {
    reasons.add('unknown-participant-version');
  }
  if (CONTRACT_FIELDS.some(name => participant.contract[name] === null)) {
    reasons.add('incomplete-contract');
  }
  for (const taskId of TASK_IDS) {
    const taskRuns = runs.filter(run => run.taskId === taskId);
    if (taskRuns.length === 0) {
      reasons.add('missing-task');
    }
    inspectTask(participant, taskRuns, reasons);
  }
}

export function createComparisonTemplate() {
  const contract = { provider: 'authorized-upstream', model: 'replace-with-authorized-model', protocol: 'responses',
    reasoningEffort: 'high', maxOutputTokens: 32768, maxContextTokens: 200000,
    maxRequestsPerTask: 40, maxTokensPerTask: 500000, maxCostMicrosPerTask: 10000000,
    maxDurationMsPerTask: 600000, currency: 'CNY',
    permissionProfileSha256: null, environmentSha256: null, parametersSha256: null };
  return { schema: 1, suiteSha256: SUITE_HASH, taskIds: [...TASK_IDS],
    participants: ['codeghost', 'codex', 'claude-code', 'zcode'].map(id => ({ id, version: 'not-run', contract: { ...contract } })),
    runs: [] };
}

export function compareAgentRuns(document) {
  exactKeys(document, ['schema', 'suiteSha256', 'taskIds', 'participants', 'runs'], '对照文档');
  assert.equal(document.schema, 1, '对照格式版本无效');
  assert.equal(document.suiteSha256, SUITE_HASH, '任务、初始文件或验收器已变更，不能混用成绩');
  assert.deepEqual(document.taskIds, TASK_IDS, '必须保留完整预定任务集');
  assert.ok(Array.isArray(document.participants) && document.participants.length >= 2 && document.participants.length <= 8,
    '参与者数量必须为2至8');
  const participants = new Map();
  for (const participant of document.participants) {
    const fields = ['id', 'version', 'contract'];
    if (participant && Object.hasOwn(participant, 'localTasks')) {
      fields.push('localTasks');
      const tasks = participant.localTasks;
      assert.ok(tasks && typeof tasks === 'object' && !Array.isArray(tasks), '本地任务映射无效');
      for (const [id, digest] of Object.entries(tasks)) {
        assert.ok(TASK_IDS.includes(id) && typeof digest === 'string' && HASH_PATTERN.test(digest),
          '本地任务必须绑定已登记任务和脚本或工具的 SHA-256');
      }
    }
    exactKeys(participant, fields, '参与者');
    label(participant.id, '参与者ID');
    label(participant.version, '参与者版本');
    assert.ok(!participants.has(participant.id), '参与者重复');
    validateContract(participant.contract);
    participants.set(participant.id, participant);
  }
  assert.ok(Array.isArray(document.runs) && document.runs.length <= MAX_RECORDS, '尝试记录超限或无效');
  document.runs.forEach(run => validateRun(run, participants));
  assert.ok(document.runs.reduce((count, run) => count + run.requests.length, 0) <= MAX_RECORDS, '请求记录总数超限');
  const reasons = new Set();
  const baseline = document.participants[0].contract;
  const summaries = document.participants.map(participant => {
    if (CONTRACT_FIELDS.some(name => participant.contract[name] !== baseline[name])) {
      reasons.add('contract-mismatch');
    }
    const runs = document.runs.filter(run => run.participantId === participant.id).sort((left, right) => left.attempt - right.attempt);
    inspectParticipant(participant, runs, reasons);
    return summarizeParticipant(participant, runs);
  });
  return { schema: 1, suiteSha256: SUITE_HASH, status: document.runs.length === 0 ? 'not_run'
    : reasons.size ? 'not_comparable' : 'metadata_comparable', reasons: [...reasons].sort(),
    pilot: pilotComparisons(summaries, !reasons.size),
    evidenceTrust: 'declared-inputs-not-independently-authenticated', superiorityEstablished: false, summaries };
}

function readComparisonFile(filename) {
  const descriptor = openSync(filename, 'r');
  try {
    const information = fstatSync(descriptor);
    assert.ok(information.isFile() && information.size <= MAX_INPUT_BYTES, '输入必须为不超过1MiB的普通文件');
    const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let offset = 0;
    let count = readSync(descriptor, buffer, offset, buffer.length - offset, null);
    while (count > 0 && offset + count < buffer.length) {
      offset += count;
      count = readSync(descriptor, buffer, offset, buffer.length - offset, null);
    }
    const bytes = offset + count;
    assert.ok(bytes <= MAX_INPUT_BYTES, '读取期间输入增长超限');
    return JSON.parse(buffer.subarray(0, bytes).toString('utf8'));
  } finally {
    closeSync(descriptor);
  }
}

export function runComparisonCommand(argumentsList) {
  if (argumentsList.length === 1 && argumentsList[0] === 'template') {
    return createComparisonTemplate();
  }
  assert.ok(argumentsList.length === 2 && argumentsList[0] === 'compare',
    '用法：node tools/agent-quality-comparison.mjs template | compare <独立脱敏记录.json>');
  return compareAgentRuns(readComparisonFile(argumentsList[1]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = runComparisonCommand(process.argv.slice(2));
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (process.argv[2] === 'compare' && report.status !== 'metadata_comparable') {
      process.exitCode = 2;
    }
  } catch {
    process.stderr.write('对照输入无效；请检查任务、脱敏字段、连续尝试记录和文件大小。输入正文不输出。\n');
    process.exitCode = 1;
  }
}
