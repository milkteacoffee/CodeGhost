import type { ResponsesOutputItem, ResponsesReasoningItem } from './reasoningReplay';

const MAX_REASONING_ITEMS = 128;
const MAX_REASONING_REPLAY_CHARS = 4_194_304;
const ITEM_EVENTS = new Set(['response.output_item.added', 'response.output_item.done']);
const ITEM_STATUSES = new Set(['in_progress', 'completed', 'incomplete']);

function reasoningItem(value: unknown): ResponsesReasoningItem | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const item = value as Record<string, unknown>;
  if (item.type !== 'reasoning') {
    return undefined;
  }
  const summary = (Array.isArray(item.summary) ? item.summary : [])
    .filter(part => part?.type === 'summary_text' && typeof part.text === 'string')
    .map(part => ({ type: 'summary_text' as const, text: part.text as string }));
  const result: ResponsesReasoningItem = { type: 'reasoning', summary };
  if (typeof item.id === 'string' && item.id) {
    result.id = item.id;
  }
  if (typeof item.encrypted_content === 'string') {
    result.encrypted_content = item.encrypted_content;
  }
  if (typeof item.status === 'string' && ITEM_STATUSES.has(item.status)) {
    result.status = item.status as ResponsesReasoningItem['status'];
  }
  return result.id || result.encrypted_content || summary.length ? result : undefined;
}

function outputItem(value: unknown): ResponsesOutputItem | undefined {
  const reasoning = reasoningItem(value);
  if (reasoning || !value || typeof value !== 'object' || Array.isArray(value)) {
    return reasoning;
  }
  const item = value as Record<string, unknown>;
  if (item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
    return JSON.parse(JSON.stringify(item)) as ResponsesOutputItem;
  }
  if (item.type === 'function_call' && typeof item.call_id === 'string'
    && typeof item.name === 'string' && typeof item.arguments === 'string') {
    return JSON.parse(JSON.stringify(item)) as ResponsesOutputItem;
  }
  return undefined;
}

export class ResponsesThinkingReplay {
  private readonly items = new Map<number, ResponsesOutputItem>();

  observe(event: Record<string, any>): void {
    if (ITEM_EVENTS.has(event.type)) {
      this.record(event.item, event.output_index);
    }
    if (event.type === 'response.completed' && (!event.response?.status || event.response.status === 'completed')
      && Array.isArray(event.response?.output)) {
      const positions = new Set<number>();
      event.response.output.forEach((item: unknown, index: number) => {
        if (outputItem(item)) {
          positions.add(index);
          this.record(item, index);
        }
      });
      if (positions.size) {
        for (const index of this.items.keys()) {
          if (!positions.has(index)) {
            this.items.delete(index);
          }
        }
      }
    }
  }

  private record(value: unknown, position: unknown): void {
    const item = outputItem(value);
    if (!item) {
      return;
    }
    const known = item.id ? [...this.items].find(([, saved]) => saved.id === item.id)?.[0] : undefined;
    const index = Number.isSafeInteger(position) && Number(position) >= 0 ? Number(position)
      : known ?? (this.items.size ? Math.max(...this.items.keys()) + 1 : 0);
    const previous = this.items.get(index) ?? (known !== undefined ? this.items.get(known) : undefined);
    if (known !== undefined && known !== index) {
      this.items.delete(known);
    }
    const merged = previous?.type === item.type && (!item.id || previous.id === item.id)
      ? { ...previous, ...item } as ResponsesOutputItem : item;
    if (merged.type === 'reasoning' && previous?.type === 'reasoning'
      && !merged.summary.length && previous.id === merged.id) {
      merged.summary = previous.summary;
    }
    this.items.set(index, merged);
    if (this.items.size > MAX_REASONING_ITEMS
      || JSON.stringify([...this.items.values()]).length > MAX_REASONING_REPLAY_CHARS) {
      throw new Error('STREAM_REASONING_REPLAY_TOO_LARGE');
    }
  }

  snapshot(): ResponsesReasoningItem[] {
    return this.outputSnapshot().filter((item): item is ResponsesReasoningItem => item.type === 'reasoning');
  }

  outputSnapshot(): ResponsesOutputItem[] {
    return [...this.items].sort(([first], [second]) => first - second)
      .map(([, item]) => JSON.parse(JSON.stringify(item)) as ResponsesOutputItem);
  }
}
