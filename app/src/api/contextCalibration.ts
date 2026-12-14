import type { ContextUsage } from './contextUsage';
import { getEffectiveEndpoint, getEffectiveProtocol } from './providerConfig';
import { validContextRejection, type ContextRejection } from './contextRejection';

export interface ContextTarget {
  providerId: string;
  model: string;
  protocol: 'openai' | 'anthropic' | 'responses' | 'gemini';
  endpoint?: string;
}

const MAX_CALIBRATIONS = 128;
const calibrations = new Map<string, { ratio: number; rejection?: ContextRejection; recoveryInputBudget?: number }>();

/** 校准只属于同一会话、连接、模型和协议；不共享其他会话的文本或读数。 */
export function contextTarget(providerId: string, model: string): ContextTarget {
  return { providerId, model, protocol: getEffectiveProtocol(providerId), endpoint: getEffectiveEndpoint(providerId) };
}

function calibrationKey(sessionId: string, target: ContextTarget): string {
  return JSON.stringify([sessionId, target.providerId, target.model, target.protocol, target.endpoint]);
}

/** 只向上校准；缓存命中属于输入窗口，不能从供应商输入量中扣除。 */
export function contextCalibrationRatio(usage: ContextUsage | undefined): number {
  if (!usage) return 1;
  const saved = Number.isFinite(usage.calibration) && usage.calibration! >= 1 ? usage.calibration! : 1;
  const reported = usage.target && Number.isSafeInteger(usage.reportedTotal) && usage.reportedTotal! > 0
    && usage.estimatedTotal > 0 ? usage.reportedTotal! / usage.estimatedTotal : 1;
  return Math.max(1, saved, reported);
}

export function rememberContextCalibration(sessionId: string | undefined, usage: ContextUsage, accepted = false): void {
  if (!sessionId || !usage.target) return;
  const key = calibrationKey(sessionId, usage.target);
  const previous = calibrations.get(key);
  const ratio = Math.max(previous?.ratio ?? 1, contextCalibrationRatio(usage));
  const rejection = validContextRejection(usage.rejection) ? usage.rejection
    : accepted || usage.reportedTotal !== undefined ? undefined : previous?.rejection;
  const savedBudget = Number.isSafeInteger(usage.recoveryInputBudget) && usage.recoveryInputBudget! > 0
    ? usage.recoveryInputBudget : undefined;
  const recoveryInputBudget = Math.min(savedBudget ?? Infinity, previous?.recoveryInputBudget ?? Infinity);
  calibrations.delete(key);
  calibrations.set(key, { ratio, ...(rejection ? { rejection } : {}),
    ...(Number.isFinite(recoveryInputBudget) ? { recoveryInputBudget } : {}) });
  if (calibrations.size > MAX_CALIBRATIONS) calibrations.delete(calibrations.keys().next().value!);
}

export function calibratedContextRatio(sessionId: string | undefined, target: ContextTarget): number {
  return sessionId ? calibrations.get(calibrationKey(sessionId, target))?.ratio ?? 1 : 1;
}

export function calibratedContextRejection(sessionId: string | undefined, target: ContextTarget): ContextRejection | undefined {
  return sessionId ? calibrations.get(calibrationKey(sessionId, target))?.rejection : undefined;
}

export function calibratedContextInputBudget(sessionId: string | undefined, target: ContextTarget): number | undefined {
  return sessionId ? calibrations.get(calibrationKey(sessionId, target))?.recoveryInputBudget : undefined;
}
