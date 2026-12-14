import { createMeasurementStore } from '../api/localToolMeasurementStore';
import { appendMeasurementEvent, parseMeasurementJournal } from '../api/localToolMeasurementPolicy';
import { createMeasurementCapture } from '../api/localToolMeasurementCapture';
import { createLocalToolMeasurements } from '../api/localToolMeasurements';
import { emptyMeasurementAnnotation, type MeasurementAnnotation, type MeasurementEvent, type MeasurementFinish,
  type MeasurementJournal, type MeasurementRequest, type MeasurementStart } from '../api/localToolMeasurementTypes';
export const startEvent = (patch: Partial<MeasurementStart> = {}): MeasurementStart => ({
  kind: 'start', id: 'start-1', activityId: 'activity-1', at: 100, phase: 'reuse', sessionId: 'private-session',
  toolId: 'private-client-tool', registrationId: 'private-registration', version: 1, ...patch,
});
export const finishEvent = (patch: Partial<MeasurementFinish> = {}): MeasurementFinish => ({
  kind: 'finish', id: 'finish-1', activityId: 'activity-1', at: 200, toolId: 'private-client-tool',
  registrationId: 'private-registration', version: 1, status: 'succeeded', durationMs: 100, sourceId: 'private-run', ...patch,
});
export const annotationEvent = (patch: Partial<MeasurementAnnotation> = {}): MeasurementAnnotation => ({
  ...emptyMeasurementAnnotation(), kind: 'annotation', id: 'annotation-1', activityId: 'activity-1', at: 300,
  correctness: 'correct', independence: 'independent', humanMinutes: 2, helpMinutes: 0,
  source: 'observerRecord', actorCode: 'PRIVATE_ACTOR', referenceCode: 'PRIVATE_RECEIPT',
  otherCny: 0, otherBasis: 'invoice', supersedes: null, ...patch,
});
export const requestEvent = (patch: Partial<MeasurementRequest> = {}): MeasurementRequest => ({
  kind: 'request', id: 'request-1', activityId: 'activity-1', at: 150, attemptId: 'attempt-1',
  requestId: 'PRIVATE_REQUEST', outcome: 'success', durationMs: 10, inputTokens: 100, outputTokens: 20,
  estimatedCny: 1, usageSource: 'providerReported', ...patch,
});
export const journalOf = (...events: MeasurementEvent[]): MeasurementJournal => ({ schemaVersion: 1, events });
export function measurementFixture(initial: MeasurementJournal = journalOf()) {
  let raw: string | null = initial.events.length ? JSON.stringify(initial) : null;
  const fixture = { reads: 0, writes: 0, conflicts: 0, blocked: false, now: 1000, sequence: 0,
    warnings: [] as string[], exported: [] as Record<string, unknown>[], cancelled: false,
    failExport: false, gate: undefined as Promise<void> | undefined };
  const store = createMeasurementStore({ read: async () => {
    fixture.reads += 1; if (fixture.blocked) throw Error('fixture read failure'); return raw;
  }, exchange: async (_key, expected, next) => {
    if (fixture.blocked) throw Error('fixture write failure');
    if (fixture.conflicts > 0) { fixture.conflicts -= 1; return { swapped: false, currentValue: raw }; }
    if (raw !== expected) return { swapped: false, currentValue: raw };
    raw = next; fixture.writes += 1; return { swapped: true, currentValue: raw };
  } });
  const clock = { now: () => fixture.now, id: () => 'fixture-' + (++fixture.sequence) };
  const capture = createMeasurementCapture({ store, ...clock, elapsedNow: clock.now,
    warn: warning => fixture.warnings.push(warning) });
  const controller = createLocalToolMeasurements({ store, ...clock, invoke: async <Result>(_command: string, args: Record<string, unknown>) => {
    if (fixture.gate) await fixture.gate;
    if (fixture.failExport) throw Error('fixture export failure');
    fixture.exported.push(args); return (fixture.cancelled ? null : { sha256: 'a'.repeat(64), bytes: 999 }) as Result;
  } });
  return { fixture, store, capture, controller, getJournal: () => parseMeasurementJournal(raw),
    setRaw: (value: string | null) => { raw = value; },
    append: (event: MeasurementEvent) => { raw = appendMeasurementEvent(raw, event); } };
}
