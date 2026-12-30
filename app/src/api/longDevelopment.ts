import { formatDuration } from '../lib/displayUnits';
import { parseCommandInvocation } from './agentCommandPolicy';
import { inspectCommandObservation } from './commandVerificationEvidence';
import { withinTaskWorkspace } from './executionAccess';
import { WISH_STOP_LABEL, type WishRun, type WishStop, type WishUsage } from './wish';
import type { ToolCall, ToolResult } from './tools';
import { verificationDigest, verificationIdentity } from './verificationIdentity';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
export const LONG_DEVELOPMENT_ROUND_LIMIT = 4096;
export const LONG_DEVELOPMENT_ARCHIVE_BYTES = 16 * 1024 * 1024;
const NO_PROGRESS_ROUNDS = 8;
const NO_DEVELOPMENT_ROUNDS = 40;
const EARLY_REPLIES_WITHOUT_PROGRESS = 2;

const chineseRequest = /^(?:(?:请(?:你)?|你|帮我|接下来|在当前项目中)\s*)*(?:(?:继续|持续|连续|一直|不间断地?|全自动|自主|自动|无人值守地?|至少)\s*)+(?:开发|编码|工作|推进|实现|修复|重构|测试|执行|处理|迭代|做)\s*(?:(?:至少|最少|不少于|超过)\s*)?(\d+(?:\.\d+)?|[一二两三四五六七八九十半]+)\s*(?:个\s*)?(小时|钟头|分钟)\s*(?:以上|左右)?(?:$|[.\s]|直到|不用|不要|以上)/;
const englishRequest = /^(?:(?:please|now)\s+)*(?:keep\s+(?:working|developing|coding|fixing)|continue\s+(?:working|developing|coding|fixing)|work|develop|code)\b[^?\n.]{0,100}?\bfor\s+(?:(?:at least|more than)\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?)\b/i;

function directRequestText(request: string): string {
  return request.normalize('NFKC')
    .replace(/^[ \t]*([`~])\1{2,}[^\n]*\n[\s\S]*?(?:^[ \t]*\1{3,}[^\n]*$|(?![\s\S]))/gm, '')
    .replace(/^[ \t]*>[^\n]*|\x60[^\x60\n]+\x60|[“「『"][^”」』"\n]*[”」』"]/gm, '')
    .replace(/\*\*|__/g, '')
    .trim();
}

/** 仅解析当前用户直接要求的持续时长。引用、代码示例和询问不能授权长时执行。 */
export function requestedDevelopmentDuration(request: string): number | undefined {
  const prose = directRequestText(request);
  if (/(?:\?|^\s*(?:(?:请问|我想知道|想了解)\s*)?(?:怎么|如何|是否|能否|能不能|例如|假如|如果|示例)|^\s*(?:can|could|how|what|if|for example)\b)/i.test(prose)) return;
  for (const clause of prose.split(/[，,。；;！!\n]/)) {
    const match = chineseRequest.exec(clause.trim()) ?? englishRequest.exec(clause.trim());
    if (!match) continue;
    const amount = match[1];
    const chineseDigits = '零一二三四五六七八九';
    const digit = (text: string) => chineseDigits.indexOf(text.replace('两', '二'));
    const tens = /^([二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(amount);
    const value = amount === '半' ? 0.5 : tens ? (tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0)
      : /^\d+(?:\.\d+)?$/.test(amount) ? Number(amount) : digit(amount);
    const milliseconds = Math.ceil(value * (/分钟|^min/i.test(match[2]) ? MINUTE_MS : HOUR_MS));
    if (Number.isSafeInteger(milliseconds) && milliseconds > 0) return milliseconds;
  }
}

/** 识别本轮的 Git 写入限制，普通项目验证仍走原有权限。 */
export function longDevelopmentGitBlock(request: string) {
  const prose = directRequestText(request);
  const noCommit = /(?:不[要得用能]|禁止|无需|别)\s*(?:做\s*|git\s*)?(?:提交|commit\b)|\b(?:do not|don't|never)\s+(?:git\s+)?commit\b/i.test(prose);
  const noPush = /(?:不[要得用能]|禁止|无需|别)\s*(?:git\s*)?(?:推送|push\b)|\b(?:do not|don't|never)\s+(?:git\s+)?push\b/i.test(prose);
  return ({ name, arguments: args }: ToolCall): boolean => {
    if (name === 'git_commit') return noCommit;
    if (name === 'git_push') return noPush;
    if ((!noCommit && !noPush) || (name !== 'exec_command' && name !== 'start_process')) return false;
    const invocation = parseCommandInvocation(args.cmd, args.args);
    if (invocation?.executable !== 'git') return false;
    const { argv } = invocation;
    let index = 0;
    while (argv[index]?.startsWith('-')) {
      index += /^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env)$/.test(argv[index]) ? 2 : 1;
    }
    return argv[index] === 'commit' && noCommit || argv[index] === 'push' && noPush;
  };
}

const READ_PROGRESS_TOOLS = new Set(['read_file', 'read_files', 'list_dir', 'list_project_files', 'project_overview',
  'search_files', 'search_content', 'search_code', 'search_symbols', 'find_references']);
const CHANGE_PROGRESS_TOOLS = new Set(['write_file', 'write_binary_file', 'replace_text', 'delete_file', 'batch_replace', 'rename_symbol', 'dispatch_subagents']);

export type LongDevelopmentPause = 'no-progress' | 'tools-unavailable' | 'archive-limit' | 'duration-unmet' | 'unverified' | WishStop | 'stopped';
export interface LongDevelopmentProgress {
  targetMs: number;
  elapsedMs: number;
  lastDevelopmentMs?: number;
  stages: number;
  wish?: WishUsage;
}
export interface LongDevelopmentResult extends LongDevelopmentProgress {
  pause?: LongDevelopmentPause;
}

export function restoreLongDevelopment(value: unknown): LongDevelopmentResult | undefined {
  if (!value || typeof value !== 'object') return;
  const { targetMs, elapsedMs, stages, lastDevelopmentMs, pause, wish } = value as Partial<LongDevelopmentResult>;
  if (targetMs === undefined || !Number.isSafeInteger(targetMs) || targetMs < 1
    || elapsedMs === undefined || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0
    || stages === undefined || !Number.isSafeInteger(stages) || stages < 1 || stages > LONG_DEVELOPMENT_ROUND_LIMIT
    || lastDevelopmentMs !== undefined && (!Number.isSafeInteger(lastDevelopmentMs) || lastDevelopmentMs < 0 || lastDevelopmentMs > elapsedMs)
    || pause !== undefined && !['no-progress', 'tools-unavailable', 'archive-limit', 'duration-unmet'].includes(pause)
      && !(wish && ['unverified', 'stopped', ...Object.keys(WISH_STOP_LABEL)].includes(pause))) return;
  const restored: LongDevelopmentResult = { targetMs, elapsedMs, stages, lastDevelopmentMs, pause };
  if (wish !== undefined) {
    if (!wish || !Number.isSafeInteger(wish.tokenLimit) || wish.tokenLimit <= 0
      || !Number.isSafeInteger(wish.usedTokens) || wish.usedTokens < 0 || typeof wish.estimated !== 'boolean') return;
    restored.wish = { tokenLimit: wish.tokenLimit, usedTokens: wish.usedTokens, estimated: wish.estimated };
  }
  return restored;
}

export function longDevelopmentPauseText(result: LongDevelopmentResult): string {
  if (result.wish && result.pause) {
    if (result.pause === 'stopped') return '已手动停止许愿，目标尚未确认完成。';
    if (result.pause === 'time' || result.pause === 'tokens' || result.pause === 'insufficient') {
      const estimated = result.pause !== 'time' && result.wish.estimated ? '部分请求缺少用量回执，已按预留量估算。' : '';
      return `许愿已暂停，${WISH_STOP_LABEL[result.pause]}。${estimated}`;
    }
  }
  const reason = result.pause === 'no-progress' ? '没有新的开发进展' : result.pause === 'tools-unavailable' ? '当前模型或工作区缺少开发工具'
    : result.pause === 'archive-limit' ? '本轮执行记录已达到保存上限' : result.pause === 'unverified' ? '目标尚未通过本轮验证' : '本轮尚未达到时长目标';
  if (result.wish) return `许愿模式已暂停，${reason}。请检查已有成果与未完成项。`;
  return `持续开发目标 ${formatDuration(result.targetMs)}，本轮运行 ${formatDuration(result.elapsedMs)}。${reason}，任务待继续。`;
}

export function longDevelopmentInstructions(targetMs: number): string {
  return `用户明确要求持续开发 ${formatDuration(targetMs)}。把阶段性修改和检查留作进度，继续处理原任务或项目任务清单中当前范围内的下一项。只在真实开发进展达到目标后收尾。无可继续的工作或有具体阻碍时简要说明。保持本次任务的用户要求、路径范围、审批和用量限制。提交、推送和部署仍须明确授权。禁止用等待、重复相同操作或扩大任务范围凑时长。`;
}

/** 同一工具循环中的计时与续跑资格。只有执行回执能够推进，模型正文没有完成权。 */
export function createLongDevelopment(targetMs: number, workspace: string, toolsAvailable: boolean, clock = () => performance.now(), wish?: WishRun) {
  const startedAt = clock();
  const elapsed = () => wish?.elapsedMs ?? Math.max(0, Math.floor(clock() - startedAt));
  const seen = new Set<string>();
  let progress = 0;
  let previousRound = 0;
  let windowProgress = 0;
  let developmentRevision = 0;
  let lastDevelopmentMs: number | undefined;
  let noProgressRounds = 0;
  let roundsWithoutDevelopment = 0;
  let repliesWithoutProgress = 0;
  let stages = 1;
  let pause: LongDevelopmentPause | undefined = toolsAvailable ? undefined : 'tools-unavailable';
  let freshCheck = false;
  const met = () => !wish && lastDevelopmentMs !== undefined && lastDevelopmentMs >= targetMs;
  const snapshot = (): LongDevelopmentProgress => ({ targetMs, elapsedMs: elapsed(), lastDevelopmentMs, stages, ...(wish && { wish: wish.usage() }) });
  return {
    met,
    paused: () => pause !== undefined,
    observe(call: ToolCall, result: ToolResult) {
      if (!result.success || result.result?.success === false || result.result?.cancelled === true || result.result?.incomplete === true
        || result.cache?.hit && result.cache.mode !== 'fresh_query') return;
      const path = typeof call.arguments.path === 'string' ? call.arguments.path : undefined;
      if (path && !withinTaskWorkspace(path, workspace)) return;
      const command = call.name === 'exec_command';
      if (command && !withinTaskWorkspace(String(call.arguments.cwd || '.'), workspace)) return;
      const changed = command ? inspectCommandObservation(result.result?.workspace_changes).status === 'changed'
        : CHANGE_PROGRESS_TOOLS.has(call.name) && (result.changed === true || call.name === 'delete_file'
          || result.result?.status === 'committed' && Boolean(result.result?.changed?.length)
          || call.name === 'dispatch_subagents' && Boolean(result.result?.mutatedTasks?.length));
      const verified = command && result.verification?.status === 'passed';
      if (changed) freshCheck = false;
      if (verified && !changed) freshCheck = true;
      if (!changed && !verified && !READ_PROGRESS_TOOLS.has(call.name)) return;
      const invocation = verified ? parseCommandInvocation(call.arguments.cmd, call.arguments.args) : undefined;
      const key = invocation
        ? `${developmentRevision}:${verificationIdentity(invocation.executable, invocation.argv, call.arguments.cwd, workspace)}`
        : verificationDigest(JSON.stringify([call.name, call.arguments]));
      if (seen.has(key)) return;
      seen.add(key);
      progress++;
      repliesWithoutProgress = 0;
      if (changed) developmentRevision++;
      if (changed || verified) {
        lastDevelopmentMs = elapsed();
        roundsWithoutDevelopment = 0;
      }
    },
    finishToolRound() {
      noProgressRounds = previousRound === progress ? noProgressRounds + 1 : 0;
      previousRound = progress;
      if (!met() && (noProgressRounds >= NO_PROGRESS_ROUNDS || ++roundsWithoutDevelopment >= NO_DEVELOPMENT_ROUNDS)) pause = 'no-progress';
    },
    extendWindow() {
      if (pause || met()) return false;
      if (windowProgress === progress) { pause = 'no-progress'; return false; }
      windowProgress = progress;
      stages++;
      return true;
    },
    continueAfterReply(verified = false) {
      if (pause || met() || (wish && freshCheck && verified)) return false;
      if (repliesWithoutProgress >= EARLY_REPLIES_WITHOUT_PROGRESS) { pause = 'no-progress'; return false; }
      repliesWithoutProgress++;
      return true;
    },
    continuationPrompt: () => wish?.continuation() ?? `当前持续开发已运行 ${formatDuration(elapsed())}，目标为 ${formatDuration(targetMs)}。把刚才的回复作为阶段记录，继续推进原任务中可验证的下一项。已有检查在代码未变时无需重跑。保持原要求和权限，有真实阻碍或没有剩余工作时简要说明。`,
    stopForArchiveLimit() { pause = 'archive-limit'; },
    progress: snapshot,
    result(verified = false): LongDevelopmentResult {
      if (wish) return { ...snapshot(), pause: pause ?? (verified && freshCheck ? undefined : 'unverified') };
      return { ...snapshot(), pause: pause ?? (met() ? undefined : 'duration-unmet') };
    },
  };
}
