import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadSuite, hash, literalMetrics, auditMechanical, applyReview, judgeQuality } from './evaluator.mjs';
import { executeProbeBatch, recordProbeFailure, selectProbeJobs } from './probe-evaluation.mjs';
import { readConnection, safeJson, writeEvidence } from './io.mjs';

const args = process.argv.slice(2), options = {};
for (let i = 0; i < args.length; i++) {
  const name = args[i];
  assert.ok(['--mode', '--output', '--stdin-connection', '--probes', '--probe-limit'].includes(name) && !(name in options), 'INVALID_ARGUMENT');
  if (name === '--stdin-connection' || name === '--probes') options[name] = true;
  else { assert.ok(args[i + 1] && !args[i + 1].startsWith('--')); options[name] = args[++i]; }
}
const mode = options['--mode'] ?? 'mechanical';
assert.ok(['mechanical', 'model', 'both'].includes(mode));
const probesRequested = options['--probes'] === true;
assert.ok(probesRequested === (options['--probe-limit'] !== undefined), 'PROBE_LIMIT_REQUIRED');
assert.ok(!probesRequested || (mode === 'model' && options['--stdin-connection'] === true), 'PROBES_REQUIRE_MODEL_ONLY');

const probeLimitText = options['--probe-limit'];
const probeLimit = probesRequested && /^\d+$/.test(probeLimitText) ? Number(probeLimitText) : undefined;
if (probesRequested) assert.ok(Number.isSafeInteger(probeLimit) && probeLimit >= 1 && probeLimit <= 200, 'INVALID_PROBE_LIMIT');
const output = path.resolve(options['--output'] ?? `.dgb-local/memory-eval-${new Date().toISOString().replace(/[:.]/g, '-')}`);
assert.ok(!existsSync(output), 'EVIDENCE_EXISTS');
const suite = loadSuite(), probesUrl = new URL('./probes.json', import.meta.url);
const probesBytes = readFileSync(probesUrl), probes = JSON.parse(probesBytes);
assert.deepEqual(probes.probes.map(p => [p.id, p.category]), suite[0].facts.map(f => [f.id, f.category]));
const app = fileURLToPath(new URL('../../', import.meta.url));
const git = (...a) => execFileSync('git', a, { cwd: app, encoding: 'utf8', windowsHide: true }).trim();
const sourceFiles = [...['sessionMemory.ts', 'sessionCompressionEvidence.ts', 'compactionSampling.ts', 'providerConfig.ts', 'chat.ts'].map(n => new URL('../../src/api/' + n, import.meta.url)),
  ...['run-eval.mjs', 'evaluator.mjs', 'probe-evaluation.mjs', 'io.mjs', 'probes.json'].map(n => new URL('./' + n, import.meta.url)),
  new URL('../../src/api/usageAccounting.ts', import.meta.url),
  ...suite.map(f => new URL('./fixtures/' + f.id + '.json', import.meta.url))];
const sourceHashes = Object.fromEntries(sourceFiles.map(url => [url.href, hash(readFileSync(url))]));
const report = { schema: 'codeghost.memory-eval.report.v2', startedAt: new Date().toISOString(), sourceCommit: git('rev-parse', 'HEAD'),
  sourceHashes, mode, synthetic: true, fixtureCount: 10, factsPerFixture: 20, probesSha256: hash(probesBytes), rowFiles: {},
  probeExecution: probesRequested ? 'pending' : 'not_requested',
  probeMetric: 'exact_match_only; not semantic recall or hallucination rate; separate from human-reviewed quality',
  ...(probesRequested ? { probeLimit, probeJobs: [], probeResults: null } : {}),
  scope: '合成标记长会话；实际runBigCompaction；完整原文保留率仅下界。探针须显式启用且有请求上限；严格精确匹配不是语义召回或虚构率。语义质量仍须独立逐行人工复核；不证明自然长期会话效果。',
  modes: {}, executionPassed: false, qualityPassed: false };
const plannedProbeJobs = probesRequested
  ? selectProbeJobs(suite, probes.probes, Math.min(probeLimit, suite.length * probes.probes.length)) : [];
if (probesRequested) report.probeJobs = plannedProbeJobs.map(job => ({ fixtureId: job.fixtureId, probeId: job.probe.id, category: job.probe.category }));
const storage = new Map(), oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const probeMemories = new Map();
let connection, stopRequests = false;
const secrets = () => connection?.apiKey ? [connection.apiKey] : [];
mkdirSync(output, { recursive: true });
try {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, text) => storage.set(key, text), removeItem: key => storage.delete(key),
  } });
  const { runBigCompaction, messageMemoryRecords, MEMORY_MAX_CHARS } = await import('../../src/api/sessionMemory.ts');
  const { streamChatDetailed } = await import('../../src/api/chat.ts');
  const { accountRequestUsage } = await import('../../src/api/usageAccounting.ts');
  const { saveProviderOverride, saveModelRoutingConfig } = await import('../../src/api/providerConfig.ts');
  if (options['--stdin-connection']) {
    assert.notEqual(mode, 'mechanical');
    connection = await readConnection();
    assert.ok(connection && typeof connection.apiKey === 'string' && connection.apiKey.length > 10);
    assert.ok(typeof connection.providerId === 'string' && typeof connection.model === 'string');
    const url = new URL(connection.baseUrl);
    assert.equal(url.protocol, 'https:'); assert.ok(!url.username && !url.password && !url.search && !url.hash);
    assert.match(connection.model, /deepseek/i);
    assert.ok(['openai', 'responses', 'anthropic'].includes(connection.protocol ?? 'openai'));
    safeJson({ providerId: connection.providerId, model: connection.model }, secrets());
    saveProviderOverride(connection.providerId, { baseUrl: connection.baseUrl, protocol: connection.protocol ?? 'openai',
      models: [connection.model], flagshipModel: connection.model, enabled: true });
    report.route = { providerId: connection.providerId, model: connection.model };
  }
  for (const current of mode === 'both' ? ['mechanical', 'model'] : [mode]) {
    const rows = []; report.modes[current] = { rows, quality: null };
    saveModelRoutingConfig({ failoverEnabled: false, providerOrder: connection ? [connection.providerId] : [], modelOrder: {}, strategy: 'standard',
      ...(current === 'model' && connection ? { cheapModel: { providerId: connection.providerId, model: connection.model } } : {}) });
    for (const fixture of suite) {
      let row = { fixtureId: fixture.id, fixtureSha256: fixture.fixtureSha256, pathExecuted: false, quality: applyReview(fixture, '', undefined) };
      if (stopRequests) row.error = 'SKIPPED_AFTER_SECURITY_FAILURE';
      else if (current === 'model' && !connection) row.error = 'MODEL_CONNECTION_NOT_PROVIDED';
      else {
        const records = fixture.messages.flatMap(messageMemoryRecords), statuses = [], usage = [];
        try {
          const begin = performance.now();
          const memory = await runBigCompaction(undefined, records, {
            providerId: connection?.providerId ?? 'offline-eval', model: connection?.model ?? 'none', apiKey: connection?.apiKey,
            onStatus: status => statuses.push(status), onUsage: result => usage.push({ providerId: result.providerId, model: result.model, usage: result.usage }),
          });
          // 敏感正文在成为证据行或落盘之前拒绝。不可保存敏感异常消息。
          safeJson({ memory, usage, statuses }, secrets());
          row.elapsedMs = Math.round(performance.now() - begin);
          row.memory = memory.text; row.memorySha256 = hash(memory.text); row.memoryChars = memory.text.length;
          row.degraded = memory.degraded; row.statuses = statuses; row.usage = usage;
          row.pathExecuted = current === 'mechanical' ? memory.degraded && statuses.includes('fallback') && usage.length === 0
            : !memory.degraded && statuses.includes('completed') && usage.length === 1
              && usage[0].providerId === connection.providerId && usage[0].model === connection.model;
          if (!row.pathExecuted) row.error = 'REQUEST_FELL_BACK_OR_ROUTE_MISMATCH';
          assert.ok(memory.text.length > 0 && memory.text.length <= MEMORY_MAX_CHARS);
          row.literal = literalMetrics(fixture, memory.text);
          if (current === 'mechanical') {
            row.provenance = auditMechanical(memory.text, records);
            if (!row.provenance.provenanceVerified) row.error = 'MECHANICAL_PROVENANCE_FAILED';
          }
          if (current === 'model' && probesRequested && row.pathExecuted) probeMemories.set(fixture.id, memory.text);
        } catch (error) {
          const refused = error?.message === 'SECRET_IN_OUTPUT_REFUSED';
          if (refused) stopRequests = true;
          row = { fixtureId: fixture.id, fixtureSha256: fixture.fixtureSha256, pathExecuted: false,
            quality: applyReview(fixture, '', undefined), error: refused ? 'SECRET_IN_OUTPUT_REFUSED' : 'EVALUATION_FAILED' };
        }
      }
      rows.push(row);
      const name = `${current}-${fixture.id}.json`, file = path.join(output, name);
      writeEvidence(file, row, secrets()); report.rowFiles[name] = hash(readFileSync(file));
      console.log(JSON.stringify({ mode: current, fixtureId: fixture.id, pathExecuted: row.pathExecuted, literalRecallLowerBound: row.literal?.literalRecallLowerBound, error: row.error ?? null }));
    }
    report.modes[current].quality = judgeQuality(rows, current);
  }
  if (probesRequested) {
    const jobs = plannedProbeJobs;
    let eligible = [];
    try {
      eligible = suite.filter(fixture => probeMemories.has(fixture.id));
      const probeTimeoutMs = 30_000;
      const batch = await executeProbeBatch(suite, probeMemories, jobs, async ({ memory, question }) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException('Memory probe timeout', 'TimeoutError')), probeTimeoutMs);
        try {
          const result = await streamChatDetailed(connection.providerId, connection.model,
            [{ role: 'system', content: '只根据给定记忆回答用户的问题。不要使用外部知识；不知道时只回答“未知”。' },
              { role: 'user', content: JSON.stringify({ memory, question }) }], () => undefined, controller.signal, [], connection.apiKey,
            undefined, undefined, { singleProvider: true, maxAttempts: 1, maxOutputTokens: 256, probe: true,
              onRequestCompleted: event => accountRequestUsage(event, 'memory') });
          safeJson({ text: result.text }, secrets());
          return result.text;
        } finally { clearTimeout(timer); }
      }, { stopRequests });
      report.probeResults = batch;
      report.probeExecution = batch.failed > 0 || batch.notAttempted > 0 || batch.attempted !== jobs.length
        || eligible.length !== suite.length ? 'partial' : 'completed';
    } catch {
      recordProbeFailure(report, suite, jobs);
    }
  }
  report.sourceUnchanged = report.sourceCommit === git('rev-parse', 'HEAD') && sourceFiles.every(url => hash(readFileSync(url)) === sourceHashes[url.href]);
  report.executionPassed = report.sourceUnchanged && Object.values(report.modes).every(m => m.rows.length === 10 && m.rows.every(r => r.pathExecuted && !r.error));
  report.qualityPassed = report.executionPassed && mode === 'both' && Object.values(report.modes).every(m => m.quality.status === 'passed');
} catch {
  report.error = 'RUN_SETUP_OR_EVIDENCE_FAILED'; report.executionPassed = false; report.qualityPassed = false;
  if (probesRequested && report.probeExecution === 'pending') {
    recordProbeFailure(report, suite, plannedProbeJobs, 'PROBE_NOT_REACHED', 'partial');
  }
}
finally {
  try { report.finishedAt = new Date().toISOString(); writeEvidence(path.join(output, 'report.json'), report, secrets()); }
  finally { storage.clear(); if (connection) connection.apiKey = ''; if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage; }
}
console.log(JSON.stringify({ output, executionPassed: report.executionPassed, qualityPassed: report.qualityPassed }));
// 0=完整双路径质量达标；1=执行失败；2=执行完成但质量未复核/未达标。
process.exitCode = !report.executionPassed ? 1 : report.qualityPassed ? 0 : 2;
