import { readTokenUsage, type TokenUsage } from '../tokenUsage';
import { createCacheObservationTracker, type CacheObservation } from '../cacheTelemetry';

const captures = new WeakMap<AbortSignal, { usage?: TokenUsage; cache?: ReturnType<typeof createCacheObservationTracker> }>();

export function captureGenerationUsage(signal: AbortSignal) {
  const capture: { usage?: TokenUsage; cache?: ReturnType<typeof createCacheObservationTracker> } = {};
  captures.set(signal, capture);
  return Object.assign(() => capture.usage ? { ...capture.usage } : undefined,
    { cache: (): CacheObservation | undefined => capture.cache?.snapshot() });
}

export function observeGenerationUsage(signal: AbortSignal, payload: unknown): void {
  const capture = captures.get(signal);
  if (!capture || !payload || typeof payload !== 'object') return;
  const body = payload as Record<string, unknown>;
  const raw = body.usage ?? body.usageMetadata;
  if (!raw || typeof raw !== 'object') return;
  const wire = raw as Record<string, unknown>;
  const gemini = body.usageMetadata !== undefined;
  const protocol = gemini ? 'gemini' : wire.input_tokens !== undefined ? 'responses' : 'openai';
  capture.cache ??= createCacheObservationTracker(protocol);
  capture.cache.read(wire);
  const input = gemini ? wire.promptTokenCount : wire.input_tokens ?? wire.prompt_tokens;
  const output = gemini ? wire.candidatesTokenCount : wire.output_tokens ?? wire.completion_tokens;
  if (![input, output].every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) return;
  try {
    const normalized = gemini ? { input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: wire.cachedContentTokenCount } } : wire;
    const usage = readTokenUsage(gemini || wire.input_tokens !== undefined ? 'responses' : 'openai', normalized, { inputTokens: 0, outputTokens: 0 });
    if ((usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) > usage.inputTokens) return;
    capture.usage = usage;
  } catch { return; }
}
