import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendMeasurementEvent, parseMeasurementJournal, validateMeasurementAnnotation } from '../api/localToolMeasurementPolicy';
import { createMeasurementStore } from '../api/localToolMeasurementStore';
import { MAX_MEASUREMENT_BYTES, MAX_MEASUREMENT_EVENTS, type MeasurementEvent } from '../api/localToolMeasurementTypes';
import { annotationEvent, finishEvent, journalOf, measurementFixture, requestEvent, startEvent } from './local-tool-measurement.fixture';

const attempt = { kind: 'modelAttempt', id: 'attempt-1', activityId: 'activity-1', at: 120 } as const;
const raw = (...events: MeasurementEvent[]) => JSON.stringify(journalOf(...events));
test('strict schema accepts lifecycle and append-only sourced amendments, never rewrites originals', () => {
  assert.deepEqual(parseMeasurementJournal(null), journalOf());
  const events: MeasurementEvent[] = [startEvent(), attempt, requestEvent(), finishEvent(),
    { kind: 'action', id: 'action-1', activityId: 'activity-1', at: 210, action: 'versionSwitch', sourceId: 'change', fromId: 'v1', toId: 'v2' },
    { kind: 'close', id: 'close-1', activityId: 'activity-1', at: 250, durationMs: 150 }, annotationEvent(),
    annotationEvent({ id: 'annotation-2', supersedes: 'annotation-1', at: 301, correctness: 'incorrect' })];
  let value: string | null = null;
  for (const event of events) value = appendMeasurementEvent(value, event);
  assert.deepEqual(parseMeasurementJournal(value), journalOf(...events));
  assert.equal(appendMeasurementEvent(value, events.at(-1)!), value);
  assert.throws(() => appendMeasurementEvent(value, annotationEvent({ id: 'annotation-2', supersedes: 'annotation-1', correctness: 'correct' })), /冲突/);
});
test('rejects corrupt fields, hidden content, unsupported versions and unsafe numbers', () => {
  const corrupt: unknown[] = [[], 1, null, { schemaVersion: 2, events: [] }, { schemaVersion: 1 },
    { schemaVersion: 1, events: [], private: 'secret' }, { schemaVersion: 1, events: 'events' }];
  for (const value of corrupt) assert.throws(() => parseMeasurementJournal(JSON.stringify(value)));
  assert.throws(() => parseMeasurementJournal('not json'));
  assert.throws(() => parseMeasurementJournal(' '.repeat(MAX_MEASUREMENT_BYTES + 1)));
  const variants: unknown[] = [null, [], { ...startEvent(), body: 'secret' }, { ...startEvent(), id: '' },
    { ...startEvent(), id: 'x'.repeat(257) }, { ...startEvent(), id: 'bad\nname' }, { ...startEvent(), at: -1 },
    { ...startEvent(), toolId: '' }, { ...startEvent(), registrationId: 1 }, { ...startEvent(), version: 0 },
    { ...startEvent(), version: 100 }, { ...startEvent(), phase: 'unsupported' }, { ...startEvent(), sessionId: '' },
    { ...startEvent(), kind: 'exec' }, { ...finishEvent(), status: 'running' }, { ...finishEvent(), durationMs: -1 },
    { ...finishEvent(), sourceId: 1 }, { ...attempt, kind: 'close', durationMs: -1 },
    { ...requestEvent(), durationMs: -1 }, { ...requestEvent(), inputTokens: 1.2 }, { ...requestEvent(), outputTokens: -1 },
    { ...requestEvent(), attemptId: '' }, { ...requestEvent(), requestId: '' }, { ...requestEvent(), outcome: 'unknown' },
    { ...requestEvent(), usageSource: 'bill' }, { ...requestEvent(), estimatedCny: -1 },
    { ...requestEvent(), outcome: 'failure', estimatedCny: 0 },
    { kind: 'action', id: 'x', activityId: 'activity-1', at: 200, action: 'unknown', sourceId: null, fromId: null, toId: null },
    { kind: 'action', id: 'x', activityId: 'activity-1', at: 200, action: 'versionSwitch', sourceId: null, fromId: 'v1', toId: 'v2' }];
  for (const value of variants) assert.throws(() => parseMeasurementJournal(JSON.stringify(journalOf(startEvent(), value as MeasurementEvent))), JSON.stringify(value));
  assert.doesNotThrow(() => parseMeasurementJournal(raw(startEvent({ registrationId: null, version: null }))));
});
test('human time, correctness and amounts require valid explicit source and basis', () => {
  const variants = [{ correctness: 'yes' }, { independence: 'yes' }, { humanMinutes: -1 }, { helpMinutes: -1 },
    { source: 'automatic' }, { actorCode: '' }, { referenceCode: '' }, { modelBasis: 'actual' },
    { modelCny: 0 }, { otherBasis: 'invoice', otherCny: null }, { modelBasis: 'invoice', modelCny: null },
    { otherBasis: 'estimate', otherCny: -1 }, { supersedes: 1 }];
  for (const patch of variants) assert.throws(() => parseMeasurementJournal(raw(startEvent(), annotationEvent(patch as never))));
  assert.throws(() => validateMeasurementAnnotation(annotationEvent({ modelCny: NaN, modelBasis: 'estimate' })));
  assert.throws(() => validateMeasurementAnnotation(annotationEvent({ helpMinutes: Infinity })));
  assert.doesNotThrow(() => validateMeasurementAnnotation(annotationEvent({ modelCny: 0, modelBasis: 'estimate' })));
});
test('deduplicates identities, rejects orphan/late conflicting terminals and stale annotations', () => {
  const variants: MeasurementEvent[][] = [
    [startEvent(), startEvent()], [startEvent(), startEvent({ id: 'start-2' })], [finishEvent()],
    [startEvent(), finishEvent({ at: 99 })], [startEvent(), finishEvent(), finishEvent({ id: 'other' })],
    [startEvent(), { kind: 'close', id: 'c1', activityId: 'activity-1', at: 200, durationMs: 100 },
      { kind: 'close', id: 'c2', activityId: 'activity-1', at: 201, durationMs: 101 }],
    [startEvent(), requestEvent()], [startEvent(), attempt, requestEvent(), requestEvent({ id: 'request-2' })],
    [startEvent(), annotationEvent(), annotationEvent({ id: 'a2', supersedes: null })],
    [startEvent(), annotationEvent({ supersedes: 'missing' })],
    [startEvent(), finishEvent(), startEvent({ id: 's2', activityId: 'a2' }), finishEvent({ id: 'f2', activityId: 'a2' })],
  ];
  for (const events of variants) assert.throws(() => parseMeasurementJournal(raw(...events)));
  assert.doesNotThrow(() => parseMeasurementJournal(raw(startEvent(), attempt, finishEvent(), requestEvent({ at: 500 }))));
});
test('caps are explicit, corruption remains intact and no oldest-record eviction occurs', () => {
  const events: MeasurementEvent[] = [startEvent(), ...Array.from({ length: MAX_MEASUREMENT_EVENTS - 1 }, (_, index) => ({
    kind: 'action', id: 'action-' + index, activityId: 'activity-1', at: 200, action: 'failure', sourceId: null, fromId: null, toId: null,
  } as const))];
  assert.throws(() => appendMeasurementEvent(raw(...events), finishEvent()), /4000/);
  assert.throws(() => parseMeasurementJournal(raw(...events, finishEvent())));
  const huge = events.map(event => ({ ...event, id: 'x'.repeat(240) + event.id, activityId: 'a'.repeat(240) }));
  assert.throws(() => appendMeasurementEvent(raw(...huge), finishEvent()));
});
test('storage CAS retries preserve concurrent changes and surface exhaustion/read failure', async () => {
  const setup = measurementFixture(); setup.fixture.conflicts = 3;
  await setup.store.append(startEvent()); assert.equal(setup.fixture.writes, 1);
  await setup.store.append(startEvent()); assert.equal(setup.fixture.writes, 1);
  setup.fixture.conflicts = 4; await assert.rejects(setup.store.append(finishEvent()), /并发冲突/);
  assert.equal(setup.getJournal().events.length, 1);
  setup.fixture.blocked = true; await assert.rejects(setup.store.read()); await assert.rejects(setup.store.append(finishEvent()));
  setup.fixture.blocked = false; setup.setRaw('{broken'); await assert.rejects(setup.store.read());
});
test('two concurrent appenders merge by CAS rather than overwriting one another', async () => {
  const setup = measurementFixture(); await setup.store.append(startEvent());
  await Promise.all([setup.store.append({ ...attempt, id: 'attempt-2' }), setup.store.append(attempt)]);
  assert.deepEqual(new Set(setup.getJournal().events.map(event => event.id)), new Set(['start-1', 'attempt-1', 'attempt-2']));
});
test('headless default storage fails visibly rather than reading ambient user data', async () => {
  await assert.rejects(createMeasurementStore().read(), /headless/);
});
