
import { restoreContextEpoch, type ContextEpoch } from './contextEpoch';

const MAX_BODY = 8 * 1024 * 1024;
const MAX_INPUTS = 512;
const MAX_ROUTES = 128;
type PrefixContext = { contextEpoch?: ContextEpoch; providerId?: string; model?: string; protocol?: string; sessionId?: string; requestId?: string; traceId?: string; probe?: boolean };
type Change = 'first-request' | 'tools' | 'instructions' | 'options' | 'input' | 'append' | 'shortened' | 'unchanged' | 'concurrent';
export interface CachePrefixObservation {
  contextEpoch?: ContextEpoch;
  epochTransition?: 'first-observed' | 'advanced' | 'unchanged' | 'concurrent';
  revision: 1;
  source: 'final-wire';
  state: 'recorded' | 'not-recorded';
  reason?: 'unsupported' | 'body-too-large' | 'too-many-inputs' | 'hash-unavailable' | 'timeout';
  routeDigest?: string;
  recipeDigest?: string;
  comparisonScope?: 'session' | 'request';
  change?: Change;
  commonInputItems?: number;
  inputItems?: number;
  segmentBytes?: { tools: number; instructions: number; options: number };
}
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object'
  && !Array.isArray(value) ? value as Record<string, unknown> : {};

export { stableToolDefinitions } from './modelToolWire';

async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
}
const unavailable = (reason: NonNullable<CachePrefixObservation['reason']>): CachePrefixObservation => ({ revision: 1, source: 'final-wire', state: 'not-recorded', reason });
interface Previous { epochId?: string; sequence: number; tools: string; instructions: string; options: string; inputs: string[] }

/** 仅比较本机出站准备，不代表服务端缓存命中；内存只留不可逆摘要和计数。 */
export function createCachePrefixRecorder(hash = digest, timeoutMs = 250) {
  const previous = new Map<string, Previous>();
  const observations = new WeakMap<object, CachePrefixObservation>();
  const pending = new WeakMap<object, Promise<void>>();
  let sequence = 0;
  async function measure(context: PrefixContext, endpoint: string, body: unknown, active: () => boolean) {
    const contextEpoch = restoreContextEpoch(context.contextEpoch);
    if (context.probe || !['openai', 'responses', 'anthropic','gemini'].includes(context.protocol ?? '') || typeof body !== 'string') return unavailable('unsupported');
    if (body.length > MAX_BODY) return unavailable('body-too-large');
    const wire = object(JSON.parse(body));
    const rawInput = wire.messages ?? wire.input ?? wire.contents;
    const inputs = Array.isArray(rawInput) ? rawInput : typeof rawInput === 'string' ? [rawInput] : [];
    if (inputs.length > MAX_INPUTS) return unavailable('too-many-inputs');
    const uri = new URL(endpoint);
    const currentSequence = ++sequence;
    const comparisonScope = context.sessionId ? 'session' : 'request';
    const owner = context.sessionId ?? ('request:' + (context.requestId ?? context.traceId ?? currentSequence));
    const scope = JSON.stringify([context.providerId, context.model, context.protocol, owner, uri.origin, uri.pathname]);
    const tools = JSON.stringify(wire.tools ?? []);
    const instructions = JSON.stringify(wire.instructions ?? wire.system ?? wire.systemInstruction ?? inputs.filter(item => object(item).role === 'system'));
    const options = JSON.stringify(Object.fromEntries(Object.entries(wire).filter(([key]) => ![
      'messages', 'input', 'contents','instructions', 'system','systemInstruction', 'tools', 'stream', 'stream_options', 'max_tokens', 'max_output_tokens', 'max_completion_tokens',
    ].includes(key))));
    const hashes = await Promise.all([scope, tools, instructions, options, ...inputs.map(item => JSON.stringify(item))].map(hash));
    const [routeDigest, toolHash, instructionHash, optionHash, ...inputHashes] = hashes;
    const recipeDigest = await hash(JSON.stringify(['cache-prefix-v1', toolHash, instructionHash, optionHash]));
    const saved = previous.get(routeDigest);
    let common = 0;
    while (saved && common < saved.inputs.length && common < inputHashes.length && saved.inputs[common] === inputHashes[common]) common++;
    const change: Change = !saved ? 'first-request' : saved.sequence > currentSequence ? 'concurrent'
      : saved.tools !== toolHash ? 'tools' : saved.instructions !== instructionHash ? 'instructions'
        : saved.options !== optionHash ? 'options' : common < Math.min(saved.inputs.length, inputHashes.length) ? 'input'
          : inputHashes.length > saved.inputs.length ? 'append' : inputHashes.length < saved.inputs.length ? 'shortened' : 'unchanged';
    const epochTransition = !contextEpoch ? undefined : change === 'concurrent' ? 'concurrent' as const
      : !saved?.epochId ? 'first-observed' as const : saved.epochId === contextEpoch.id ? 'unchanged' as const : 'advanced' as const;
    if (active() && change !== 'concurrent') {
      previous.delete(routeDigest);
      previous.set(routeDigest, { epochId: contextEpoch?.id, sequence: currentSequence, tools: toolHash, instructions: instructionHash, options: optionHash, inputs: inputHashes });
      if (previous.size > MAX_ROUTES) previous.delete(previous.keys().next().value!);
    }
    return { revision: 1, source: 'final-wire', state: 'recorded', routeDigest, recipeDigest, comparisonScope, change,
      ...(contextEpoch ? { contextEpoch, epochTransition } : {}),
      commonInputItems: common, inputItems: inputs.length,
      segmentBytes: { tools: new TextEncoder().encode(tools).length, instructions: new TextEncoder().encode(instructions).length,
        options: new TextEncoder().encode(options).length } } as CachePrefixObservation;
  }
  return {
    async observe(context: PrefixContext, endpoint: string, body: unknown): Promise<void> {
      const key = context as object;
      if (pending.has(key)) return pending.get(key);
      let active = true;
      const operation = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limited = new Promise<CachePrefixObservation>(resolve => { timer = setTimeout(() => resolve(unavailable('timeout')), timeoutMs); });
        try {
          const result = await Promise.race([measure(context, endpoint, body, () => active).catch(() => unavailable('hash-unavailable')), limited]);
          active = false; observations.set(key, result);
        } finally { if (timer !== undefined) clearTimeout(timer); }
      })();
      pending.set(key, operation); await operation;
    },
    read(context: object): CachePrefixObservation | undefined {
      const value = observations.get(context); return value ? structuredClone(value) : undefined;
    },
  };
}
const recorder = createCachePrefixRecorder();
export const observeCachePrefix = (context: PrefixContext | undefined, endpoint: string, body: unknown) => context ? recorder.observe(context, endpoint, body) : Promise.resolve();
export const readCachePrefix = (context: object) => recorder.read(context);

export function restoreCachePrefix(raw: unknown): CachePrefixObservation | undefined {
  const value = object(raw);
  if (value.revision !== 1 || value.source !== 'final-wire') return;
  if (value.state === 'not-recorded') return ['unsupported','body-too-large','too-many-inputs','hash-unavailable','timeout'].includes(String(value.reason))
    ? unavailable(value.reason as NonNullable<CachePrefixObservation['reason']>) : undefined;
  if (value.state !== 'recorded' || !['session','request'].includes(String(value.comparisonScope)) || ![value.routeDigest,value.recipeDigest].every(item => typeof item === 'string' && /^[a-f0-9]{64}$/.test(item))
    || !['first-request','tools','instructions','options','input','append','shortened','unchanged','concurrent'].includes(String(value.change))
    || ![value.commonInputItems,value.inputItems].every(item => Number.isSafeInteger(item) && Number(item)>=0 && Number(item)<=MAX_INPUTS)
    || Number(value.commonInputItems)>Number(value.inputItems)) return;
  const contextEpoch = restoreContextEpoch(value.contextEpoch);
  const epochTransition = contextEpoch && ['first-observed','advanced','unchanged','concurrent'].includes(String(value.epochTransition))
    ? value.epochTransition as CachePrefixObservation['epochTransition'] : undefined;
  const bytes = object(value.segmentBytes);
  if (!['tools','instructions','options'].every(key => Number.isSafeInteger(bytes[key]) && Number(bytes[key])>=0 && Number(bytes[key])<=MAX_BODY*4)) return;
  return {revision:1,source:'final-wire',state:'recorded',...(contextEpoch?{contextEpoch,epochTransition}:{}),routeDigest:value.routeDigest as string,recipeDigest:value.recipeDigest as string,comparisonScope:value.comparisonScope as 'session'|'request',
    change:value.change as Change,commonInputItems:value.commonInputItems as number,inputItems:value.inputItems as number,
    segmentBytes:{tools:bytes.tools as number,instructions:bytes.instructions as number,options:bytes.options as number}};
}
