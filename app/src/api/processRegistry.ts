import { persistentGetItem, persistentSetItem } from './persistentKv';

/**
 * 跨重启的托管进程登记表。
 *
 * 安全边界（与 processes.ts 一致，不可放松）：
 *   1. 应用重启后**不恢复控制权**。原生进程编号会被系统重用，拿旧编号去 stop/write
 *      可能命中一个完全无关的进程，这是不可接受的数据破坏风险。
 *   2. 重启后只能把旧记录标记为「上次运行遗留」，交给用户决定是否在外部核对与处理。
 *   3. 登记内容仅保留审计所需字段：命令、PID、工作区、起止时间、最后已知状态。
 *      不保存子进程输出（可能含凭据），不保存 stdin 历史。
 */

export const PROCESS_REGISTRY_KEY = 'codeghost.process-registry.v1';
export const MAX_REGISTRY_ENTRIES = 60;
const MAX_TEXT = 200;

export type RegisteredProcessStatus = 'running' | 'exited' | 'stopped' | 'unknown';

export interface RegisteredProcess {
  /** 本次应用运行内的进程 ID（process-N / pty-N），仅用于关联本轮记录。 */
  id: string;
  pid: number;
  /** 启动时的命令行（程序名 + 参数），用于用户外部核对。 */
  command: string;
  /** 工作目录，用于确认进程属于哪个工作区。 */
  cwd: string;
  workspacePath: string;
  pty: boolean;
  /** 本次应用运行的会话指纹，用于区分「本轮」与「历史遗留」。 */
  sessionId: string;
  startedAt: number;
  endedAt?: number;
  status: RegisteredProcessStatus;
  exitCode?: number;
}

export interface RegistryReport {
  /** 属于本次应用运行、仍可安全控制的进程。 */
  live: RegisteredProcess[];
  /** 上次运行遗留、控制权已失效的进程。 */
  stale: RegisteredProcess[];
}

const clean = (value: unknown, limit = MAX_TEXT): string =>
  typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').slice(0, limit) : '';
const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;

/** 组装命令行展示串。参数照原样拼接，不改写、不补全，确保用户看到的就是实际执行的。 */
export function describeCommand(cmd: string, args: readonly string[] = []): string {
  const parts = [clean(cmd, 120), ...args.map(arg => clean(arg, 120))]
    .map(part => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return parts.join(' ').slice(0, MAX_TEXT);
}

function normalize(value: unknown): RegisteredProcess | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const id = clean(raw.id, 64);
  const pid = finite(raw.pid);
  const startedAt = finite(raw.startedAt);
  const sessionId = clean(raw.sessionId, 64);
  if (!id || pid === undefined || pid <= 0 || startedAt === undefined || !sessionId) return undefined;
  const status = raw.status;
  const normalized: RegisteredProcess = {
    id,
    pid,
    command: clean(raw.command),
    cwd: clean(raw.cwd, 400),
    workspacePath: clean(raw.workspacePath, 400),
    pty: raw.pty === true,
    sessionId,
    startedAt: Math.max(0, Math.min(8.64e15, startedAt)),
    status: status === 'running' || status === 'exited' || status === 'stopped' ? status : 'unknown',
  };
  const endedAt = finite(raw.endedAt);
  if (endedAt !== undefined && endedAt >= normalized.startedAt) normalized.endedAt = endedAt;
  const exitCode = finite(raw.exitCode);
  if (exitCode !== undefined) normalized.exitCode = exitCode;
  return normalized;
}

/**
 * 读取登记表并收敛状态。
 *
 * 收敛规则：任何标记为 running 的条目，只要其 sessionId 与当前会话不同，
 * 一律降级为 unknown 并补记 endedAt 缺失。崩溃时间无法推断，不伪造退出码。
 */
export function readRegistry(currentSessionId: string, stored: string | null = persistentGetItem(PROCESS_REGISTRY_KEY)): RegisteredProcess[] {
  if (!stored) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(stored); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .slice(-MAX_REGISTRY_ENTRIES)
    .flatMap(item => {
      const entry = normalize(item);
      if (!entry) return [];
      if (entry.status === 'running' && entry.sessionId !== currentSessionId) {
        return [{ ...entry, status: 'unknown' as const, endedAt: entry.endedAt ?? entry.startedAt }];
      }
      return [entry];
    });
}

export function writeRegistry(entries: readonly RegisteredProcess[]): RegisteredProcess[] {
  const trimmed = entries.slice(-MAX_REGISTRY_ENTRIES);
  try { persistentSetItem(PROCESS_REGISTRY_KEY, JSON.stringify(trimmed)); } catch { /* 存储失败不能影响正在运行的进程管理 */ }
  return trimmed;
}

export function upsertRegistry(entries: readonly RegisteredProcess[], entry: RegisteredProcess): RegisteredProcess[] {
  const next = [...entries.filter(item => !(item.id === entry.id && item.sessionId === entry.sessionId)), entry];
  return writeRegistry(next);
}

export function updateRegistryEntry(
  entries: readonly RegisteredProcess[],
  id: string,
  sessionId: string,
  patch: Partial<Pick<RegisteredProcess, 'status' | 'endedAt' | 'exitCode'>>,
): RegisteredProcess[] {
  return writeRegistry(entries.map(item => item.id === id && item.sessionId === sessionId ? { ...item, ...patch } : item));
}

/** 把登记表分成「本轮可控」与「历史遗留」，供界面做诚实提示。 */
export function registryReport(entries: readonly RegisteredProcess[], currentSessionId: string): RegistryReport {
  const live: RegisteredProcess[] = [];
  const stale: RegisteredProcess[] = [];
  for (const entry of entries) {
    // 即使 sessionId 相同也必须要求 running：已退出/已停止的记录不提供控制入口。
    if (entry.sessionId === currentSessionId && entry.status === 'running') live.push(entry);
    else if (entry.sessionId !== currentSessionId && entry.status !== 'exited' && entry.status !== 'stopped') stale.push(entry);
  }
  return { live, stale };
}

/**
 * 生成面向用户的重启遗留说明。措辞必须明确「不恢复控制」，避免用户误以为可以继续操作。
 */
export function staleProcessNotice(stale: readonly RegisteredProcess[]): string | undefined {
  if (!stale.length) return undefined;
  const lines = stale.slice(0, 5).map(entry =>
    `· PID ${entry.pid}${entry.command ? ` · ${entry.command}` : ''}${entry.cwd ? `（${entry.cwd}）` : ''}`);
  const more = stale.length > 5 ? `\n其余 ${stale.length - 5} 项已折叠。` : '';
  return `检测到上次应用运行遗留的 ${stale.length} 个托管进程记录。这些进程可能仍在系统中运行，但 CodeGhost 不会恢复其控制权（原生编号可能已被系统重用，直接操作可能命中无关进程）。请自行确认并处理：\n${lines.join('\n')}${more}`;
}
