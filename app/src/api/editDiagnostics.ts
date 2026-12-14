import { getAgentSettings } from './agentSettings';
import { fetchFileDiagnostics, languageServerForPath, type LanguageDiagnostic } from './lsp';

/**
 * 编辑后自动诊断：把语言服务器对刚改动文件的诊断直接交给模型，
 * 省掉"改完先跑一遍命令才知道类型错了"的那一轮往返。
 *
 * 只有在设置里启用了语言服务器且扩展名匹配时才会有实际调用；
 * 未配置时这里是零成本的空数组，不会改变既有行为。
 */

/** 单轮最多诊断的文件数：LSP 冷启动可能要几秒，不能让一轮改动拖成一分钟。 */
const MAX_FILES_PER_ROUND = 4;
/** 每个文件等待诊断发布的时间；等不到就当作没有诊断，不阻塞主流程。 */
const DIAGNOSTICS_WAIT_MS = 4_000;
const MAX_OUTPUT_ITEMS = 30;
const MAX_MESSAGE_CHARS = 240;

/** 从工具调用里取出被改动的文件路径。 */
export function editTargetPath(toolName: string, args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const candidates = ['path', 'file_path', 'file'];
  for (const key of candidates) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (toolName === 'git_discard_file' && typeof args.paths === 'string') return args.paths.trim();
  return '';
}

/** 收集一批改动文件的诊断，失败静默——诊断是增强信息，不该让工具调用失败。 */
export async function collectEditDiagnostics(paths: string[], workspacePath?: string): Promise<LanguageDiagnostic[]> {
  const settings = getAgentSettings();
  if (!settings.autoVerifyAfterEdits || !settings.languageServers.length || !paths.length) return [];
  const targets: Array<{ server: ReturnType<typeof languageServerForPath>; path: string }> = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const path = (raw || '').trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const server = languageServerForPath(settings.languageServers, path);
    if (server) targets.push({ server, path });
    if (targets.length >= MAX_FILES_PER_ROUND) break;
  }
  if (!targets.length) return [];
  const settled = await Promise.all(targets.map(async ({ server, path }) => {
    try {
      return await fetchFileDiagnostics(server!, { path, workspacePath, waitMs: DIAGNOSTICS_WAIT_MS });
    } catch {
      return [] as LanguageDiagnostic[];
    }
  }));
  return settled.flat();
}

/**
 * 把诊断渲染成给模型看的文本块。
 * 没有诊断时返回空串，由调用方决定要不要注入——空结果不代表"没有错误"，
 * 只是本次没有拿到语言服务器的诊断，因此文案里明确说明这个边界。
 */
export function formatEditDiagnostics(items: LanguageDiagnostic[]): string {
  if (!items.length) return '';
  const ranked = [...items].sort((left, right) => severityRank(left.severity) - severityRank(right.severity));
  const shown = ranked.slice(0, MAX_OUTPUT_ITEMS);
  const hidden = ranked.length - shown.length;
  const errors = items.filter(item => item.severity === 'error').length;
  const warnings = items.filter(item => item.severity === 'warning').length;
  const lines = shown.map(item => {
    const code = item.code ? ` [${item.code}]` : '';
    return `- ${item.file}:${item.line}:${item.column} ${severityLabel(item.severity)}${code} ${truncate(item.message)}（${item.server_name}）`;
  });
  const head = `<edit_diagnostics>\n语言服务器对刚改动文件的诊断：${errors} 个错误、${warnings} 个警告。`
    + '这是语言服务器的实时诊断，请据此修正；仍需在完成后运行真实检查命令确认。\n';
  const tail = hidden > 0 ? `\n（另有 ${hidden} 条诊断已省略）\n` : '\n';
  return head + lines.join('\n') + tail + '</edit_diagnostics>';
}

function severityRank(severity: LanguageDiagnostic['severity']): number {
  return severity === 'error' ? 0 : severity === 'warning' ? 1 : 2;
}

function severityLabel(severity: LanguageDiagnostic['severity']): string {
  return severity === 'error' ? '错误' : severity === 'warning' ? '警告' : '提示';
}

function truncate(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}
