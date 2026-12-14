import { estimateTextTokens } from './textTokenEstimate';

export type ThinkingBlock = { type: 'thinking'; thinking: string; signature: string } | { type: 'redacted_thinking'; data: string };
export interface ResponsesReasoningItem {
  type: 'reasoning';
  id?: string;
  summary: Array<{ type: 'summary_text'; text: string }>;
  encrypted_content?: string;
  status?: 'in_progress' | 'completed' | 'incomplete';
}
export type ResponsesOutputItem = ResponsesReasoningItem
  | { type: 'message'; role: 'assistant'; content: Array<Record<string, unknown>>; id?: string; status?: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string; id?: string; status?: string };
export interface ReasoningReplay {
  providerId: string;
  model: string;
  protocol: 'openai' | 'anthropic' | 'responses' | 'gemini';
  content?: string;
  blocks?: ThinkingBlock[];
  items?: ResponsesReasoningItem[];
  output?: ResponsesOutputItem[];
  geminiParts?: import('./geminiWire').GeminiPart[];
  geminiCallIds?: string[];
}

export function matchingReplay(replay: ReasoningReplay | undefined, target: { providerId: string; model: string } | undefined, protocol: ReasoningReplay['protocol']): ReasoningReplay | undefined {
  return target && replay?.providerId === target.providerId && replay.model === target.model && replay.protocol === protocol ? replay : undefined;
}

export function reasoningReplayTokens(replay: ReasoningReplay | undefined,
  target?: { providerId: string; model: string; protocol: ReasoningReplay['protocol'] }): number {
  const matched = target ? matchingReplay(replay, target, target.protocol) : replay;
  if (!matched) {
    return 0;
  }
  const payload = matched.protocol === 'responses' ? matched.output?.filter(item => item.type === 'reasoning') ?? matched.items
    : matched.protocol === 'anthropic' ? matched.blocks : matched.protocol === 'gemini'
      ? matched.geminiParts?.filter(part=>part.thought||part.thoughtSignature).map(part=>({thought:part.thought,thoughtSignature:part.thoughtSignature,text:part.thought?part.text:undefined})) : matched.content;
  return payload ? estimateTextTokens(JSON.stringify(payload)) : 0;
}

export function reasoningReplayCount(replay: ReasoningReplay | undefined,
  target: { providerId: string; model: string; protocol: ReasoningReplay['protocol'] }): number {
  const matched = matchingReplay(replay, target, target.protocol);
  if (!matched) {
    return 0;
  }
  return matched.protocol === 'responses' ? matched.output?.filter(item => item.type === 'reasoning').length
    ?? matched.items?.length ?? 0
    : matched.protocol === 'anthropic' ? matched.blocks?.length ?? 0 : matched.protocol==='gemini'
      ? matched.geminiParts?.filter(part=>part.thought||part.thoughtSignature).length??0 : matched.content ? 1 : 0;
}

export class AnthropicThinkingReplay {
  private readonly blocks = new Map<number, ThinkingBlock>();
  observe(event: Record<string, any>): void {
    const index = Number(event.index ?? 0);
    if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block?.type === 'thinking') this.blocks.set(index, { type: 'thinking', thinking: typeof block.thinking === 'string' ? block.thinking : '', signature: typeof block.signature === 'string' ? block.signature : '' });
      if (block?.type === 'redacted_thinking' && typeof block.data === 'string') this.blocks.set(index, { type: 'redacted_thinking', data: block.data });
    }
    const block = this.blocks.get(index);
    if (event.type !== 'content_block_delta' || block?.type !== 'thinking') return;
    if (event.delta?.type === 'thinking_delta' && typeof event.delta.thinking === 'string') block.thinking += event.delta.thinking;
    if (event.delta?.type === 'signature_delta' && typeof event.delta.signature === 'string') block.signature += event.delta.signature;
  }
  snapshot(): ThinkingBlock[] {
    return [...this.blocks].sort(([first], [second]) => first - second).map(([, block]) => ({ ...block }))
      .filter(block => block.type === 'redacted_thinking' || Boolean(block.signature));
  }
}
