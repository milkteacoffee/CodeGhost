import type { ActivityPhase } from '../api/agentActivity';

export const COMPANION_EFFECTS: Partial<Record<ActivityPhase, { lines: string[]; cooldownMs: number; ttlMs: number; count: number }>> = {
  thinking: { lines: ['正在梳理思路。', '先把问题想清楚。'], cooldownMs: 12000, ttlMs: 6500, count: 3 },
  reading: { lines: ['正在读取本轮所需文件。'], cooldownMs: 12000, ttlMs: 5000, count: 2 },
  running: { lines: ['正在等待命令的实际执行结果。'], cooldownMs: 12000, ttlMs: 5000, count: 2 },
  coding: { lines: ['正在按任务修改代码。', '改动进行中，稍后检查结果。'], cooldownMs: 12000, ttlMs: 6500, count: 3 },
  verifying: { lines: ['正在核对实际验证结果。', '验证还在进行，请稍等。'], cooldownMs: 12000, ttlMs: 6500, count: 2 },
  responding: { lines: ['正在整理这轮回复。'], cooldownMs: 12000, ttlMs: 5000, count: 2 },
  done: { lines: ['这轮任务已完成。'], cooldownMs: 60000, ttlMs: 4000, count: 4 },
};

export interface CompanionSpeech {
  id: string;
  phase: ActivityPhase;
  reaction: 'none';
  priority: number;
  text: string;
  expiresAt: number;
}

export function selectCompanionSpeech(phase: ActivityPhase, now: number, history: Map<string, number>, sequence: number): CompanionSpeech | undefined {
  const effect = COMPANION_EFFECTS[phase];
  if (!effect) return undefined;
  for (let offset = 0; offset < effect.lines.length; offset++) {
    const index = (sequence + offset) % effect.lines.length;
    const id = `${phase}:${index}`;
    const previous = history.get(id);
    if (previous !== undefined && now - previous < effect.cooldownMs) continue;
    history.set(id, now);
    return { id, phase, reaction: 'none', priority: 10, text: effect.lines[index], expiresAt: now + effect.ttlMs };
  }
  return undefined;
}

export function companionEffectCount(phase: ActivityPhase, live: boolean, freshEnding: boolean, motion: boolean, seenThinking: boolean): number {
  if (!motion) return 0;
  if (phase === 'done') return freshEnding ? 4 : 0;
  if (!live || (phase === 'responding' && !seenThinking)) return 0;
  return COMPANION_EFFECTS[phase]?.count || 0;
}
