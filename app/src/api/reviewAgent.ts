import type { AgentOptions, AgentRunResult } from './agent';
import { gitDiff, gitStatus, type GitDiffHunk, type GitFileStatus } from './git';
import { restrictSubAgentOptions } from './subAgentDispatch';
import { resolveSubAgentProfile } from './subAgentProfiles';
import { taskOutcome } from './taskOutcome';
import { getStopUnconfirmed } from './executionFailure';

/**
 * 独立审查 Agent。
 *
 * 与普通子任务的区别（这是它存在的意义）：
 *   1. **独立上下文**。审查者只看 diff 与变更文件清单，不看主 Agent 的推理过程与自我辩解，
 *      避免「我刚刚做的是对的」这类结论污染复核。
 *   2. **强制只读**。工具集里没有任何写工具，审查结论不能顺带改代码。
 *   3. **结构化产出**。要求返回逐条问题（文件 + 问题 + 影响 + 严重度），而不是一段散文，
 *      便于主 Agent 与用户逐条核对。
 *
 * 它**不是**验收。审查通过只是「未发现明显问题」，替代不了测试、类型检查和人工确认。
 */

export const REVIEW_SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;
export type ReviewSeverity = typeof REVIEW_SEVERITIES[number];

export const REVIEW_SEVERITY_LABELS: Record<ReviewSeverity, string> = {
  blocker: '阻断', major: '严重', minor: '一般', nit: '建议',
};

export interface ReviewFinding {
  severity: ReviewSeverity;
  file: string;
  /** 尽量给出具体位置；无法定位时为 undefined，不编造行号。 */
  line?: number;
  title: string;
  detail: string;
}

export interface ReviewReport {
  /** 实际纳入审查的文件；未变更时为空。 */
  files: string[];
  additions: number;
  deletions: number;
  findings: ReviewFinding[];
  /** 审查者未能完成时说明原因，此时 findings 不可作为通过依据。 */
  incomplete?: string;
}

/** 审查可覆盖的最大文件数；超出部分明确说明未审查，不静默截断。 */
export const MAX_REVIEW_FILES = 40;
/** 单个文件 diff 送入审查的字符上限。 */
export const MAX_REVIEW_DIFF_CHARS = 24_000;
/** 全部 diff 汇总上限。 */
export const MAX_REVIEW_TOTAL_CHARS = 120_000;

const clean = (value: unknown, limit: number): string =>
  typeof value === 'string' ? Array.from(value).filter(character => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 || code === 9 || code === 10 || code === 13;
  }).join('').slice(0, limit) : '';

/** 从 git status 里挑出需要审查的文件；已删除文件没有内容可审查，但要在清单里保留说明。 */
export function reviewableFiles(files: readonly GitFileStatus[]): GitFileStatus[] {
  return files.filter(file => typeof file.path === 'string' && file.path.trim() && !file.path.includes('..'));
}

export function diffStat(hunks: readonly GitDiffHunk[]): { additions: number; deletions: number } {
  return hunks.reduce((total, hunk) => ({
    additions: total.additions + Math.max(0, Math.trunc(hunk.additions) || 0),
    deletions: total.deletions + Math.max(0, Math.trunc(hunk.deletions) || 0),
  }), { additions: 0, deletions: 0 });
}

/** 从实际送审 patch 统计，不能用未暂存 hunk 统计冒充暂存区统计。 */
export function patchStat(patch: string): { additions: number; deletions: number } {
  let additions = 0, deletions = 0, inHunk = false;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) inHunk = true;
    else if (inHunk && line.startsWith('+')) additions++;
    else if (inHunk && line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

/**
 * 解析审查者返回的结构化结论。
 *
 * 约定格式（宽容解析，不要求严格 JSON）：
 *   - 每行一条问题，形如 `[严重] src/a.ts:42 标题 :: 说明`
 *   - 无法识别的行不伪造为问题；调用方必须区分明确无问题与无效/空报告。
 */
export function parseReviewFindings(text: string): ReviewFinding[] {
  if (!text?.trim()) return [];
  const findings: ReviewFinding[] = [];
  const severityOf = (token: string): ReviewSeverity => {
    const value = token.trim().toLowerCase();
    if (value === 'blocker' || value === '阻断') return 'blocker';
    if (value === 'major' || value === '严重') return 'major';
    if (value === 'nit' || value === '建议') return 'nit';
    return 'minor';
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s*/, '');
    if (!line) continue;
    const match = line.match(/^\[?\s*(blocker|major|minor|nit|阻断|严重|一般|建议)\s*\]?[\s:：]*(.+)$/i);
    if (!match) continue;
    const severity = severityOf(match[1]);
    const rest = match[2];
    const [head, detail = ''] = rest.split(/\s*::\s*/, 2);
    // 位置形如 path/to/file.ts:42；没有冒号数字则视为无行号。
    const located = head.match(/^([^\s:]+(?:\/[^\s:]+)*)\s*:\s*(\d+)\s*(.*)$/);
    const file = located ? clean(located[1], 400) : '';
    const remainder = located ? located[3].trim() : head.trim();
    const title = clean(remainder, 240) || clean(head, 240);
    if (!title) continue;
    findings.push({
      severity, file, line: located ? Number(located[2]) : undefined,
      title, detail: clean(detail, 2_000),
    });
  }
  return findings;
}

/** 组装本地可用的变更材料：不依赖模型也能给出的、可核对的事实部分。 */
export async function collectReviewMaterial(
  workspacePath: string,
  options: { maxFiles?: number; staged?: boolean } = {},
): Promise<{ files: GitFileStatus[]; skipped: string[]; content: string; additions: number; deletions: number; coverageIssues?: string[] }> {
  const maxFiles = Math.max(1, Math.min(MAX_REVIEW_FILES, options.maxFiles ?? MAX_REVIEW_FILES));
  const status = await gitStatus(workspacePath, workspacePath);
  const reviewable = reviewableFiles(status.files).filter(file => !options.staged || file.staged);
  const selected = reviewable.slice(0, maxFiles);
  const skipped = reviewable.slice(maxFiles).map(file => file.path);
  let additions = 0;
  let deletions = 0;
  const blocks: string[] = [];
  const coverageIssues: string[] = [];
  let total = 0;
  for (const file of selected) {
    // 删除的文件没有可读内容，只登记状态，避免把空 diff 当成"审查通过"。
    if (file.status === 'deleted' && !options.staged) {
      blocks.push(`--- ${file.path}（已删除，无内容可审查）`);
      coverageIssues.push(`${file.path}：删除内容未纳入审查`);
      continue;
    }
    let raw = '';
    try {
      raw = await gitDiff(workspacePath, file.path, workspacePath, options.staged);
    } catch (error) {
      if (getStopUnconfirmed(error)) throw error;
      blocks.push(`--- ${file.path}（无法读取差异：${clean(String(error), 200)}）`);
      coverageIssues.push(`${file.path}：无法读取差异`);
      continue;
    }
    const stat = patchStat(raw);
    additions += stat.additions;
    deletions += stat.deletions;
    if (!raw.trim()) coverageIssues.push(`${file.path}：差异为空，未取得可审查内容`);
    if (/^(?:Binary files .* differ|GIT binary patch)$/m.test(raw)) coverageIssues.push(`${file.path}：二进制差异未取得可审查的文本内容`);
    const omitted = Math.max(0, raw.length - MAX_REVIEW_DIFF_CHARS);
    if (omitted) coverageIssues.push(`${file.path}：差异已截断，省略 ${omitted} 个字符（UTF-16 码元）`);
    const clipped = omitted ? raw.slice(0, MAX_REVIEW_DIFF_CHARS) + `\n…（本文件差异已截断，省略 ${omitted} 个字符）` : raw;
    if (total + clipped.length > MAX_REVIEW_TOTAL_CHARS) {
      skipped.push(file.path);
      continue;
    }
    total += clipped.length;
    blocks.push(`--- ${file.path}（+${stat.additions} / -${stat.deletions}）\n${clipped}`);
  }
  return { files: selected, skipped, content: blocks.join('\n\n'), additions, deletions, coverageIssues };
}

export interface ReviewOptions {
  /** 宿主已核对完整性与写集的候选材料；模型参数不能设置此字段。 */
  material?: Awaited<ReturnType<typeof collectReviewMaterial>>;
  staged?: boolean;
  /** 注入执行器便于测试；生产走 runAgent。 */
  executor?: (instruction: string, options: AgentOptions) => Promise<AgentRunResult>;
  /** 父任务选项；权限与模型路由都从它派生。 */
  parent: AgentOptions;
  maxFiles?: number;
  /** 审查关注点，追加到指令里。 */
  focus?: string;
}

/**
 * 运行独立审查。
 *
 * 失败时返回带 incomplete 的报告而不是抛错：审查只是附加信号，
 * 不应因为一次普通审查失败就中断已经完成的主任务。
 * 宿主停止未确认必须上抛，不能继续使用可能仍在运行的资源。
 */
export async function runIndependentReview(
  workspacePath: string,
  options: ReviewOptions,
): Promise<{ report: ReviewReport; material: Awaited<ReturnType<typeof collectReviewMaterial>>; usage?: AgentRunResult['usage'] }> {
  let material: Awaited<ReturnType<typeof collectReviewMaterial>>;
  try {
    material = options.material ?? await collectReviewMaterial(workspacePath, { maxFiles: options.maxFiles, staged: options.staged });
  } catch (error) {
    if (getStopUnconfirmed(error)) throw error;
    const empty = { files: [] as GitFileStatus[], skipped: [] as string[], content: '', additions: 0, deletions: 0 };
    return { report: { files: [], additions: 0, deletions: 0, findings: [], incomplete: `无法读取工作区变更：${clean(String(error), 300)}` }, material: empty };
  }
  if (!material.files.length) {
    return { report: { files: [], additions: material.additions, deletions: material.deletions, findings: [], incomplete: '当前工作区没有可审查的变更' }, material };
  }
  const executor = options.executor;
  if (!executor) {
    return { report: { files: material.files.map(file => file.path), additions: material.additions, deletions: material.deletions, findings: [], incomplete: '未注入审查执行器' }, material };
  }
  const profile = resolveSubAgentProfile('review');
  const restricted = restrictSubAgentOptions(options.parent, false, profile);
  restricted.usagePurpose = 'review';
  const skippedNotice = material.skipped.length
    ? `\n\n以下文件因数量或体积限制未纳入本次审查，请在结论中明确说明它们未被覆盖：\n${material.skipped.slice(0, 40).map(path => `- ${path}`).join('\n')}`
    : '';
  const instruction = [
    profile?.instructionPrefix ?? '你是独立审查子 Agent。只读复查，不修改文件。',
    '',
    '请审查以下工作区变更，逐行输出问题，格式为：',
    '`[阻断|严重|一般|建议] 相对路径:行号 标题 :: 具体说明与影响`',
    '只报告你能在 diff 中确认的问题；不确定就写"不确定"而不是猜测。没有问题时只输出一行"未发现问题"。',
    '你的输出是待核查的审查意见，不是验收结论。',
    options.focus?.trim() ? `\n本次关注点：${clean(options.focus, 1_000)}` : '',
    skippedNotice,
    '',
    '=== 变更内容 ===',
    material.content,
  ].filter(Boolean).join('\n');
  try {
    const result = await executor(instruction, restricted);
    const findings = parseReviewFindings(result.text);
    const outcome = taskOutcome(result);
    const reasons = [...(material.coverageIssues ?? [])];
    if (material.skipped.length) reasons.push(`未覆盖文件：${material.skipped.slice(0, 40).join('、')}`);
    if (outcome.incomplete) reasons.unshift(outcome.reason);
    // 空列表不是“无问题”的证据。只接受明确的无问题结论或至少一条有效问题。
    if (!findings.length && !/^未发现问题[。.!！]?$/.test(result.text?.trim() ?? '')) {
      reasons.push(result.text?.trim() ? '审查未返回有效的问题清单或明确的无问题结论' : '审查返回空报告');
    }
    if (options.parent.signal?.aborted) reasons.unshift('审查已取消');
    return {
      report: {
        files: material.files.map(file => file.path), additions: material.additions, deletions: material.deletions,
        findings, incomplete: reasons.length ? reasons.map(reason => clean(reason, 500)).join('；') : undefined,
      },
      material, usage: result.usage,
    };
  } catch (error) {
    if (getStopUnconfirmed(error)) throw error;
    return {
      report: { files: material.files.map(file => file.path), additions: material.additions, deletions: material.deletions, findings: [], incomplete: `审查执行失败：${clean(String(error), 300)}` },
      material,
    };
  }
}

/** 把审查报告渲染成面向用户的可读文本。 */
export function formatReviewReport(report: ReviewReport): string {
  const header = `独立审查：${report.files.length} 个文件，+${report.additions} / -${report.deletions}`;
  const summary = report.incomplete ? `${header}\n审查未完成：${report.incomplete}` : header;
  if (!report.findings.length) return report.incomplete ? summary : `${header}\n未发现问题（不代表已通过验收，仍需测试与人工确认）。`;
  const grouped: Record<ReviewSeverity, ReviewFinding[]> = { blocker: [], major: [], minor: [], nit: [] };
  for (const finding of report.findings) grouped[finding.severity].push(finding);
  const lines = [summary];
  for (const severity of REVIEW_SEVERITIES) {
    const items = grouped[severity];
    if (!items.length) continue;
    lines.push(`\n${REVIEW_SEVERITY_LABELS[severity]}（${items.length}）`);
    for (const item of items) {
      const where = item.file ? `${item.file}${item.line ? `:${item.line}` : ''} ` : '';
      lines.push(`- ${where}${item.title}${item.detail ? ` :: ${item.detail}` : ''}`);
    }
  }
  return lines.join('\n');
}
