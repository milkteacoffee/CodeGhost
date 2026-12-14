import { createCacheObservationTracker } from './cacheTelemetry';
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  estimated?: boolean;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function count(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('STREAM_INVALID_USAGE');
  return value;
}

export function readTokenUsage(protocol: 'openai' | 'responses' | 'anthropic' | 'gemini', raw: unknown, previous: TokenUsage): TokenUsage {
  const wire = object(raw);
  if (protocol === 'gemini') {
    const prompt=count(wire.promptTokenCount),candidate=count(wire.candidatesTokenCount),thoughts=count(wire.thoughtsTokenCount),tools=count(wire.toolUsePromptTokenCount),read=count(wire.cachedContentTokenCount);
    const usage={...previous};
    if(prompt!==undefined)usage.inputTokens=prompt+(tools??0);
    if(candidate!==undefined)usage.outputTokens=candidate+(thoughts??0);
    if(read!==undefined)usage.cacheReadTokens=read;
    if(!Number.isSafeInteger(usage.inputTokens)||!Number.isSafeInteger(usage.outputTokens))throw new Error('STREAM_INVALID_USAGE');
    return usage;
  }
  const details = object(protocol === 'responses' ? wire.input_tokens_details : wire.prompt_tokens_details);
  const read = count(details.cached_tokens ?? wire.prompt_cache_hit_tokens ?? wire.cache_read_input_tokens ?? wire.cached_tokens);
  const partitions = object(protocol === 'responses' ? details.cache_write_tokens_details : wire.cache_creation);
  const short = count(protocol === 'responses' ? partitions.ttl_30m_tokens : partitions.ephemeral_5m_input_tokens);
  const long = count(protocol === 'responses' ? partitions.ttl_12h_tokens : partitions.ephemeral_1h_input_tokens);
  const partitioned = short !== undefined || long !== undefined ? (short ?? 0) + (long ?? 0) : undefined;
  const totalWrite = protocol === 'responses' ? details.cache_write_tokens ?? wire.cache_creation_input_tokens
    : wire.cache_creation_input_tokens ?? details.cache_creation_input_tokens ?? details.cache_write_tokens;
  const write = count(totalWrite ?? partitioned);
  const input = count(protocol === 'openai' ? wire.prompt_tokens : wire.input_tokens);
  const output = count(protocol === 'openai' ? wire.completion_tokens : wire.output_tokens);
  const usage = { ...previous };
  if (read !== undefined) usage.cacheReadTokens = read;
  if (write !== undefined) usage.cacheWriteTokens = write;
  if (protocol === 'anthropic') {
    const uncached = input ?? previous.inputTokens - (previous.cacheReadTokens ?? 0) - (previous.cacheWriteTokens ?? 0);
    usage.inputTokens = uncached + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  } else if (input !== undefined) usage.inputTokens = input;
  if (output !== undefined) usage.outputTokens = output;
  if (!Number.isSafeInteger(usage.inputTokens) || !Number.isSafeInteger(usage.outputTokens)) throw new Error('STREAM_INVALID_USAGE');
  return usage;
}

export function fillEstimatedTokenUsage(usage: TokenUsage | undefined, inputFallback: number, outputFallback: number): TokenUsage {
  if (usage && !usage.estimated) return { ...usage };
  return { ...usage, inputTokens: usage?.inputTokens || inputFallback, outputTokens: usage?.outputTokens || outputFallback, estimated: true };
}

export function addCacheUsage(target: TokenUsage, source: Pick<TokenUsage, 'cacheReadTokens' | 'cacheWriteTokens'>): void {
  for (const key of ['cacheReadTokens', 'cacheWriteTokens'] as const) {
    if (source[key] !== undefined) target[key] = (target[key] ?? 0) + source[key]!;
  }
}

export function createTokenUsageTracker(protocol: 'openai' | 'responses' | 'anthropic' | 'gemini') {
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  const cache = createCacheObservationTracker(protocol);
  let inputKnown = false;
  let outputKnown = false;
  const geminiCounters:Record<string,unknown>={};
  return { usage, cacheSnapshot: cache.snapshot,
    snapshot(): TokenUsage | undefined {
      return inputKnown || outputKnown ? { ...usage, ...(!inputKnown || !outputKnown ? { estimated: true } : {}) } : undefined;
    },
    read(raw: unknown) {
      cache.read(raw);
      const wire = object(raw);
      if(protocol==='gemini')for(const key of ['promptTokenCount','candidatesTokenCount','thoughtsTokenCount','toolUsePromptTokenCount','cachedContentTokenCount']){
        if(wire[key]!==undefined)geminiCounters[key]=wire[key];
      }
      Object.assign(usage, readTokenUsage(protocol, protocol==='gemini'?geminiCounters:raw, usage));
      inputKnown ||= typeof (protocol==='gemini'?wire.promptTokenCount:protocol === 'openai' ? wire.prompt_tokens : wire.input_tokens) === 'number';
      outputKnown ||= typeof (protocol==='gemini'?wire.candidatesTokenCount:protocol === 'openai' ? wire.completion_tokens : wire.output_tokens) === 'number';
    },
    finish() { if (!inputKnown || !outputKnown) usage.estimated = true; },
  };
}
