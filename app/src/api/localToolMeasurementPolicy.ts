import { MAX_MEASUREMENT_BYTES, MAX_MEASUREMENT_EVENTS, MEASUREMENT_PHASES,
  type MeasurementAnnotationValue, type MeasurementEvent, type MeasurementJournal } from './localToolMeasurementTypes';

const BASE = ['id', 'activityId', 'at'];
const IDENTITY = ['toolId', 'registrationId', 'version'];
const ANNOTATION = ['correctness', 'independence', 'humanMinutes', 'helpMinutes', 'source', 'actorCode',
  'referenceCode', 'modelCny', 'modelBasis', 'otherCny', 'otherBasis'];
const invalid = () => new Error('本地度量记录损坏或超出合同；原记录保留，不会按空记录计算。');
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12;
const text = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 256
  && ![...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
const optionalText = (value: unknown) => value === null || text(value);
const nullableAmount = (value: unknown) => value === null || amount(value);
const oneOf = (value: unknown, values: readonly unknown[]) => values.includes(value);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).length !== allowed.length || Object.keys(value).some(key => !allowed.includes(key))) throw invalid();
}
function identity(value: Record<string, unknown>) {
  if (!text(value.toolId) || !optionalText(value.registrationId)
    || value.version !== null && (!count(value.version) || value.version < 1 || value.version > 99)) throw invalid();
}
export function validateMeasurementAnnotation(value: MeasurementAnnotationValue): void {
  if (!oneOf(value.correctness, ['unknown', 'correct', 'incorrect'])
    || !oneOf(value.independence, ['unknown', 'independent', 'assisted', 'takeover'])
    || !nullableAmount(value.humanMinutes) || !nullableAmount(value.helpMinutes)
    || !oneOf(value.source, ['selfReport', 'observerRecord']) || !text(value.actorCode) || !text(value.referenceCode)) throw invalid();
  for (const [basis, cost] of [[value.modelBasis, value.modelCny], [value.otherBasis, value.otherCny]]) {
    if (!oneOf(basis, ['unknown', 'invoice', 'estimate']) || !nullableAmount(cost)
      || (basis === 'unknown') !== (cost === null)) throw invalid();
  }
}
function validateEvent(value: unknown): MeasurementEvent {
  const entry = object(value);
  if (!text(entry.id) || !text(entry.activityId) || !count(entry.at)) throw invalid();
  let fields: string[];
  switch (entry.kind) {
    case 'start':
      fields = [...IDENTITY, 'phase', 'sessionId']; identity(entry);
      if (!oneOf(entry.phase, MEASUREMENT_PHASES) || !text(entry.sessionId)) throw invalid();
      break;
    case 'finish':
      fields = [...IDENTITY, 'status', 'durationMs', 'sourceId']; identity(entry);
      if (!oneOf(entry.status, ['succeeded', 'failed', 'cancelled']) || !count(entry.durationMs) || !optionalText(entry.sourceId)) throw invalid();
      break;
    case 'close':
      fields = ['durationMs']; if (!count(entry.durationMs)) throw invalid(); break;
    case 'action':
      fields = ['action', 'sourceId', 'fromId', 'toId'];
      if (!oneOf(entry.action, ['failure', 'stopRequested', 'ruleEdit', 'versionSwitch'])
        || ![entry.sourceId, entry.fromId, entry.toId].every(optionalText)
        || entry.action === 'versionSwitch' && [entry.sourceId, entry.fromId, entry.toId].some(item => item === null)) throw invalid();
      break;
    case 'modelAttempt': fields = []; break;
    case 'request':
      fields = ['attemptId', 'requestId', 'outcome', 'durationMs', 'inputTokens', 'outputTokens', 'estimatedCny', 'usageSource'];
      if (!text(entry.attemptId) || !text(entry.requestId) || !oneOf(entry.outcome, ['success', 'failure', 'cancelled'])
        || !count(entry.durationMs) || ![entry.inputTokens, entry.outputTokens].every(item => item === null || count(item))
        || !nullableAmount(entry.estimatedCny) || !oneOf(entry.usageSource, ['providerReported', 'tokenEstimate', 'unknown'])
        || entry.outcome !== 'success' && entry.estimatedCny !== null) throw invalid();
      break;
    case 'annotation':
      fields = [...ANNOTATION, 'supersedes'];
      validateMeasurementAnnotation(entry as unknown as MeasurementAnnotationValue);
      if (!optionalText(entry.supersedes)) throw invalid(); break;
    default: throw invalid();
  }
  keys(entry, [...BASE, 'kind', ...fields]);
  return entry as unknown as MeasurementEvent;
}
function validateRelations(events: MeasurementEvent[]) {
  const ids = new Set<string>(); const starts = new Map<string, MeasurementEvent>();
  const terminals = new Set<string>(); const closures = new Set<string>(); const sources = new Set<string>();
  const attempts = new Map<string, string>(); const receipts = new Set<string>(); const annotations = new Map<string, string>();
  for (const event of events) {
    if (ids.has(event.id)) throw invalid(); ids.add(event.id);
    if (event.kind === 'start') {
      if (starts.has(event.activityId)) throw invalid(); starts.set(event.activityId, event); continue;
    }
    const start = starts.get(event.activityId);
    if (!start || event.at < start.at) throw invalid();
    if (event.kind === 'finish' || event.kind === 'close') {
      const seen = event.kind === 'finish' ? terminals : closures;
      if (seen.has(event.activityId)) throw invalid(); seen.add(event.activityId);
      if (event.kind === 'finish' && event.sourceId !== null) {
        const source = JSON.stringify([(start as { phase: string }).phase, event.sourceId]);
        if (sources.has(source)) throw invalid(); sources.add(source);
      }
    }
    if (event.kind === 'modelAttempt') attempts.set(event.id, event.activityId);
    if (event.kind === 'request') {
      if (attempts.get(event.attemptId) !== event.activityId || receipts.has(event.requestId)
        || receipts.has('attempt:' + event.attemptId)) throw invalid();
      receipts.add(event.requestId); receipts.add('attempt:' + event.attemptId);
    }
    if (event.kind === 'annotation') {
      if ((annotations.get(event.activityId) ?? null) !== event.supersedes) throw invalid();
      annotations.set(event.activityId, event.id);
    }
  }
}
export function parseMeasurementJournal(raw: string | null): MeasurementJournal {
  if (raw === null) return { schemaVersion: 1, events: [] };
  if (new TextEncoder().encode(raw).length > MAX_MEASUREMENT_BYTES) throw invalid();
  const journal = object(JSON.parse(raw)); keys(journal, ['schemaVersion', 'events']);
  if (journal.schemaVersion !== 1 || !Array.isArray(journal.events) || journal.events.length > MAX_MEASUREMENT_EVENTS) throw invalid();
  const events = journal.events.map(validateEvent); validateRelations(events);
  return { schemaVersion: 1, events };
}
export function appendMeasurementEvent(raw: string | null, event: MeasurementEvent): string {
  const journal = parseMeasurementJournal(raw); const snapshot = validateEvent(structuredClone(event));
  const previous = journal.events.find(entry => entry.id === snapshot.id);
  if (previous) {
    if (JSON.stringify(previous) !== JSON.stringify(snapshot)) throw new Error('同一度量事件内容冲突；没有覆盖原事件。');
    return raw!;
  }
  if (journal.events.length >= MAX_MEASUREMENT_EVENTS) throw new Error('本地度量已达 4000 事件；请先导出核对，不会自动删旧记录。');
  journal.events.push(snapshot); validateRelations(journal.events);
  const result = JSON.stringify(journal);
  if (new TextEncoder().encode(result).length > MAX_MEASUREMENT_BYTES) throw new Error('本地度量达到 4 MiB，不会截断记录。');
  return result;
}
