import type { RequestObservation } from './requestObservation';

export const MEASUREMENT_KEY = 'codeghost.local-tool-measurements.v1';
export const MAX_MEASUREMENT_EVENTS = 4000;
export const MAX_MEASUREMENT_BYTES = 4 * 1024 * 1024;
export const MEASUREMENT_PHASES = ['creation', 'reuse', 'maintenance'] as const;
export type MeasurementPhase = typeof MEASUREMENT_PHASES[number];
export type MeasurementStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'stopped';
export type MeasurementBasis = 'unknown' | 'invoice' | 'estimate';
export interface MeasurementIdentity {
  toolId: string; registrationId: string | null; version: number | null;
}
interface EventBase { id: string; activityId: string; at: number }
export interface MeasurementStart extends EventBase, MeasurementIdentity {
  kind: 'start'; phase: MeasurementPhase; sessionId: string;
}
export interface MeasurementFinish extends EventBase, MeasurementIdentity {
  kind: 'finish'; status: Exclude<MeasurementStatus, 'running' | 'stopped'>;
  durationMs: number; sourceId: string | null;
}
export interface MeasurementClose extends EventBase { kind: 'close'; durationMs: number }
export interface MeasurementAction extends EventBase {
  kind: 'action'; action: 'failure' | 'stopRequested' | 'ruleEdit' | 'versionSwitch';
  sourceId: string | null; fromId: string | null; toId: string | null;
}
export interface MeasurementAttempt extends EventBase { kind: 'modelAttempt' }
export interface MeasurementRequest extends EventBase {
  kind: 'request'; attemptId: string; requestId: string;
  outcome: RequestObservation['outcome']; durationMs: number;
  inputTokens: number | null; outputTokens: number | null;
  estimatedCny: number | null; usageSource: 'providerReported' | 'tokenEstimate' | 'unknown';
}
export interface MeasurementAnnotationValue {
  correctness: 'unknown' | 'correct' | 'incorrect';
  independence: 'unknown' | 'independent' | 'assisted' | 'takeover';
  humanMinutes: number | null; helpMinutes: number | null;
  source: 'selfReport' | 'observerRecord'; actorCode: string; referenceCode: string;
  modelCny: number | null; modelBasis: MeasurementBasis;
  otherCny: number | null; otherBasis: MeasurementBasis;
}
export interface MeasurementAnnotation extends EventBase, MeasurementAnnotationValue {
  kind: 'annotation'; supersedes: string | null;
}
export type MeasurementEvent = MeasurementStart | MeasurementFinish | MeasurementClose | MeasurementAction
  | MeasurementAttempt | MeasurementRequest | MeasurementAnnotation;
export interface MeasurementJournal { schemaVersion: 1; events: MeasurementEvent[] }
export interface MeasurementPeriod { from: number; to: number }
export interface MeasurementActivity {
  start: MeasurementStart; finish?: MeasurementFinish; close?: MeasurementClose;
  actions: MeasurementAction[]; attempts: MeasurementAttempt[]; requests: MeasurementRequest[];
  annotations: MeasurementAnnotation[]; annotation?: MeasurementAnnotation;
  status: MeasurementStatus; durationMs: number | null;
}
export interface MeasurementCost {
  actualCny: number; estimatedCny: number; unknownComponents: number; estimatedComponents: number;
}
export interface MeasurementTotals extends MeasurementCost {
  activities: number; succeeded: number; failed: number; cancelled: number; stopped: number; running: number;
  failures: number; stopRequests: number; ruleEdits: number; versionSwitches: number;
  observedMs: number; unknownDurations: number; humanMinutes: number; helpMinutes: number;
  unknownHuman: number; unknownHelp: number; correct: number; incorrect: number; unreviewed: number;
  independentCorrectReuses: number; modelRequests: number; unknownAttempts: number;
}
export interface MeasurementSummary {
  period: MeasurementPeriod; phases: Record<MeasurementPhase, MeasurementTotals>; total: MeasurementTotals;
  perCorrectReuse: { status: 'noSuccess' | 'incomplete' | 'actual' | 'estimate'; knownCny: number | null };
}
export const emptyMeasurementAnnotation = (): MeasurementAnnotationValue => ({
  correctness: 'unknown', independence: 'unknown', humanMinutes: null, helpMinutes: null,
  source: 'selfReport', actorCode: '', referenceCode: '', modelCny: null, modelBasis: 'unknown',
  otherCny: null, otherBasis: 'unknown',
});
