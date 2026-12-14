import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { applyReference } from './agent-quality-reference.mjs';
import { createComparisonTemplate } from './agent-quality-comparison.mjs';
import { prepareQualityEvidence, captureQualityEvidence, compareQualityEvidence } from './agent-quality-evidence.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');

export function runFixedTrial(root) {
  const document = createComparisonTemplate();
  const scripts = new Map();
  document.participants = ['reference', 'unchanged'].map(id => {
    const localTasks = {};
    for (const task of document.taskIds) {
      const script = id === 'reference'
        ? "import * as fs from 'node:fs';import path from 'node:path';\n(" +
          applyReference.toString() + ")(process.cwd()," + JSON.stringify(task) + ");"
        : 'process.exitCode = 0;';
      localTasks[task] = digest(script);
      scripts.set(localTasks[task], script);
    }
    return { id, version: 'fixture-1', localTasks, contract: { ...document.participants[0].contract,
      permissionProfileSha256: digest('fixed-process-empty-env'), parametersSha256: digest('no-model'),
      environmentSha256: digest([process.version, process.platform, process.arch].join('/')) } };
  });
  const plan = prepareQualityEvidence(document, root);
  const executions = [];
  for (const participant of document.participants) {
    const record = structuredClone(document);
    const attempts = [];
    for (const taskId of document.taskIds) {
      const sha256 = participant.localTasks[taskId];
      const input = scripts.get(sha256);
      const start = performance.now();
      const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
        cwd: path.join(root, 'workspaces', 'round-1', participant.id), input, env: {},
        windowsHide: true, timeout: 10000, maxBuffer: 65536
      });
      const durationMs = Math.ceil(performance.now() - start);
      const outcome = result.error?.code === 'ETIMEDOUT' ? 'timeout'
        : !result.error && result.status === 0 ? 'success' : 'failed';
      attempts.push({ taskId, sha256, durationMs, outcome, exitCode: result.status });
      record.runs.push({ participantId: participant.id, taskId, attempt: 1, evidence: 'synthetic',
        durationMs, correctionMs: 0, requests: [], outcome,
        verification: { completed: false, passed: false, evidenceSha256: null } });
    }
    const start = performance.now();
    const capture = captureQualityEvidence(root, 1, participant.id, record);
    const captureMs = Math.ceil(performance.now() - start);
    const filename = path.join(root, 'evidence', 'round-1', participant.id, 'receipt.json');
    const { receipt } = JSON.parse(readFileSync(filename, 'utf8'));
    const expected = participant.id === 'reference';
    const matched = digest(JSON.stringify(receipt)) === capture.receiptSha256
      && receipt.results.length === document.taskIds.length
      && receipt.results.every(result => result.error === null && result.passed === expected
        && result.completed === expected && result.exitCode === (expected ? 0 : 1));
    executions.push({ ...capture, attempts, captureMs, matched });
  }
  const comparison = compareQualityEvidence(root);
  const report = { schema: 1, node: process.version, planSha256: plan.planSha256, executions,
    comparison, passed: executions.every(item => item.attempts.every(a => a.outcome === 'success'))
      && comparison.rounds[0].summaries.every(row => row.tasksPassed === (row.id === 'reference' ? 4 : 0))
      && executions.every(item => item.matched)
      && comparison.rounds[0].reasons.join() === 'synthetic-evidence,unverified-result' };
  writeFileSync(path.join(root, 'execution.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const base = path.resolve('.dgb-local', 'agent-quality');
  mkdirSync(base, { recursive: true });
  const root = path.join(base, 'fixed-' + randomUUID());
  const report = runFixedTrial(root);
  console.log(root, report.passed, report.executions.map(item => [item.participantId, item.tasksPassed, item.captureMs]));
  if (!report.passed) process.exitCode = 1;
}
