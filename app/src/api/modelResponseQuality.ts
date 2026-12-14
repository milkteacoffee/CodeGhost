const WINDOW_MS = 5 * 60_000;
const COOLDOWN_MS = 60_000;
const MAX_SCOPES = 256;

export type ModelAnomaly = 'repetition' | 'schema' | 'empty' | 'timeout';
type Observation = { at: number; kind: ModelAnomaly };
type QualityState = { streak: Observation[]; until?: number };
const states = new Map<string, QualityState>();

export class ModelResponseDegraded extends Error {
  readonly kind: ModelAnomaly;

  constructor(kind: ModelAnomaly) {
    super('模型连续返回异常，当前模型已暂停接单。');
    this.name = 'ModelResponseDegraded';
    this.kind = kind;
  }
}

export function modelQualityCooldown(scope: string, now = Date.now()): ModelAnomaly | undefined {
  const state = states.get(scope);
  if (state?.until && state.until > now) return state.streak.at(-1)?.kind;
}

// 请求层对每个已发送的请求只观察一次。范围由会话、路由、协议及请求类型组成。
export function observeModelQuality(scope: string, kind: ModelAnomaly | 'progress', now = Date.now()): ModelAnomaly | undefined {
  const cooling = modelQualityCooldown(scope, now);
  if (cooling) return kind === 'progress' ? undefined : cooling;
  const previous = states.get(scope);
  states.delete(scope);
  if (kind === 'progress') return;
  const streak = (previous?.streak ?? []).filter(event => event.at >= now - WINDOW_MS);
  const repeated = kind !== 'timeout' && streak.at(-1)?.kind === kind;
  streak.push({ kind, at: now });
  const open = repeated || streak.length >= 3;
  states.set(scope, { streak: streak.slice(-3), until: open ? now + COOLDOWN_MS : undefined });
  if (states.size > MAX_SCOPES) states.delete(states.keys().next().value!);
  return open ? kind : undefined;
}

export function modelTransportAnomaly(error: Error): ModelAnomaly | undefined {
  if (/^(?:TRANSPORT_TIMEOUT|STREAM_IDLE_TIMEOUT)\b/.test(error.message)) return 'timeout';
  if (/^STREAM_EMPTY_RESPONSE\b/.test(error.message)) return 'empty';
  if (/^STREAM_INVALID_TOOL_CALL\b|^STREAM_INVALID_EVENT: SSE JSON/.test(error.message)) return 'schema';
}

/** Compare complete prose lines and sentences. Preserve legitimate source and quoted examples. */
export function modelContentAnomaly(text: string, toolCount: number): ModelAnomaly | 'progress' {
  if (toolCount) return 'progress';
  if (!text.trim()) return 'empty';
  let fence: string | undefined;
  const sentences = new Set<string>();
  for (const line of text.split('\n')) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    if (/^(?: {4}|\t|\s*>)/.test(line)) continue;
    for (const sentence of line.replace(/`+[^`]*`+/g, ' ').split(/(?<=[。！？])|(?<=[.!?])\s+/u)) {
      const normalized = sentence.trim().replace(/\s+/g, ' ');
      if (normalized.length < 50) continue;
      if (sentences.has(normalized)) return 'repetition';
      sentences.add(normalized);
    }
  }
  return 'progress';
}
