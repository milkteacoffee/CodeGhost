import { parseMeasurementJournal } from './localToolMeasurementPolicy';
import { measurementActivities, summarizeMeasurements } from './localToolMeasurementSummary';
import type { MeasurementEvent, MeasurementJournal, MeasurementPeriod } from './localToolMeasurementTypes';

export const MEASUREMENT_EXPORT_NOTICE = '仅本机 Y 接入后的记录，不补造旧运行；不含路径、文件内容、提示词或工具名称。标识与人工来源代号均为本次导出别名，不是不可重识别匿名化。自动成功不等于人工正确；无遥测，不自动上传。';
export function exportMeasurements(journal: MeasurementJournal, period: MeasurementPeriod, exportedAt: number): string {
  const checked = parseMeasurementJournal(JSON.stringify(journal));
  const activities = measurementActivities(checked).filter(activity => activity.start.at >= period.from && activity.start.at < period.to);
  const ids = new Set(activities.map(activity => activity.start.activityId));
  const aliases = new Map<string, string>(); const counts = new Map<string, number>();
  const alias = (scope: string, original: string | null) => {
    if (original === null) return null;
    const key = JSON.stringify([scope, original]);
    if (!aliases.has(key)) {
      const count = (counts.get(scope) ?? 0) + 1; counts.set(scope, count); aliases.set(key, scope + '-' + count);
    }
    return aliases.get(key)!;
  };
  const events: MeasurementEvent[] = checked.events.filter(event => ids.has(event.activityId)).map(event => {
    const common = { id: alias('event', event.id)!, activityId: alias('activity', event.activityId)!, at: event.at };
    switch (event.kind) {
      case 'start': return { ...common, kind: 'start', phase: event.phase, sessionId: alias('session', event.sessionId)!,
        toolId: alias('tool', event.toolId)!, registrationId: alias('registration', event.registrationId), version: event.version };
      case 'finish': return { ...common, kind: 'finish', status: event.status, durationMs: event.durationMs,
        sourceId: alias('source', event.sourceId), toolId: alias('tool', event.toolId)!,
        registrationId: alias('registration', event.registrationId), version: event.version };
      case 'close': return { ...common, kind: 'close', durationMs: event.durationMs };
      case 'action': return { ...common, kind: 'action', action: event.action, sourceId: alias('source', event.sourceId),
        fromId: alias('registration', event.fromId), toId: alias('registration', event.toId) };
      case 'modelAttempt': return { ...common, kind: 'modelAttempt' };
      case 'request': return { ...common, kind: 'request', attemptId: alias('event', event.attemptId)!,
        requestId: alias('request', event.requestId)!, outcome: event.outcome, durationMs: event.durationMs,
        inputTokens: event.inputTokens, outputTokens: event.outputTokens, estimatedCny: event.estimatedCny, usageSource: event.usageSource };
      case 'annotation': return { ...common, kind: 'annotation', supersedes: alias('event', event.supersedes),
        correctness: event.correctness, independence: event.independence, humanMinutes: event.humanMinutes,
        helpMinutes: event.helpMinutes, source: event.source, actorCode: alias('actor', event.actorCode)!,
        referenceCode: alias('reference', event.referenceCode)!, modelCny: event.modelCny, modelBasis: event.modelBasis,
        otherCny: event.otherCny, otherBasis: event.otherBasis };
    }
  });
  const redacted = parseMeasurementJournal(JSON.stringify({ schemaVersion: 1, events }));
  return JSON.stringify({ format: 'codeghost-local-tool-measurements', schemaVersion: 1, exportedAt,
    period: { ...period }, scope: 'local-instrumented-only', researchStatus: 'not_run', notice: MEASUREMENT_EXPORT_NOTICE,
    journal: redacted, summary: summarizeMeasurements(redacted, period) }, null, 2);
}
