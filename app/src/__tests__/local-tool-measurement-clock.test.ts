import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMeasurementCapture } from '../api/localToolMeasurementCapture';
import { exportMeasurements } from '../api/localToolMeasurementExport';
import { parseMeasurementJournal } from '../api/localToolMeasurementPolicy';
import { measurementActivities, summarizeMeasurements } from '../api/localToolMeasurementSummary';
import { annotationEvent, measurementFixture } from './local-tool-measurement.fixture';

const identity = { toolId: 'clock-tool', registrationId: 'clock-version', version: 1 };
const observation = { requestId: 'clock-request', providerId: 'synthetic-provider', model: 'synthetic-model',
  probe: false, outcome: 'success' as const, durationMs: 12, usage: { inputTokens: 10, outputTokens: 5 } };
const period = { from: 0, to: 100000 };
function clockFixture() {
  const setup = measurementFixture();
  const clock = { wall: 1000, elapsed: 100 };
  const capture = createMeasurementCapture({ store: setup.store, now: () => clock.wall,
    elapsedNow: () => clock.elapsed, id: () => 'clock-' + (++setup.fixture.sequence),
    warn: warning => setup.fixture.warnings.push(warning) });
  return { ...setup, clock, capture };
}

for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
  test('clock rollback retains actions and ' + status + ' terminal without persistence warnings', async () => {
    const setup = clockFixture();
    setup.capture.start('creation', 'clock-session', identity);
    setup.clock.wall = 900; setup.clock.elapsed = 110;
    const attempt = setup.capture.attempt();
    setup.capture.action('failure'); setup.capture.action('stopRequested');
    setup.capture.request(attempt, observation);
    setup.clock.wall = 800; setup.clock.elapsed = 223.4;
    setup.capture.finish(status); setup.capture.finish(status); setup.capture.close();
    await setup.capture.flush();
    const activity = measurementActivities(setup.getJournal())[0];
    assert.equal(activity.status, status); assert.equal(activity.durationMs, 123);
    assert.equal(activity.requests.length, 1); assert.equal(activity.actions.length, 2);
    assert.equal(activity.attempts.length, 1);
    assert.ok(setup.getJournal().events.every(event => event.at >= activity.start.at));
    assert.deepEqual(setup.fixture.warnings, []);
    const summary = summarizeMeasurements(setup.getJournal(), period);
    assert.equal(summary.total[status], 1); assert.equal(summary.total.running, 0);
    assert.equal(summary.total.observedMs, 123); assert.equal(summary.total.modelRequests, 1);
  });
}
test('wall clock forward jump does not inflate elapsed duration', async () => {
  const setup = clockFixture();
  setup.capture.start('reuse', 'clock-session', identity);
  setup.clock.wall += 86400000; setup.clock.elapsed += 27.2;
  setup.capture.finish('succeeded'); await setup.capture.flush();
  const activity = measurementActivities(setup.getJournal())[0];
  assert.equal(activity.durationMs, 27); assert.equal(activity.finish?.at, setup.clock.wall);
  assert.equal(summarizeMeasurements(setup.getJournal(), period).total.observedMs, 27);
  assert.deepEqual(setup.fixture.warnings, []);
});
test('event time cannot move backwards after an earlier forward correction', async () => {
  const setup = clockFixture();
  setup.capture.start('maintenance', 'clock-session', identity);
  setup.clock.wall = 1200; setup.clock.elapsed = 120;
  setup.capture.action('ruleEdit');
  setup.clock.wall = 900; setup.clock.elapsed = 130;
  const attempt = setup.capture.attempt();
  setup.capture.request(attempt, observation);
  setup.capture.finish('failed'); await setup.capture.flush();
  const times = setup.getJournal().events.map(event => event.at);
  assert.deepEqual(times, [1000, 1200, 1200, 1200, 1200]);
  assert.equal(measurementActivities(setup.getJournal())[0].durationMs, 30);
  assert.deepEqual(setup.fixture.warnings, []);
});
test('close uses monotonic duration and late cancelled receipts stay on the old activity', async () => {
  const setup = clockFixture();
  setup.capture.start('creation', 'first-session', identity);
  const attempt = setup.capture.attempt();
  setup.clock.wall = 800; setup.clock.elapsed = 155;
  setup.capture.start('maintenance', 'second-session', { ...identity, version: 2 });
  setup.clock.wall = 700; setup.clock.elapsed = 180;
  setup.capture.request(attempt, { ...observation, outcome: 'cancelled', usage: undefined });
  setup.capture.finish('cancelled'); await setup.capture.flush();
  const activities = measurementActivities(setup.getJournal());
  assert.equal(activities[0].status, 'stopped'); assert.equal(activities[0].durationMs, 55);
  assert.equal(activities[0].requests[0].outcome, 'cancelled');
  assert.equal(activities[0].requests[0].at, 1000);
  assert.equal(activities[0].requests[0].estimatedCny, null);
  assert.equal(activities[1].start.at, 800); assert.equal(activities[1].durationMs, 25);
  assert.equal(activities[1].requests.length, 0); assert.equal(activities[1].finish?.version, 2);
  assert.deepEqual(setup.fixture.warnings, []);
});
test('duplicate late receipt keeps its original timestamp but different contents still conflict', async () => {
  const setup = clockFixture();
  setup.capture.start('creation', 'clock-session', identity);
  const attempt = setup.capture.attempt();
  setup.clock.wall = 900; setup.clock.elapsed = 110; setup.capture.close();
  setup.capture.request(attempt, observation); await setup.capture.flush();
  setup.clock.wall = 3000; setup.capture.request(attempt, observation); await setup.capture.flush();
  assert.equal(measurementActivities(setup.getJournal())[0].requests.length, 1);
  assert.deepEqual(setup.fixture.warnings, []);
  setup.capture.request(attempt, { ...observation, durationMs: 13 }); await setup.capture.flush();
  assert.equal(setup.fixture.warnings.length, 1);
  assert.equal(measurementActivities(setup.getJournal())[0].requests[0].durationMs, 12);
});
for (const [elapsed, expected] of [[100, 0], [101.49, 1], [101.5, 2], [99, 0]]) {
  test('elapsed millisecond boundary ' + elapsed + ' serializes as ' + expected, async () => {
    const setup = clockFixture();
    setup.capture.start('reuse', 'clock-session', identity);
    setup.clock.elapsed = elapsed; setup.capture.close(); await setup.capture.flush();
    assert.equal(measurementActivities(setup.getJournal())[0].durationMs, expected);
    assert.deepEqual(setup.fixture.warnings, []);
  });
}
test('no active activity remains a no-op even after clocks change', async () => {
  const setup = clockFixture(); setup.clock.wall = 900; setup.clock.elapsed = 999;
  assert.equal(setup.capture.attempt(), undefined);
  setup.capture.action('failure'); setup.capture.finish('failed'); setup.capture.close();
  setup.capture.request(undefined, observation); await setup.capture.flush();
  assert.deepEqual(setup.getJournal().events, []); assert.deepEqual(setup.fixture.warnings, []);
});
test('default elapsed clock remains independent of an injected wall clock', async () => {
  const setup = measurementFixture(); let wall = 1000;
  const capture = createMeasurementCapture({ store: setup.store, now: () => wall,
    id: () => 'default-' + (++setup.fixture.sequence), warn: warning => setup.fixture.warnings.push(warning) });
  capture.start('reuse', 'clock-session', identity); wall += 86400000;
  capture.close(); await capture.flush();
  const duration = measurementActivities(setup.getJournal())[0].durationMs!;
  assert.ok(duration >= 0 && duration < 10000); assert.ok(Number.isSafeInteger(duration));
  assert.deepEqual(setup.fixture.warnings, []);
});
test('annotation and revision survive rollback without overwriting the original events', async () => {
  const setup = clockFixture();
  setup.capture.start('reuse', 'clock-session', identity);
  setup.clock.wall = 1200; setup.clock.elapsed = 150;
  setup.capture.finish('succeeded'); await setup.capture.flush();
  const before = structuredClone(setup.getJournal().events);
  setup.fixture.now = 500;
  await setup.controller.annotate(before[0].activityId, annotationEvent(), null);
  assert.equal(setup.controller.getSnapshot().error, '');
  const first = measurementActivities(setup.getJournal())[0].annotation!;
  assert.equal(first.at, 1200);
  setup.fixture.now = 400;
  await setup.controller.annotate(before[0].activityId,
    annotationEvent({ correctness: 'incorrect', humanMinutes: 5 }), first.id);
  const activity = measurementActivities(setup.getJournal())[0];
  assert.equal(activity.annotations.length, 2); assert.equal(activity.annotation?.at, 1200);
  assert.equal(activity.annotation?.supersedes, first.id); assert.equal(activity.annotation?.correctness, 'incorrect');
  assert.deepEqual(setup.getJournal().events.slice(0, before.length), before);
  assert.deepEqual(activity.annotations[0], first);
});
test('a missing activity or corrupt storage is not repaired by the timestamp floor', async () => {
  const setup = measurementFixture();
  await setup.controller.annotate('missing', annotationEvent(), null);
  assert.ok(setup.controller.getSnapshot().error); assert.deepEqual(setup.getJournal().events, []);
  setup.setRaw('{broken'); await setup.controller.annotate('missing', annotationEvent(), null);
  assert.ok(setup.controller.getSnapshot().error);
  assert.throws(() => setup.getJournal());
});
test('clock-corrected journal summary and reviewed export agree and keep unknowns honest', async () => {
  const setup = clockFixture();
  setup.capture.start('reuse', 'clock-session', identity);
  setup.clock.wall = 900; setup.clock.elapsed = 140;
  setup.capture.finish('succeeded'); await setup.capture.flush();
  setup.fixture.now = 500;
  await setup.controller.annotate(setup.getJournal().events[0].activityId, annotationEvent(), null);
  setup.controller.setPeriod(period); await setup.controller.reviewExport();
  const reviewed = setup.controller.getSnapshot().exportReview!;
  assert.ok(reviewed); const exported = JSON.parse(reviewed);
  const journal = parseMeasurementJournal(JSON.stringify(exported.journal));
  assert.equal(exported.summary.total.succeeded, 1); assert.equal(exported.summary.total.running, 0);
  assert.equal(exported.summary.total.observedMs, 40);
  assert.equal(exported.summary.total.independentCorrectReuses, 1);
  assert.equal(exported.researchStatus, 'not_run');
  assert.deepEqual(exported.summary, summarizeMeasurements(journal, period));
  assert.ok(!reviewed.includes('clock-session')); assert.ok(!reviewed.includes('PRIVATE_ACTOR'));
  await setup.controller.export(reviewed, true);
  assert.equal(setup.fixture.exported.length, 1);
  assert.equal(setup.fixture.exported[0].content, reviewed);
  assert.match(setup.controller.getSnapshot().notice, /SHA-256/);
  const unreviewed = exportMeasurements(setup.getJournal(), { from: 0, to: 999 }, 500);
  assert.equal(JSON.parse(unreviewed).summary.total.activities, 0);
});
