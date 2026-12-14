import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const UNKNOWN_ANSWER = /^(?:unknown|i don't know|无法确定|未知)[.!。！]?$/i;

export function selectProbeJobs(fixtures, probes, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !fixtures.length || !probes.length
    || limit > fixtures.length * probes.length) {
    throw new Error('INVALID_PROBE_LIMIT');
  }
  const jobs = [];
  const fixtureCount = fixtures.length;
  for (let index = 0; index < limit; index += 1) {
    const fixtureIndex = index % fixtureCount;
    const round = Math.floor(index / fixtureCount);
    const probeIndex = (round + fixtureIndex) % probes.length;
    jobs.push({ fixtureId: fixtures[fixtureIndex].id, probe: probes[probeIndex] });
  }
  return jobs;
}

export function classifyProbeAnswer(fixture, probe, answer) {
  const fact = fixture.facts.find(item => item.id === probe.id);
  if (!fact || fact.category !== probe.category || typeof answer !== 'string') throw new Error('INVALID_PROBE_RESULT');
  const outcome = answer === fact.value ? 'exact_match'
    : UNKNOWN_ANSWER.test(answer.trim()) ? 'unknown' : 'incorrect';
  return { probeId: probe.id, category: probe.category, outcome, answerSha256: digest(answer) };
}

export function scoreProbeResults(results) {
  const evaluated = results.filter(result => result.outcome !== 'request_failed');
  const exactMatches = evaluated.filter(result => result.outcome === 'exact_match').length;
  return {
    attempted: results.length,
    evaluated: evaluated.length,
    exactMatches,
    unknown: evaluated.filter(result => result.outcome === 'unknown').length,
    incorrect: evaluated.filter(result => result.outcome === 'incorrect').length,
    failed: results.length - evaluated.length,
    exactMatchRate: evaluated.length ? exactMatches / evaluated.length : null,
  };
}

export function summarizeProbeBatch(fixtures, jobs, results, stoppedAfterFailure) {
  const perFixture = Object.fromEntries(fixtures.map(fixture => {
    const planned = jobs.filter(job => job.fixtureId === fixture.id).length;
    const attempted = results.filter(result => result.fixtureId === fixture.id);
    const scored = scoreProbeResults(attempted);
    return [fixture.id, { planned, ...scored, notAttempted: planned - attempted.length,
      results: attempted.map(({ fixtureId: _fixtureId, ...result }) => result) }];
  }));
  return { ...scoreProbeResults(results), planned: jobs.length, notAttempted: jobs.length - results.length, stoppedAfterFailure, perFixture };
}

export function recordProbeFailure(report, fixtures, jobs, code = 'PROBE_EXECUTION_FAILED', status = 'failed') {
  report.probeExecution = status;
  report.probeResults = { ...summarizeProbeBatch(fixtures, jobs, [], false), error: code };
  return report;
}

export async function executeProbeBatch(fixtures, memories, jobs, responder, { stopRequests = false } = {}) {
  if (!Array.isArray(fixtures) || !Array.isArray(jobs) || jobs.length > 200 || typeof responder !== 'function') {
    throw new Error('INVALID_PROBE_INPUT');
  }
  if (!(memories instanceof Map) || jobs.some(job => !job || typeof job.fixtureId !== 'string'
    || !job.probe || typeof job.probe.id !== 'string' || typeof job.probe.category !== 'string'
    || typeof job.probe.question !== 'string' || !job.probe.question.trim())) {
    throw new Error('INVALID_PROBE_INPUT');
  }
  const byId = new Map(fixtures.map(fixture => [fixture.id, fixture]));
  for (const job of jobs) {
    const fixture = byId.get(job.fixtureId);
    if (!fixture) throw new Error('INVALID_PROBE_INPUT');
    const fact = fixture.facts.find(item => item.id === job.probe.id);
    if (!fact || fact.category !== job.probe.category) throw new Error('INVALID_PROBE_INPUT');
  }
  if (stopRequests) return { ...summarizeProbeBatch(fixtures, jobs, [], true), error: 'SKIPPED_AFTER_SECURITY_FAILURE' };
  const results = [];
  let stoppedAfterFailure = false;
  for (const job of jobs) {
    const fixture = byId.get(job.fixtureId);
    const memory = memories.get(job.fixtureId);
    if (typeof memory !== 'string' || !memory.trim()) continue;
    try {
      const answer = await responder({ memory, question: job.probe.question, probe: job.probe, fixtureId: job.fixtureId });
      results.push({ fixtureId: job.fixtureId, ...classifyProbeAnswer(fixture, job.probe, answer) });
    } catch {
      results.push({ fixtureId: job.fixtureId, probeId: job.probe.id, category: job.probe.category, outcome: 'request_failed' });
      stoppedAfterFailure = true;
      break;
    }
  }
  return summarizeProbeBatch(fixtures, jobs, results, stoppedAfterFailure);
}
