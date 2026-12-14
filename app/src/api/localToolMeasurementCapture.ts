import { reportPersistenceIssue } from './persistentKv';
import { priceTokenUsage } from './modelPricing';
import type { RequestObservation } from './requestObservation';
import { createMeasurementStore, type MeasurementStore } from './localToolMeasurementStore';
import { MEASUREMENT_KEY, type MeasurementEvent, type MeasurementIdentity, type MeasurementPhase,
  type MeasurementRequest, type MeasurementStatus } from './localToolMeasurementTypes';

interface Dependencies {
  store: MeasurementStore; now: () => number; elapsedNow: () => number;
  id: () => string; warn: (message: string) => void;
}
interface AttemptHandle { id: string; activityId: string; timeline: { at: number } }
export function createMeasurementCapture(overrides: Partial<Dependencies> = {}) {
  const dependencies = { store: createMeasurementStore(), now: Date.now, elapsedNow: () => performance.now(),
    id: () => crypto.randomUUID(),
    warn: (message: string) => reportPersistenceIssue(MEASUREMENT_KEY, message), ...overrides };
  let current: { id: string; at: number; elapsedAt: number; timeline: { at: number };
    identity: MeasurementIdentity } | undefined;
  let pending = Promise.resolve();
  const observedRequests = new Map<string, MeasurementRequest>();
  const enqueue = (event: MeasurementEvent) => {
    pending = pending.then(() => dependencies.store.append(event)).catch(() => {
      dependencies.warn('本次本地度量未保存，统计不完整；业务结果和原记录未改，请到复用度量核对。');
    });
  };
  const stamp = (timeline: { at: number }) => {
    timeline.at = Math.max(timeline.at, dependencies.now());
    return timeline.at;
  };
  const elapsedMs = (startedAt: number) => Math.max(0, Math.round(dependencies.elapsedNow() - startedAt));
  const base = () => current
    ? { id: dependencies.id(), activityId: current.id, at: stamp(current.timeline) } : undefined;
  return {
    start(phase: MeasurementPhase, sessionId: string, identity: MeasurementIdentity) {
      this.close();
      const at = dependencies.now();
      current = { id: dependencies.id(), at, elapsedAt: dependencies.elapsedNow(), timeline: { at },
        identity: { ...identity } };
      enqueue({ id: current.id, activityId: current.id, at: current.at, kind: 'start', phase, sessionId, ...identity });
    },
    finish(status: Exclude<MeasurementStatus, 'running' | 'stopped'>, identity?: MeasurementIdentity,
      sourceId: string | null = null) {
      const event = base(); if (!event || !current) return;
      enqueue({ ...event, kind: 'finish', status, ...identity ?? current.identity,
        sourceId, durationMs: elapsedMs(current.elapsedAt) });
      current = undefined;
    },
    action(action: 'failure' | 'stopRequested' | 'ruleEdit' | 'versionSwitch',
      source: { sourceId: string; fromId: string; toId: string } | null = null) {
      const event = base(); if (!event) return;
      enqueue({ ...event, kind: 'action', action, sourceId: source?.sourceId ?? null,
        fromId: source?.fromId ?? null, toId: source?.toId ?? null });
    },
    attempt() {
      const event = base(); if (!event || !current) return undefined;
      enqueue({ ...event, kind: 'modelAttempt' });
      return { id: event.id, activityId: event.activityId, timeline: current.timeline };
    },
    request(attempt: AttemptHandle | undefined, observation: RequestObservation) {
      if (!attempt) return;
      const priced = observation.usage && observation.outcome === 'success'
        ? priceTokenUsage(observation.usage, observation.budgetPricing) : undefined;
      const entry: MeasurementRequest = { id: 'request:' + (observation.requestId ?? attempt.id),
        activityId: attempt.activityId, at: stamp(attempt.timeline), kind: 'request', attemptId: attempt.id,
        requestId: observation.requestId ?? attempt.id, outcome: observation.outcome,
        durationMs: Math.max(0, Math.round(observation.durationMs)),
        inputTokens: observation.usage?.inputTokens ?? null,
        outputTokens: observation.usage?.outputTokens ?? null, estimatedCny: priced?.cost ?? null,
        usageSource: !observation.usage ? 'unknown'
          : observation.usage.estimated ? 'tokenEstimate' : 'providerReported' };
      const previous = observedRequests.get(entry.requestId);
      if (previous) entry.at = previous.at;
      else observedRequests.set(entry.requestId, entry);
      enqueue(entry);
    },
    close() {
      const event = base(); if (!event || !current) return;
      enqueue({ ...event, kind: 'close', durationMs: elapsedMs(current.elapsedAt) }); current = undefined;
    },
    active: () => !!current,
    flush: () => pending,
  };
}
export type MeasurementCapture = ReturnType<typeof createMeasurementCapture>;
