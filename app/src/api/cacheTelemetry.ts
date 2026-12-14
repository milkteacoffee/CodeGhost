/** 仅保存供应商计数；缺失与零分开，累计帧覆盖旧值而不重复相加。 */
export type CacheProtocol = 'openai' | 'responses' | 'anthropic' | 'gemini';
const PATHS = [
  'prompt_tokens', 'completion_tokens', 'input_tokens', 'output_tokens',
  'cached_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens',
  'cache_read_input_tokens', 'cache_creation_input_tokens',
  'prompt_tokens_details.cached_tokens', 'input_tokens_details.cached_tokens',
  'prompt_tokens_details.cache_creation_input_tokens', 'prompt_tokens_details.cache_write_tokens',
  'input_tokens_details.cache_write_tokens',
  'input_tokens_details.cache_write_tokens_details.ttl_30m_tokens',
  'input_tokens_details.cache_write_tokens_details.ttl_12h_tokens',
  'cache_creation.ephemeral_5m_input_tokens', 'cache_creation.ephemeral_1h_input_tokens',
  'promptTokenCount', 'candidatesTokenCount', 'cachedContentTokenCount','thoughtsTokenCount','toolUsePromptTokenCount','totalTokenCount',
] as const;
export interface CacheObservation {
  revision: 1;
  protocol: CacheProtocol;
  inputTelemetry: 'reported' | 'not-reported';
  cacheTelemetry: 'reported' | 'not-reported' | 'invalid';
  inputTokens?: number;
  readTokens?: number;
  writes?: Array<{ tokens: number; billingClass: '5m' | '1h' | '30m' | '12h' | 'unspecified' }>;
  rawCounters: Record<string, number>;
}
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object'
  && !Array.isArray(value) ? value as Record<string, unknown> : {};
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function cacheCounters(raw: unknown): { counters: Record<string, number>; invalid: boolean } {
  const counters: Record<string, number> = {};
  let invalid = false;
  for (const path of PATHS) {
    let value: unknown = raw;
    for (const key of path.split('.')) value = object(value)[key];
    if (value === undefined || value === null) continue;
    if (valid(value)) counters[path] = value;
    else invalid = true;
  }
  return { counters, invalid };
}

function observation(protocol: CacheProtocol, counters: Record<string, number>, invalid: boolean): CacheObservation {
  const readKeys = protocol === 'gemini' ? ['cachedContentTokenCount'] : protocol === 'anthropic' ? ['cache_read_input_tokens'] : [
    protocol === 'responses' ? 'input_tokens_details.cached_tokens' : 'prompt_tokens_details.cached_tokens',
    'prompt_cache_hit_tokens', 'cache_read_input_tokens', 'cached_tokens',
  ];
  const reads = readKeys.map(key => counters[key]).filter(valid);
  const writeKeys = protocol === 'gemini' ? [] : protocol === 'anthropic' ? ['cache_creation_input_tokens'] : protocol === 'responses'
    ? ['input_tokens_details.cache_write_tokens', 'cache_creation_input_tokens']
    : ['cache_creation_input_tokens', 'prompt_tokens_details.cache_creation_input_tokens', 'prompt_tokens_details.cache_write_tokens'];
  const totals = writeKeys.map(key => counters[key]).filter(valid);
  const short = counters[protocol === 'responses' ? 'input_tokens_details.cache_write_tokens_details.ttl_30m_tokens' : 'cache_creation.ephemeral_5m_input_tokens'];
  const long = counters[protocol === 'responses' ? 'input_tokens_details.cache_write_tokens_details.ttl_12h_tokens' : 'cache_creation.ephemeral_1h_input_tokens'];
  const partitioned = short !== undefined || long !== undefined;
  const partitionTotal = (short ?? 0) + (long ?? 0);
  const write = totals[0] ?? (partitioned ? partitionTotal : undefined);
  const read = reads[0];
  invalid ||= reads.some(value => value !== read) || totals.some(value => value !== write)
    || !valid(partitionTotal) || write !== undefined && (partitionTotal > write
      || short !== undefined && long !== undefined && partitionTotal !== write);
  const input = counters[protocol === 'gemini' ? 'promptTokenCount' : protocol === 'openai' ? 'prompt_tokens' : 'input_tokens'];
  const total = input === undefined ? undefined : input + (protocol === 'anthropic' ? (read ?? 0) + (write ?? 0) : protocol==='gemini'?(counters.toolUsePromptTokenCount??0):0);
  invalid ||= total !== undefined && (!valid(total) || (read ?? 0) + (write ?? 0) > total);
  const writes: NonNullable<CacheObservation['writes']> = [];
  if (short !== undefined) writes.push({ tokens: short, billingClass: protocol === 'responses' ? '30m' : '5m' });
  if (long !== undefined) writes.push({ tokens: long, billingClass: protocol === 'responses' ? '12h' : '1h' });
  if (write !== undefined && (!partitioned || write > partitionTotal)) {
    writes.push({ tokens: partitioned ? write - partitionTotal : write, billingClass: 'unspecified' });
  }
  return { revision: 1, protocol, inputTelemetry: input !== undefined && valid(total) ? 'reported' : 'not-reported',
    cacheTelemetry: invalid ? 'invalid' : read !== undefined || write !== undefined ? 'reported' : 'not-reported',
    ...(valid(total) ? { inputTokens: total } : {}), ...(read !== undefined ? { readTokens: read } : {}),
    ...(writes.length ? { writes } : {}), rawCounters: { ...counters } };
}

export function createCacheObservationTracker(protocol: CacheProtocol) {
  const counters: Record<string, number> = {};
  let invalid = false;
  return {
    read(raw: unknown) {
      const next = cacheCounters(raw);
      Object.assign(counters, next.counters);
      invalid ||= next.invalid;
    },
    snapshot(): CacheObservation { return observation(protocol, counters, invalid); },
  };
}

/** 历史字段只按白名单恢复并重新推导，显示字段不能伪造已观测读数。 */
export function restoreCacheObservation(raw: unknown): CacheObservation | undefined {
  const value = object(raw), counters = object(value.rawCounters);
  if (value.revision !== 1 || !['openai', 'responses', 'anthropic', 'gemini'].includes(String(value.protocol))
    || !['reported', 'not-reported', 'invalid'].includes(String(value.cacheTelemetry))
    || Object.keys(counters).length > PATHS.length
    || Object.entries(counters).some(([key, count]) => !PATHS.includes(key as typeof PATHS[number]) || !valid(count))) return;
  return observation(value.protocol as CacheProtocol, counters as Record<string, number>, value.cacheTelemetry === 'invalid');
}

export interface CacheSample { requestId: string; cache?: CacheObservation }
export function summarizeCacheSamples(samples: readonly CacheSample[]) {
  const unique = new Map<string, CacheObservation | undefined>();
  for (const sample of samples) {
    const value = restoreCacheObservation(sample.cache);
    if (unique.has(sample.requestId) && JSON.stringify(unique.get(sample.requestId)) !== JSON.stringify(value)) {
      throw new Error('CACHE_DUPLICATE_CONFLICT');
    }
    unique.set(sample.requestId, value);
  }
  let inputTokens = 0, readTokens = 0, observedRequests = 0, invalidRequests = 0;
  for (const value of unique.values()) {
    if (value?.cacheTelemetry === 'invalid') invalidRequests++;
    if (value?.cacheTelemetry !== 'reported' || value.inputTelemetry !== 'reported' || value.readTokens === undefined) continue;
    observedRequests++;
    inputTokens += value.inputTokens!;
    readTokens += value.readTokens;
  }
  if (!valid(inputTokens) || !valid(readTokens)) throw new Error('CACHE_COUNTER_OVERFLOW');
  return { requests: unique.size, observedRequests, unknownRequests: unique.size - observedRequests - invalidRequests,
    invalidRequests, inputTokens, readTokens, coverage: unique.size ? observedRequests / unique.size : undefined,
    rate: inputTokens > 0 ? readTokens / inputTokens : undefined };
}
