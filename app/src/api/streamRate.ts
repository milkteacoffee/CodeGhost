import { estimateTextTokenWeight } from './textTokenEstimate';
import type { StreamPatch } from './streamBatch';

const WINDOW_MS = 3_000;
const SILENCE_MS = 1_800;
const REFRESH_MS = 350;

/** 仅用于当前请求的显示，不记录输出原文，不进入用量、费用或预算。 */
export function createStreamRate(clock = () => performance.now()) {
  const listeners = new Set<() => void>();
  const points: Array<{ time: number; tokens: number }> = [];
  let textLength = 0, thinkingLength = 0, lastRefresh = 0;
  let rate: number | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const publish = (next?: number) => {
    if (rate === next) return;
    rate = next;
    for (const notify of listeners) notify();
  };
  const clearWindow = () => {
    if (expiry !== undefined) clearTimeout(expiry);
    expiry = undefined;
    points.length = 0;
    publish();
  };
  const expire = () => {
    const last = points.at(-1);
    const remaining = last ? last.time + SILENCE_MS - clock() : 0;
    if (remaining > 0) expiry = setTimeout(expire, remaining);
    else clearWindow();
  };

  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    getSnapshot: () => rate,
    reset() {
      textLength = thinkingLength = 0;
      clearWindow();
    },
    sample({ streamText, streamThinking }: StreamPatch) {
      const now = clock();
      const last = points.at(-1);
      const text = streamText?.length ?? textLength;
      const thinking = streamThinking?.length ?? thinkingLength;
      if (text === textLength && thinking === thinkingLength) return;
      // 首包可能带有旧轮次的摘要。只统计首包之后可量出时间间隔的新增内容。
      if (!last || now - last.time >= SILENCE_MS || text < textLength || thinking < thinkingLength) {
        clearWindow();
        if (text || thinking) {
          lastRefresh = now;
          points.push({ time: now, tokens: 0 });
        }
      } else {
        const added = estimateTextTokenWeight(streamText?.slice(textLength) ?? '')
          + estimateTextTokenWeight(streamThinking?.slice(thinkingLength) ?? '');
        const tokens = last.tokens + added;
        points.push({ time: now, tokens });
        while (points.length > 1 && now - points[0].time > WINDOW_MS) points.shift();
        const elapsed = now - points[0].time;
        if (now - lastRefresh >= REFRESH_MS && elapsed >= REFRESH_MS) {
          lastRefresh = now;
          publish((tokens - points[0].tokens) * 1000 / elapsed);
          if (expiry === undefined) expiry = setTimeout(expire, SILENCE_MS);
        }
      }
      textLength = text;
      thinkingLength = thinking;
    },
  };
}
