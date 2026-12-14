import type { ActivityPhase } from '../api/agentActivity';

export type CompanionInteraction = 'hello' | 'pat' | 'cheer' | 'highFive' | 'comfort';

export interface CompanionMemory {
  version: 1;
  name: string;
  interactions: Record<CompanionInteraction, number>;
  sharedRuns: number;
  completedRuns: number;
  activeDays: string[];
  recentRuns: string[];
  lastSeenAt: number;
}

export interface CompanionContextAction {
  interaction: CompanionInteraction;
  label: string;
  description: string;
}

interface CompanionStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const COMPANION_MEMORY_STORAGE_KEY = 'codeghost.companion.memory.v1';
export const DEFAULT_COMPANION_NAME = '小幽';
export const MAX_COMPANION_NAME_LENGTH = 12;
export const LONG_TASK_COMPANION_DELAY_MS = 45_000;
export const COMPANION_REACTION_DURATION_MS = 4_800;

const MAX_MEMORY_COUNT = 999_999;
const MAX_ACTIVE_DAYS = 30;
const MAX_RECENT_RUNS = 128;
const MAX_RUN_SIGNATURE_LENGTH = 80;
const DAY_MS = 24 * 60 * 60 * 1_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RUN_SIGNATURE_PATTERN = /^[\w:.-]+$/;
const TERMINAL_PHASES: ActivityPhase[] = ['done', 'attention', 'error', 'stopped'];
const INTERACTIONS: CompanionInteraction[] = ['hello', 'pat', 'cheer', 'highFive', 'comfort'];

const EMPTY_INTERACTIONS: Record<CompanionInteraction, number> = {
  hello: 0,
  pat: 0,
  cheer: 0,
  highFive: 0,
  comfort: 0,
};

function boundedCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(MAX_MEMORY_COUNT, Math.max(0, Math.trunc(value)));
}

function boundedTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(value)));
}

function dayStamp(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addActiveDay(days: string[], timestamp: number): string[] {
  return [...new Set([...days, dayStamp(timestamp)])].slice(-MAX_ACTIVE_DAYS);
}

function cleanStringList(value: unknown, pattern: RegExp, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(item => typeof item === 'string' && pattern.test(item)))].slice(-limit);
}

function sanitizeMemory(value: unknown, now: number): CompanionMemory {
  if (!value || typeof value !== 'object') return createCompanionMemory(now);
  const raw = value as Partial<CompanionMemory>;
  if (raw.version !== undefined && raw.version !== 1) return createCompanionMemory(0);
  const rawInteractions = raw.interactions && typeof raw.interactions === 'object' ? raw.interactions : {};
  const interactions = { ...EMPTY_INTERACTIONS };
  INTERACTIONS.forEach(interaction => {
    interactions[interaction] = boundedCount((rawInteractions as Record<string, unknown>)[interaction]);
  });
  return {
    version: 1,
    name: normalizeCompanionName(raw.name) || DEFAULT_COMPANION_NAME,
    interactions,
    sharedRuns: boundedCount(raw.sharedRuns),
    completedRuns: boundedCount(raw.completedRuns),
    activeDays: cleanStringList(raw.activeDays, DAY_PATTERN, MAX_ACTIVE_DAYS),
    recentRuns: cleanStringList(raw.recentRuns, RUN_SIGNATURE_PATTERN, MAX_RECENT_RUNS)
      .filter(signature => signature.length <= MAX_RUN_SIGNATURE_LENGTH),
    lastSeenAt: boundedTimestamp(raw.lastSeenAt),
  };
}

/** 创建不包含项目、会话或模型数据的本地陪伴记忆。 */
export function createCompanionMemory(now = Date.now()): CompanionMemory {
  return {
    version: 1,
    name: DEFAULT_COMPANION_NAME,
    interactions: { ...EMPTY_INTERACTIONS },
    sharedRuns: 0,
    completedRuns: 0,
    activeDays: [],
    recentRuns: [],
    lastSeenAt: boundedTimestamp(now),
  };
}

/** 清理用户给精灵设置的本地昵称；空结果交由调用方处理。 */
export function normalizeCompanionName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return Array.from(cleaned).slice(0, MAX_COMPANION_NAME_LENGTH).join('');
}

/** 从指定存储读取并迁移陪伴记忆；损坏或不可读时返回安全默认值。 */
export function readCompanionMemory(storage: CompanionStorage, now = Date.now()): CompanionMemory {
  try {
    const text = storage.getItem(COMPANION_MEMORY_STORAGE_KEY);
    return text ? sanitizeMemory(JSON.parse(text), now) : createCompanionMemory(0);
  } catch {
    return createCompanionMemory(0);
  }
}

/** 把陪伴记忆写入指定本地存储，并用布尔结果显式报告失败。 */
export function saveCompanionMemory(storage: CompanionStorage, memory: CompanionMemory): boolean {
  try {
    storage.setItem(COMPANION_MEMORY_STORAGE_KEY, JSON.stringify(memory));
    return true;
  } catch {
    return false;
  }
}

/** 更新最近见面时间，不增加互动或任务计数。 */
export function touchCompanionMemory(memory: CompanionMemory, now = Date.now()): CompanionMemory {
  return { ...memory, lastSeenAt: Math.max(memory.lastSeenAt, Math.trunc(now)) };
}

/** 记录一次用户主动互动，并按本地日期维护最多三十个活跃日。 */
export function recordCompanionInteraction(
  memory: CompanionMemory,
  interaction: CompanionInteraction,
  now = Date.now(),
): CompanionMemory {
  return {
    ...memory,
    interactions: {
      ...memory.interactions,
      [interaction]: boundedCount(memory.interactions[interaction] + 1),
    },
    activeDays: addActiveDay(memory.activeDays, now),
    lastSeenAt: Math.max(memory.lastSeenAt, Math.trunc(now)),
  };
}

/** 按匿名运行签名去重记录终态，不保存工作区路径、提示词或文件名。 */
export function recordCompanionRun(
  memory: CompanionMemory,
  signature: string,
  phase: ActivityPhase,
  now = Date.now(),
): CompanionMemory {
  if (signature.length > MAX_RUN_SIGNATURE_LENGTH) return memory;
  const cleanSignature = signature;
  if (!TERMINAL_PHASES.includes(phase) || !RUN_SIGNATURE_PATTERN.test(cleanSignature)) return memory;
  if (memory.recentRuns.includes(cleanSignature)) return memory;
  return {
    ...memory,
    sharedRuns: boundedCount(memory.sharedRuns + 1),
    completedRuns: boundedCount(memory.completedRuns + (phase === 'done' ? 1 : 0)),
    activeDays: addActiveDay(memory.activeDays, now),
    recentRuns: [...memory.recentRuns, cleanSignature].slice(-MAX_RECENT_RUNS),
    lastSeenAt: Math.max(memory.lastSeenAt, Math.trunc(now)),
  };
}

/** 汇总用户主动互动次数。 */
export function companionInteractionCount(memory: CompanionMemory): number {
  return INTERACTIONS.reduce((total, interaction) => total + memory.interactions[interaction], 0);
}

/** 根据真实并肩轮次和主动互动给出非竞争性的默契称呼。 */
export function companionBondLabel(memory: CompanionMemory): string {
  const bond = memory.sharedRuns * 2 + companionInteractionCount(memory);
  if (bond >= 40) return '老搭档';
  if (bond >= 16) return '默契搭档';
  if (bond >= 5) return '渐渐熟悉';
  return '初次见面';
}

/** 生成只依赖本机时间与本地计数的欢迎语，不推断用户真实情绪。 */
export function companionWelcomeLine(memory: CompanionMemory, now = Date.now()): string {
  if (memory.lastSeenAt <= 0) return `我是${memory.name}，住在代码旁边。摸摸头，我们认识一下？`;
  if (now - memory.lastSeenAt >= DAY_MS) return `欢迎回来，代码还在，${memory.name}也在。`;
  if (memory.sharedRuns > 0) return `又见面了，我们已经并肩走过 ${memory.sharedRuns} 轮。`;
  const hour = new Date(now).getHours();
  if (hour < 5) return '还没睡呀？这一轮做稳，也记得给自己留点休息。';
  if (hour < 12) return '早上好，今天第一行代码也一起写。';
  if (hour < 18) return '下午好，键盘和灵感都已就位。';
  return '晚上好，我在代码旁边陪你收尾。';
}

/** 长任务达到阈值后给出一次克制的陪伴提示，不伪造进度。 */
export function companionLongRunLine(phase: ActivityPhase, elapsedMs: number): string {
  if (elapsedMs < LONG_TASK_COMPANION_DELAY_MS) return '';
  if (phase === 'waiting') return '慢慢决定，我会安静等着，不替你点头。';
  if (['thinking', 'reading', 'coding', 'running', 'verifying'].includes(phase)) {
    return '我还在。正在发生的操作都会照实记下来。';
  }
  return '';
}

/** 根据真实任务阶段给出一个有意义的第二互动动作。 */
export function companionContextAction(phase: ActivityPhase, name: string): CompanionContextAction {
  if (phase === 'done') {
    return { interaction: 'highFive', label: `和${name}击掌`, description: '庆祝本轮完成，只播放本地互动动画。' };
  }
  if (phase === 'error' || phase === 'attention') {
    return { interaction: 'comfort', label: '抱一下', description: '先缓一缓，再根据真实错误证据继续。' };
  }
  if (phase === 'waiting' || phase === 'stopping' || phase === 'stopped') {
    return { interaction: 'comfort', label: '陪我一会儿', description: '只回应陪伴，不会确认、恢复或停止任务。' };
  }
  if (phase === 'idle') {
    return { interaction: 'cheer', label: '开工暗号', description: '和精灵约定开工，不会自动发送任务。' };
  }
  return { interaction: 'cheer', label: `给${name}打气`, description: '播放加油动作，不改变任务执行状态。' };
}

/** 为用户主动动作生成阶段化回应，不调用模型或隐藏真实任务信息。 */
export function companionInteractionLine(
  interaction: CompanionInteraction,
  phase: ActivityPhase,
  name: string,
  count = 0,
): string {
  const index = Number.isFinite(count) ? Math.abs(Math.trunc(count)) % 3 : 0;
  if (interaction === 'hello') return `${name}在呢。你写需求，我守着代码。`;
  if (interaction === 'pat') return [
    '收到摸摸，能量条悄悄满了一格。',
    '嘿嘿，头顶这撮代码都翘起来了。',
    '摸摸收到了，送你一点好心情。',
  ][index];
  if (interaction === 'highFive') return [
    '啪！这一轮是我们一起拿下的。',
    '击掌！这份小小的成就值得开心一下。',
    '接住你的击掌，成果也记得查收。',
  ][index];
  if (interaction === 'comfort' && (phase === 'error' || phase === 'attention')) {
    return ['先抱一下。问题还在，但你不用一个人扛。', '给你一个抱抱。歇一下，再一起看错误。', '卡住不等于白忙，先给自己一点耐心。'][index];
  }
  if (interaction === 'comfort') return '我就在这里。慢慢来，不替你做决定。';
  if (phase === 'idle') return `暗号对上了，${name}上线。`;
  return ['打气收到，我继续盯紧这一轮。', '这份加油收到了，咱们一行一行来。', '你在旁边，写代码也多了一点仪式感。'][index];
}

/** 根据真实终态生成一次收尾邀请，保持完成、失败与停止语义分离。 */
export function companionRunEndLine(phase: ActivityPhase, name: string): string {
  if (phase === 'done') return `这一轮收工。${name}把手举好了，来击个掌？`;
  if (phase === 'error' || phase === 'attention') return '这次没跑顺。先看看真实证据，我陪你一起拆。';
  if (phase === 'stopped') return '已经停稳了。已有变更不会消失，下一步由你决定。';
  return '';
}
