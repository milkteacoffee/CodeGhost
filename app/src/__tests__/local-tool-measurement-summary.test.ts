import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measurementActivities, measurementActivityCost, summarizeMeasurements } from '../api/localToolMeasurementSummary';
import { exportMeasurements, MEASUREMENT_EXPORT_NOTICE } from '../api/localToolMeasurementExport';
import { parseMeasurementJournal } from '../api/localToolMeasurementPolicy';
import { annotationEvent, finishEvent, journalOf, requestEvent, startEvent } from './local-tool-measurement.fixture';
const period = { from: 100, to: 1000 };
const attempt = { kind: 'modelAttempt', id: 'attempt-1', activityId: 'activity-1', at: 120 } as const;

test('engine success is not human correctness; zero success is never divided', () => {
  const result = summarizeMeasurements(journalOf(startEvent(), finishEvent()), period);
  assert.equal(result.total.succeeded, 1); assert.equal(result.total.unreviewed, 1);
  assert.equal(result.total.correct, 0); assert.equal(result.total.unknownHuman, 1); assert.equal(result.total.unknownHelp, 1);
  assert.equal(result.perCorrectReuse.status, 'noSuccess'); assert.equal(result.perCorrectReuse.knownCny, null);
  assert.equal(result.total.unknownComponents, 1);
});
test('human invoice override replaces estimates without changing original events or double-charging', () => {
  const journal = journalOf(startEvent(), attempt, requestEvent(), finishEvent(), annotationEvent({ modelCny: 3, modelBasis: 'invoice', otherCny: 2 }));
  const result = summarizeMeasurements(journal, period);
  assert.equal(result.total.actualCny, 5); assert.equal(result.total.estimatedCny, 0); assert.equal(result.total.unknownComponents, 0);
  assert.equal(result.phases.reuse.independentCorrectReuses, 1); assert.equal(result.perCorrectReuse.status, 'actual');
  assert.equal(result.perCorrectReuse.knownCny, 5); assert.equal(result.total.humanMinutes, 2);
  assert.equal(journal.events.find(event => event.kind === 'request')!.estimatedCny, 1);
  const estimate = summarizeMeasurements(journalOf(startEvent(), finishEvent(), annotationEvent({ modelBasis: 'estimate', modelCny: 0 })), period);
  assert.equal(estimate.perCorrectReuse.status, 'estimate'); assert.equal(estimate.perCorrectReuse.knownCny, 0);
});
test('failure, cancelled and unresolved attempts cost real money or remain unknown', () => {
  for (const outcome of ['failure', 'cancelled'] as const) {
    const journal = journalOf(startEvent(), attempt, requestEvent({ outcome, estimatedCny: null }),
      finishEvent({ status: outcome === 'failure' ? 'failed' : 'cancelled' }), annotationEvent({ modelCny: 4, modelBasis: 'invoice' }));
    assert.equal(summarizeMeasurements(journal, period).total.actualCny, 4);
    assert.equal(summarizeMeasurements(journal, period).total.independentCorrectReuses, 0);
  }
  const activity = measurementActivities(journalOf(startEvent(), attempt))[0];
  assert.deepEqual(measurementActivityCost(activity), { actualCny: 0, estimatedCny: 0, unknownComponents: 2, estimatedComponents: 0 });
  assert.equal(summarizeMeasurements(journalOf(startEvent(), attempt), period).total.unknownAttempts, 1);
  const uncertain = summarizeMeasurements(journalOf(startEvent(), attempt, requestEvent({ estimatedCny: null }), finishEvent(), annotationEvent({ otherCny: null, otherBasis: 'unknown' })), period);
  assert.equal(uncertain.perCorrectReuse.status, 'incomplete'); assert.equal(uncertain.total.unknownComponents, 2);
});
test('phases and versions remain distinct; activity start chooses UTC period, late receipt belongs to original', () => {
  const journal = journalOf(startEvent(), attempt, finishEvent(), requestEvent({ at: 1500 }), annotationEvent(),
    startEvent({ id: 's2', activityId: 'a2', at: 999, phase: 'maintenance', version: 2 }),
    { kind: 'close', id: 'c2', activityId: 'a2', at: 1200, durationMs: 201 },
    { kind: 'action', id: 'f2', activityId: 'a2', at: 1000, action: 'failure', sourceId: null, fromId: null, toId: null },
    { kind: 'action', id: 'e2', activityId: 'a2', at: 1001, action: 'ruleEdit', sourceId: null, fromId: null, toId: null },
    { kind: 'action', id: 'v2', activityId: 'a2', at: 1002, action: 'versionSwitch', sourceId: 'source', fromId: 'old', toId: 'new' },
    { kind: 'action', id: 'p2', activityId: 'a2', at: 1003, action: 'stopRequested', sourceId: null, fromId: null, toId: null },
    startEvent({ id: 's3', activityId: 'a3', at: 1000, phase: 'creation' }));
  const result = summarizeMeasurements(journal, period);
  assert.equal(result.total.activities, 2); assert.equal(result.total.modelRequests, 1); assert.equal(result.total.estimatedCny, 1);
  assert.equal(result.phases.maintenance.stopped, 1); assert.equal(result.total.failures, 1); assert.equal(result.total.ruleEdits, 1);
  assert.equal(result.total.versionSwitches, 1); assert.equal(result.total.stopRequests, 1);
  assert.equal(summarizeMeasurements(journal, { from: 1000, to: 2000 }).total.activities, 1);
  assert.equal(summarizeMeasurements(journal, period, 'not-the-tool').total.activities, 0);
  assert.equal(summarizeMeasurements(journal, period, 'private-client-tool').total.activities, 2);
  const running = summarizeMeasurements(journalOf(startEvent(), finishEvent(), annotationEvent(), startEvent({ id: 's2', activityId: 'a2' })), period);
  assert.equal(running.perCorrectReuse.status, 'incomplete'); assert.equal(running.total.unknownDurations, 1);
});
test('assisted/takeover/incorrect and amendments are retained but not independent correct reuse', () => {
  for (const independence of ['unknown', 'assisted', 'takeover'] as const) {
    const result = summarizeMeasurements(journalOf(startEvent(), finishEvent(), annotationEvent({ independence })), period);
    assert.equal(result.total.independentCorrectReuses, 0); assert.equal(result.total.correct, 1);
  }
  for (const helpMinutes of [null, 1]) {
    assert.equal(summarizeMeasurements(journalOf(startEvent(), finishEvent(), annotationEvent({ helpMinutes })), period).total.independentCorrectReuses, 0);
  }
  const journal = journalOf(startEvent(), finishEvent(), annotationEvent(), annotationEvent({ id: 'a2', supersedes: 'annotation-1', at: 500,
    correctness: 'incorrect', humanMinutes: 9, helpMinutes: 8 }));
  const result = summarizeMeasurements(journal, period);
  assert.equal(result.total.correct, 0); assert.equal(result.total.incorrect, 1); assert.equal(result.total.humanMinutes, 9); assert.equal(result.total.helpMinutes, 8);
  assert.equal(measurementActivities(journal)[0].annotations.length, 2);
  for (const bad of [{ from: -1, to: 1 }, { from: 1, to: 1 }, { from: 0.5, to: 10 }, { from: 0, to: Infinity }]) {
    assert.throws(() => summarizeMeasurements(journal, bad), /UTC/);
  }
});
test('all phases including failed costs contribute to each correct reuse numerator', () => {
  const journal = journalOf(startEvent(), finishEvent(), annotationEvent(),
    startEvent({ id: 's2', activityId: 'a2', phase: 'creation' }), finishEvent({ id: 'f2', activityId: 'a2', status: 'failed', sourceId: 'different' }),
    annotationEvent({ id: 'a2', activityId: 'a2', correctness: 'incorrect', modelCny: 7, modelBasis: 'invoice' }));
  const result = summarizeMeasurements(journal, period);
  assert.equal(result.phases.creation.failed, 1); assert.equal(result.perCorrectReuse.knownCny, 7);
});
test('export removes paths/names/provider/sample/actor identities, retains source lineage and late events', () => {
  const journal = journalOf(startEvent({ toolId: 'D:/PRIVATE_CLIENT.csv', sessionId: 'SECRET_SESSION' }), attempt,
    requestEvent(), finishEvent(), annotationEvent(), annotationEvent({ id: 'a2', at: 500, supersedes: 'annotation-1' }),
    { kind: 'action', id: 'change', activityId: 'activity-1', at: 550, action: 'versionSwitch', sourceId: 'secret-change', fromId: 'SECRET_V1', toId: 'SECRET_V2' },
    { kind: 'close', id: 'close', activityId: 'activity-1', at: 600, durationMs: 500 },
    startEvent({ id: 'out', activityId: 'outside', at: 2000 }));
  const text = exportMeasurements(journal, period, 3000); const exported = JSON.parse(text);
  assert.equal(exported.notice, MEASUREMENT_EXPORT_NOTICE); assert.equal(exported.researchStatus, 'not_run');
  for (const secret of ['PRIVATE', 'SECRET', 'private-', 'secret-', 'D:/', 'outside']) assert.ok(!text.includes(secret), secret);
  assert.equal(exported.journal.events.length, 8); assert.equal(exported.summary.total.modelRequests, 1);
  assert.doesNotThrow(() => parseMeasurementJournal(JSON.stringify(exported.journal)));
  assert.equal(exported.journal.events[5].supersedes, exported.journal.events[4].id);
  assert.equal(exported.journal.events[2].attemptId, exported.journal.events[1].id);
  const minimal = JSON.parse(exportMeasurements(journalOf(startEvent({ registrationId: null, version: null }), finishEvent({ registrationId: null, sourceId: null })), period, 3000));
  assert.equal(minimal.journal.events[1].sourceId, null);
});
