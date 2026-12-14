import type { ExternalUsageObservation } from './externalAgentUsage';
import type { ExternalAgentKind } from './externalAgents';

export interface NativeUsage {
  runId: string; kind: ExternalAgentKind; projectDigest: string; startedAt: number;
  samples: number; inputTokens: number; readTokens: number | null; writeTokens: number | null; outputTokens: number | null;
  invalidEvents: number; omittedLines: number; streamLimited: boolean; stdoutComplete: boolean; exitObserved: boolean; exitCode: number | null;
}
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export function nativeUsage(raw: unknown): NativeUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const row = raw as NativeUsage;
  if (typeof row.runId !== 'string' || !/^[a-f0-9]{32}$/.test(row.runId) || !['codex', 'claude', 'gemini', 'qwen'].includes(row.kind)
    || typeof row.projectDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.projectDigest) || !count(row.startedAt) || row.startedAt === 0
    || !count(row.samples) || row.samples > 4096 || !count(row.inputTokens)
    || [row.readTokens, row.writeTokens, row.outputTokens].some(value => value !== null && !count(value))
    || !count(row.invalidEvents) || row.invalidEvents > 100000 || !count(row.omittedLines) || row.omittedLines > 100000
    || [row.streamLimited, row.stdoutComplete, row.exitObserved].some(value => typeof value !== 'boolean')
    || row.exitCode !== null && (!Number.isInteger(row.exitCode) || row.exitCode < -2147483648 || row.exitCode > 2147483647)
    || !row.exitObserved && row.exitCode !== null || (row.readTokens ?? 0) + (row.writeTokens ?? 0) > row.inputTokens) return;
  return { runId: row.runId, kind: row.kind, projectDigest: row.projectDigest, startedAt: row.startedAt,
    samples: row.samples, inputTokens: row.inputTokens, readTokens: row.readTokens, writeTokens: row.writeTokens, outputTokens: row.outputTokens,
    invalidEvents: row.invalidEvents, omittedLines: row.omittedLines, streamLimited: row.streamLimited,
    stdoutComplete: row.stdoutComplete, exitObserved: row.exitObserved, exitCode: row.exitCode };
}
export function nativeUsageObservation(row: NativeUsage, persisted: boolean): ExternalUsageObservation | undefined {
  if (!row.samples) return;
  return { kind: row.kind, source: 'cli-structured-stream', scope: 'native-stdout', samples: row.samples, inputTokens: row.inputTokens,
    ...(row.readTokens === null ? {} : { readTokens: row.readTokens }), ...(row.writeTokens === null ? {} : { writeTokens: row.writeTokens }),
    ...(row.outputTokens === null ? {} : { outputTokens: row.outputTokens }),
    partial: !row.stdoutComplete || !row.exitObserved || row.exitCode !== 0 || row.streamLimited || row.invalidEvents > 0 || row.omittedLines > 0,
    persisted, invalidEvents: row.invalidEvents, omittedLines: row.omittedLines, streamLimited: row.streamLimited };
}
