import type { GeneratedArtifact, GenerationFailure, GenerationKind } from './types';

export interface GenerationEvidence {
  succeeded: GeneratedArtifact[];
  failed: GenerationFailure[];
  manifestPath?: string;
  omitted: number;
}

export const GENERATION_ACTIVITY_TOOLS = new Set(['generate_image', 'generate_audio', 'generate_video', 'generate_asset_batch']);
const KINDS: GenerationKind[] = ['image', 'image-edit', 'audio-speech', 'audio-sfx', 'video'];
const clean = (value: unknown, limit: number) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, limit) : '';
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

export function restoreGenerationEvidence(value: unknown): GenerationEvidence | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.succeeded) || !Array.isArray(raw.failed)) return undefined;
  const succeeded = raw.succeeded.slice(0, 24).flatMap((value): GeneratedArtifact[] => {
    if (!value || typeof value !== 'object') return [];
    const entry = value as GeneratedArtifact;
    const path = clean(entry.path, 400);
    if (!path || !KINDS.includes(entry.kind) || !count(entry.bytes) || entry.bytes > 32 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(entry.sha256 || '')) return [];
    const characters = Array.from(typeof entry.prompt === 'string' ? entry.prompt : '');
    const width = count(entry.dimensions?.width), height = count(entry.dimensions?.height);
    const cost = typeof entry.cost === 'number' && Number.isFinite(entry.cost) && entry.cost >= 0 ? entry.cost : undefined;
    const currency = entry.currency === 'USD' || entry.currency === 'CNY' ? entry.currency : undefined;
    return [{ path, manifestPath: clean(entry.manifestPath, 400) || undefined, kind: entry.kind, bytes: entry.bytes, sha256: entry.sha256.toLowerCase(), mime: clean(entry.mime, 64),
      dimensions: width && height && width <= 32768 && height <= 32768 ? { width, height } : undefined,
      durationMs: positive(entry.durationMs), endpointId: clean(entry.endpointId, 80), model: clean(entry.model, 160),
      prompt: clean(characters.slice(0, 160).join(''), 320), promptOmittedCharacters: count(entry.promptOmittedCharacters) + Math.max(0, characters.length - 160),
      referencePath: clean(entry.referencePath, 400) || undefined, cost: currency ? cost : undefined, currency,
      costBasis: entry.costBasis === 'configured-estimate' && cost !== undefined && currency ? 'configured-estimate' : 'unknown' }];
  });
  const failed = raw.failed.slice(0, 24).flatMap((entry): GenerationFailure[] => {
    if (!entry || typeof entry !== 'object' || !clean(entry.path, 400)) return [];
    return [{ path: clean(entry.path, 400), error: clean(entry.error, 320) || '失败原因未记录', charged: entry.charged === 'not-requested' ? 'not-requested' : 'possible' }];
  });
  return { succeeded, failed, manifestPath: clean(raw.manifestPath, 400) || undefined,
    omitted: count(raw.omitted) + raw.succeeded.length - succeeded.length + raw.failed.length - failed.length };
}
