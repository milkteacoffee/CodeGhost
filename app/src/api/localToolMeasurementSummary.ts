import type { MeasurementActivity, MeasurementCost, MeasurementEvent, MeasurementJournal, MeasurementPeriod,
  MeasurementPhase, MeasurementSummary, MeasurementTotals } from './localToolMeasurementTypes';

export function measurementActivities(journal: MeasurementJournal): MeasurementActivity[] {
  const grouped = new Map<string, MeasurementEvent[]>();
  for (const event of journal.events) {
    const group = grouped.get(event.activityId) ?? []; group.push(event); grouped.set(event.activityId, group);
  }
  return [...grouped.values()].map(events => {
    const start = events.find(event => event.kind === 'start')!;
    if (start.kind !== 'start') throw new Error('度量缺少起点');
    const finish = events.find(event => event.kind === 'finish');
    const close = events.find(event => event.kind === 'close');
    const annotations = events.filter(event => event.kind === 'annotation');
    return { start, finish, close, annotations, annotation: annotations.at(-1),
      actions: events.filter(event => event.kind === 'action'), attempts: events.filter(event => event.kind === 'modelAttempt'),
      requests: events.filter(event => event.kind === 'request'),
      status: finish?.status ?? (close ? 'stopped' : 'running'), durationMs: finish?.durationMs ?? close?.durationMs ?? null };
  });
}
export function measurementActivityCost(activity: MeasurementActivity): MeasurementCost {
  const cost: MeasurementCost = { actualCny: 0, estimatedCny: 0, unknownComponents: 0, estimatedComponents: 0 };
  const annotation = activity.annotation;
  if (annotation && annotation.modelBasis !== 'unknown') {
    cost[annotation.modelBasis === 'invoice' ? 'actualCny' : 'estimatedCny'] += annotation.modelCny!;
    cost.estimatedComponents += Number(annotation.modelBasis === 'estimate');
  } else {
    for (const request of activity.requests) {
      if (request.estimatedCny === null) cost.unknownComponents += 1;
      else { cost.estimatedCny += request.estimatedCny; cost.estimatedComponents += 1; }
    }
    cost.unknownComponents += activity.attempts.filter(attempt => !activity.requests.some(request => request.attemptId === attempt.id)).length;
  }
  if (annotation && annotation.otherBasis !== 'unknown') {
    cost[annotation.otherBasis === 'invoice' ? 'actualCny' : 'estimatedCny'] += annotation.otherCny!;
    cost.estimatedComponents += Number(annotation.otherBasis === 'estimate');
  } else cost.unknownComponents += 1;
  return cost;
}
function emptyTotals(): MeasurementTotals {
  return { activities: 0, succeeded: 0, failed: 0, cancelled: 0, stopped: 0, running: 0,
    failures: 0, stopRequests: 0, ruleEdits: 0, versionSwitches: 0, observedMs: 0, unknownDurations: 0,
    humanMinutes: 0, helpMinutes: 0, unknownHuman: 0, unknownHelp: 0, correct: 0, incorrect: 0, unreviewed: 0,
    independentCorrectReuses: 0, modelRequests: 0, unknownAttempts: 0,
    actualCny: 0, estimatedCny: 0, unknownComponents: 0, estimatedComponents: 0 };
}
function addActivity(total: MeasurementTotals, activity: MeasurementActivity) {
  const annotation = activity.annotation; const cost = measurementActivityCost(activity);
  total.activities += 1; total[activity.status] += 1;
  total.observedMs += activity.durationMs ?? 0; total.unknownDurations += Number(activity.durationMs === null);
  total.failures += activity.actions.filter(event => event.action === 'failure').length;
  total.stopRequests += activity.actions.filter(event => event.action === 'stopRequested').length;
  total.ruleEdits += activity.actions.filter(event => event.action === 'ruleEdit').length;
  total.versionSwitches += activity.actions.filter(event => event.action === 'versionSwitch').length;
  total.humanMinutes += annotation?.humanMinutes ?? 0; total.helpMinutes += annotation?.helpMinutes ?? 0;
  total.unknownHuman += Number(annotation?.humanMinutes == null); total.unknownHelp += Number(annotation?.helpMinutes == null);
  total.correct += Number(annotation?.correctness === 'correct'); total.incorrect += Number(annotation?.correctness === 'incorrect');
  total.unreviewed += Number(!annotation || annotation.correctness === 'unknown');
  total.independentCorrectReuses += Number(activity.start.phase === 'reuse' && activity.status === 'succeeded'
    && annotation?.correctness === 'correct' && annotation.independence === 'independent' && annotation.helpMinutes === 0);
  total.modelRequests += activity.requests.length;
  total.unknownAttempts += activity.attempts.filter(attempt => !activity.requests.some(request => request.attemptId === attempt.id)).length;
  total.actualCny += cost.actualCny; total.estimatedCny += cost.estimatedCny; total.unknownComponents += cost.unknownComponents;
  total.estimatedComponents += cost.estimatedComponents;
}
export function summarizeMeasurements(journal: MeasurementJournal, period: MeasurementPeriod, toolId?: string): MeasurementSummary {
  if (!Number.isSafeInteger(period.from) || !Number.isSafeInteger(period.to) || period.from < 0 || period.to <= period.from) {
    throw new Error('统计期间必须是明确的 UTC 起止时间，结束严格晚于开始。');
  }
  const phases: Record<MeasurementPhase, MeasurementTotals> = { creation: emptyTotals(), reuse: emptyTotals(), maintenance: emptyTotals() };
  const total = emptyTotals();
  for (const activity of measurementActivities(journal)) {
    if (activity.start.at < period.from || activity.start.at >= period.to
      || toolId && (activity.finish?.toolId ?? activity.start.toolId) !== toolId) continue;
    addActivity(phases[activity.start.phase], activity); addActivity(total, activity);
  }
  const correct = phases.reuse.independentCorrectReuses;
  const status = !correct ? 'noSuccess' : total.unknownComponents || total.running ? 'incomplete'
    : total.estimatedComponents ? 'estimate' : 'actual';
  return { period: { ...period }, phases, total,
    perCorrectReuse: { status, knownCny: correct ? (total.actualCny + total.estimatedCny) / correct : null } };
}
