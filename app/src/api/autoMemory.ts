// ══════════════════════════════════════════════════
// 自动记忆（Auto Memory）
//
// 竞品的 auto memory 解决的是一个具体问题：用户在一次会话里说过的偏好、
// 踩过的环境坑、项目的构建命令，下次开会话就全忘了，只能重复交代。
// 本模块负责「从会话里找出值得长期记住的东西」，写入仍复用手动项目记忆的存储。
//
// 三条硬原则：
// 1. 只提候选，绝不静默写入。自动记忆一旦猜错就会长期污染每次对话的上下文，
//    代价远高于让用户多点一次确认。
// 2. 只记稳定事实，不记一次性内容。单次报错的堆栈、某个临时文件路径、
//    一次性的任务目标都不是记忆；「这台机器的 bash 里没有 dirname」才是。
// 3. 抽取是纯函数、零副作用、零网络调用。它读的是已经发生的会话文本，
//    不额外唤起模型，也不触碰工作区文件。
// ══════════════════════════════════════════════════

import type { ChatMessage } from './chat';
import { chatContentToText } from './chat';
import {
  MAX_PROJECT_MEMORIES,
  listProjectMemories,
  newProjectMemory,
  saveProjectMemory,
} from './projectMemory';
import {
  newUserMemory,
  saveUserMemory,
  type UserMemoryKind,
} from './userMemory';

/**
 * 会话样本的最小契约。
 *
 * 刻意不直接依赖 ChatMessage：设置面板拿到的是 UI 消息（没有工具交换记录），
 * Agent 主循环拿到的是 ChatMessage（有）。两者都只需提供"角色 + 文本"，
 * toolExchange 是加分项——有就多抽一类，没有也不影响其余抽取。
 */
export interface MemorySourceMessage {
  role: string;
  text: string;
  toolExchange?: Array<{ name?: string; content?: string; isError?: boolean }>;
}

/** 把 Agent 侧的结构化消息转成抽取样本。 */
export function chatMessagesToSources(messages: ChatMessage[]): MemorySourceMessage[] {
  return messages.map(message => ({
    role: message.role,
    text: chatContentToText(message.content),
    toolExchange: message.toolExchange?.map(item => ({ name: item.call?.name, content: item.content, isError: item.isError })),
  }));
}

/** 把 UI 侧消息转成抽取样本；content 可能是富文本，只取可读文本。 */
export function uiMessagesToSources(messages: Array<{ role?: string; content?: unknown }>): MemorySourceMessage[] {
  const known = new Set(['user', 'assistant', 'system', 'tool']);
  return messages.map(message => ({
    // tool 单独保留：UI 的工具输出消息里才有命令失败的原文，归到 user 会走错分支。
    role: known.has(message.role ?? '') ? (message.role as string) : 'user',
    text: typeof message.content === 'string' ? message.content : message.content == null ? '' : String(message.content),
  }));
}

export type MemoryCandidateKind = 'preference' | 'environment' | 'project';

/** 记忆要落到哪一层：跨项目个人记忆，还是当前工作区的长期记忆。 */
export type MemoryScope = 'user' | 'workspace';

export interface MemoryCandidate {
  id: string;
  kind: MemoryCandidateKind;
  /** 建议落库层级；用户可以在界面上改，提交时以候选自身的 scope 为准。 */
  scope: MemoryScope;
  title: string;
  content: string;
  /** 为什么这条被挑出来——给用户判断要不要留，避免"AI 觉得重要"却说不出理由。 */
  reason: string;
}

const CANDIDATE_KIND_LABEL: Record<MemoryCandidateKind, string> = {
  preference: '用户偏好',
  environment: '本机环境',
  project: '项目事实',
};

export function memoryCandidateKindLabel(kind: MemoryCandidateKind): string {
  return CANDIDATE_KIND_LABEL[kind] ?? '其他';
}

export function memoryScopeLabel(scope: MemoryScope): string {
  return scope === 'user' ? '跨项目' : '本工作区';
}

/**
 * 候选的默认落库层级。
 *
 * 判断依据是「这条事实的适用范围」而不是「它有多重要」：
 * - `preference`（我习惯用 pnpm）、`environment`（这台机器没有 dirname）跨项目成立；
 * - `project`（本仓库的验证命令、错误处理约定）只在这个仓库里成立，
 *   写成跨项目记忆会污染其它项目。
 */
export function defaultMemoryScope(kind: MemoryCandidateKind): MemoryScope {
  return kind === 'project' ? 'workspace' : 'user';
}

/** 把候选种类映射到用户级记忆的分类标签。 */
function userMemoryKindOf(kind: MemoryCandidateKind): UserMemoryKind {
  return kind === 'environment' ? 'environment' : kind === 'project' ? 'convention' : 'preference';
}

/**
 * 明确的偏好表述。只匹配带主语的祈使/陈述，不匹配疑问句与转述，
 * 否则「要不要以后都用 pnpm？」也会被当成偏好。
 */
const PREFERENCE_PATTERNS: Array<{ pattern: RegExp; hint: string }> = [
  { pattern: /(?:以后|下次|之后|接下来)(?:都|一律|尽量|默认)?(?:要|用|别|不要|改用)/, hint: '包含“以后/下次”的长期要求' },
  { pattern: /(?:请|帮我)?记住(?:一下)?[:：]?/, hint: '用户明确要求记住' },
  { pattern: /^(?:不要|别|never)[^。！？\n]{2,40}$/, hint: '明确的禁止性要求' },
  { pattern: /(?:总是|一律|默认)(?:要|用|不要|别)/, hint: '无条件的默认做法' },
  { pattern: /(?:我(?:们)?(?:项目|团队|这边))(?:统一|约定|规定)/, hint: '团队/项目约定' },
];

/** 本机环境不可用命令的信号。这些都是工具真实返回的失败文本，不是猜测。 */
const MISSING_COMMAND_PATTERNS: RegExp[] = [
  /command not found[:：]?\s*([A-Za-z0-9_.-]{2,32})/,
  /['"“]?([A-Za-z0-9_.-]{2,32})['"”]?\s*不是内部或外部命令/,
  /No such file or directory[:：].*?\b([A-Za-z0-9_.-]{2,32})\b/,
  /The term ['"']?([A-Za-z0-9_.-]{2,32})['"']? is not recognized/,
];

/**
 * 疑问句标记。
 * 「要不要以后都用 pnpm？」是在征求意见，不是已生效的要求；
 * 把它记成偏好会让 Agent 在用户还没决定时就开始照做。
 */
const QUESTION_MARKERS = /(?:要不要|是不是|能不能|可不可以|该不该|好不好|行不行|对不对|需不需要|[吗呢])[?？]?\s*$|[?？]\s*$/;
const IGNORED_MISSING_COMMANDS = new Set(['dirname', 'cd', 'echo', 'head', 'tail', 'cat', 'grep', 'sed', 'awk', 'ls', 'rm', 'cp', 'mv']);

const MAX_TITLE_CHARS = 60;
const MAX_CONTENT_CHARS = 600;
const MAX_CANDIDATES = 12;

function normalizeLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncate(value: string, limit: number): string {
  const text = normalizeLine(value);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

let candidateSeq = 0;
function nextCandidateId(kind: MemoryCandidateKind): string {
  candidateSeq += 1;
  return `auto-${kind}-${Date.now().toString(36)}-${candidateSeq}`;
}

/**
 * 从一次会话中抽取值得长期记忆的候选。
 *
 * 入参是会话消息本身（含工具交换），因此既看得到用户说了什么，
 * 也看得到命令真实返回了什么——后者是「本机环境」类记忆唯一可信的来源。
 */
export function extractMemoryCandidates(messages: MemorySourceMessage[]): MemoryCandidate[] {
  const candidates: MemoryCandidate[] = [];
  const seen = new Set<string>();

  const push = (kind: MemoryCandidateKind, title: string, content: string, reason: string) => {
    const key = `${kind}:${title.toLowerCase()}`;
    if (seen.has(key) || candidates.length >= MAX_CANDIDATES) return;
    seen.add(key);
    candidates.push({ id: nextCandidateId(kind), kind, scope: defaultMemoryScope(kind), title: truncate(title, MAX_TITLE_CHARS), content: truncate(content, MAX_CONTENT_CHARS), reason });
  };

  for (const message of messages) {
    if (message.role === 'system') continue;

    if (message.role === 'user') {
      const text = message.text || '';
      if (!text.trim()) continue;
      for (const line of text.split(/\r?\n/)) {
        const normalized = normalizeLine(line);
        // 太长的段落通常是粘贴的代码或日志，不是一句可长期执行的偏好。
        if (!normalized || normalized.length > 160) continue;
        const matched = PREFERENCE_PATTERNS.find(item => item.pattern.test(normalized));
        if (!matched || QUESTION_MARKERS.test(normalized)) continue;
        push('preference', normalized, normalized, matched.hint);
      }
    }

    // 环境类候选的两条来源：结构化的工具交换记录（最准），
    // 以及消息正文里出现的命令不存在错误（UI 侧没有工具记录时的退路）。
    // 非用户消息（模型回复、工具输出）都参与环境类扫描：
    // UI 侧没有结构化的工具记录，错误文本就落在这些消息里。
    const exchangeOutputs = (message.toolExchange ?? []).map(item => item.content || '');
    const corpus = message.role === 'user' ? [] : [...exchangeOutputs, message.text || ''];
    for (const output of corpus) {
      if (!output || !/not found|不是内部或外部命令|is not recognized|No such file/i.test(output)) continue;
      for (const pattern of MISSING_COMMAND_PATTERNS) {
        const match = pattern.exec(output);
        const command = match?.[1];
        if (!command || IGNORED_MISSING_COMMANDS.has(command.toLowerCase())) continue;
        push(
          'environment',
          `本机命令不可用：${command}`,
          `在本工作区执行时，命令 ${command} 不可用（工具返回：${truncate(output, 120)}）。需要同类能力时先换其他命令，或用 command_exists 确认后再用。`,
          '执行返回了“命令不存在”类错误',
        );
      }
    }
    for (const exchange of message.toolExchange ?? []) {
      if (exchange.name !== 'discover_project_checks') continue;
      const commands = extractCheckCommands(safeJson(exchange.content || ''));
      for (const command of commands) {
        push('project', `项目检查命令：${command}`, `本项目的验证命令为 ${command}。改动后优先用这条命令做最小验证，不要临时编造其他命令。`, 'discover_project_checks 返回的可用命令');
      }
    }
  }

  return candidates;
}

function safeJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

/** 从 discover_project_checks 的返回里取出可执行命令，兼容几种常见包装形态。 */
function extractCheckCommands(value: unknown): string[] {
  const found: string[] = [];
  const walk = (item: unknown) => {
    if (!item || typeof item !== 'object' || found.length >= 4) return;
    if (Array.isArray(item)) {
      for (const entry of item) walk(entry);
      return;
    }
    const record = item as Record<string, unknown>;
    if (Array.isArray(record.checks) && Array.isArray(record.unavailable)) {
      walk(record.checks); // 缺失工具链候选不能写成“已可用验证命令”。
      return;
    }
    const cmd = typeof record.cmd === 'string' ? record.cmd.trim() : '';
    const args = Array.isArray(record.args) ? record.args.map(String) : [];
    if (cmd) {
      const full = [cmd, ...args].join(' ').trim();
      if (full) found.push(full);
    }
    for (const nested of Object.values(record)) if (nested && typeof nested === 'object') walk(nested);
  };
  walk(value);
  return Array.from(new Set(found));
}

export interface CommitMemoryResult {
  saved: number;
  skipped: number;
  failed: number;
  retryIds: string[];
  savedToUser: number;
  savedToWorkspace: number;
  /** 只有「本该保存却没保存成」时才给出原因，例如工作区级候选没有工作区。 */
  error?: string;
}

/**
 * 把选中的候选写入对应的记忆层。
 *
 * 落库层级以候选自身的 `scope` 为准（界面上可以改），而不是一刀切写进工作区：
 * 「我习惯用 pnpm」写进某个仓库就只在那一个仓库生效，等于没记住。
 *
 * 已经存在的同名记忆会被跳过而不是重复追加——自动记忆最容易失控的地方
 * 就是每跑一次任务就多一条几乎一样的条目。
 */
export async function commitMemoryCandidates(
  workspacePath: string,
  candidates: MemoryCandidate[],
): Promise<CommitMemoryResult> {
  const result: CommitMemoryResult = { saved: 0, skipped: 0, failed: 0, retryIds: [], savedToUser: 0, savedToWorkspace: 0 };
  if (!candidates.length) return result;
  const hasWorkspace = Boolean(workspacePath.trim());

  for (const candidate of candidates) {
    const title = candidate.title.trim();
    if (!title) { result.skipped += 1; continue; }
    if (candidate.scope === 'user') {
      const saved = await saveUserMemory({ ...newUserMemory(userMemoryKindOf(candidate.kind)), title, content: candidate.content.trim() }, null, { dedupeTitle: true });
      if (saved.ok && saved.duplicate) { result.skipped += 1; continue; }
      if (saved.ok) { result.saved += 1; result.savedToUser += 1; continue; }
      result.failed += 1;
      result.retryIds.push(candidate.id);
      result.error ??= saved.message;
      continue;
    }
    if (!hasWorkspace) {
      result.failed += 1;
      result.retryIds.push(candidate.id);
      result.error ??= '项目事实类候选需要先选择工作区';
      continue;
    }
    const saved = await saveProjectMemory(workspacePath, { ...newProjectMemory(), title, content: candidate.content.trim(), enabled: true }, null, { dedupeTitle: true });
    if (saved.ok && saved.duplicate) { result.skipped += 1; continue; }
    if (saved.ok) { result.saved += 1; result.savedToWorkspace += 1; continue; }
    result.failed += 1;
    result.retryIds.push(candidate.id);
    result.error ??= saved.message;
  }
  return result;
}

/** 记忆剩余容量提示，避免用户点了保存才发现写不进去。 */
export function memoryCapacityNote(workspacePath: string | undefined): string {
  if (!workspacePath) return '未选择工作区，暂不能保存项目事实类记忆；个人偏好与本机环境仍可保存到跨项目记忆';
  const used = listProjectMemories(workspacePath).length;
  return `当前工作区已保存 ${used}/${MAX_PROJECT_MEMORIES} 条记忆`;
}

/** 提交结果的可读摘要。 */
export function describeCommitResult(result: CommitMemoryResult): string {
  if (!result.saved && !result.skipped && !result.failed) return '没有需要保存的候选';
  const parts = [
    result.saved ? `已保存 ${result.saved} 条（跨项目 ${result.savedToUser} 条 · 本工作区 ${result.savedToWorkspace} 条）` : '没有新增记忆',
    result.skipped ? `跳过 ${result.skipped} 条重复或无标题项` : '',
    result.failed ? `${result.failed} 条未保存，候选仍保留` : '',
    result.error ?? '',
  ].filter(Boolean);
  return parts.join('；');
}
