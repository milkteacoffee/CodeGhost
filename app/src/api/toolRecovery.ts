import type { ToolCall, ToolResult } from './tools';
import { waitForRetry } from './providerHealth';
import { verificationDigest } from './verificationIdentity';

export type RecoveryKind = 'transient-read' | 'blocked' | 'correct-input' | 'outcome-unknown' | 'inspect';
export interface ToolRecovery { kind: RecoveryKind; attempts: number; instruction: string; failures?: string[] }

export function classifyToolFailure(call: ToolCall, result: ToolResult): RecoveryKind {
  if (call.name === 'exec_command' && result.commandNotStarted && !result.stopFailure && !result.outcomeUnknown) return 'blocked';
  const error = result.error || '';
  const cancelled = result.result?.cancelled === true || /取消|cancelled|canceled|abort/i.test(error);
  if (result.stopFailure || result.outcomeUnknown || cancelled && ['exec_command', 'mcp_call_tool'].includes(call.name)) return 'outcome-unknown';
  // 兼容旧宿主仅返回已恢复连接的文本回执。
  if (call.name === 'mcp_call_tool' && error.startsWith('MCP 连接已自动恢复；')) return 'outcome-unknown';
  if (cancelled || /拒绝|未授权|权限|证书|额度|预算|quota|certificate|permission|denied|EACCES|EPERM|HTTP[_ :]*(?:401|402|403)\b/i.test(error)) return 'blocked';
  if (/SANDBOX_PREPARATION_TIMEOUT|WINDOWS_SHELL_ARGUMENTS_REQUIRED|CHECKPOINT_PATH_IS_DIRECTORY|参数|格式|匹配|not found|ENOENT|未安装|不存在/i.test(error)) return 'correct-input';
  const transient = /超时|timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|fetch failed|连接(?:失败|中断|或读取失败)|HTTP[_ :]*(?:408|429|502|503|504)\b/i.test(error);
  // 只自动重试无费用、无写入的HTTPS GET；搜索、MCP和模型已有各自预算/恢复链。
  if (call.name === 'web_fetch' && transient) return 'transient-read';
  if (transient && !['read_file', 'read_files', 'list_dir', 'search_content', 'web_fetch'].includes(call.name)) return 'outcome-unknown';
  return 'inspect';
}

const advice: Record<RecoveryKind, string> = {
  'transient-read': '只读网络请求恢复已到上限；保留失败，检查网络后再继续。',
  blocked: '当前授权、取消或额度阻止执行；不要原样重试、提权或绕过限制。',
  'correct-input': '操作未按预期完成；先读取实际环境或目标类型，修正参数后再执行。',
  'outcome-unknown': '写操作或命令结果尚不确定；先只读核对文件、进程或远端状态，禁止直接重复删除、提交或推送。',
  inspect: '先核对实际错误与当前状态，再做最小修复和相关验证；不能以总结代替成功证据。',
};

export function describeToolRecovery(call: ToolCall, result: ToolResult, attempts = 1): ToolResult {
  if (result.success || result.recovery) return result;
  const kind = classifyToolFailure(call, result);
  return { ...result, recovery: { kind, attempts, instruction: advice[kind] } };
}

/** 最多两次额外GET，等待可取消；不改变授权、不新增模型请求、不重放写操作。 */
export async function executeWithReadRecovery(call: ToolCall, execute: () => Promise<ToolResult>, signal?: AbortSignal,
  beforeRetry?: () => Promise<void>, wait = waitForRetry): Promise<ToolResult> {
  const failures: string[] = [];
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const result = await execute();
    signal?.throwIfAborted();
    if (result.success) return failures.length ? { ...result, recovery: { kind: 'transient-read', attempts: attempt,
      failures, instruction: '只读请求已恢复；此前失败仍保留在恢复记录中。' } } : result;
    const kind = classifyToolFailure(call, result);
    failures.push(kind);
    if (call.name !== 'web_fetch' || kind !== 'transient-read' || attempt >= 3) return { ...describeToolRecovery(call, result, attempt),
      recovery: { kind, attempts: attempt, failures, instruction: advice[kind] } };
    const retryAfter = result.retryAfterMs;
    if (retryAfter !== undefined && (!Number.isFinite(retryAfter) || retryAfter > 10_000 || retryAfter < 0)) return describeToolRecovery(call, result, attempt);
    await wait(retryAfter ?? 400 * 2 ** (attempt - 1), signal);
    await beforeRetry?.();
  }
}

const stable = (value: unknown): string => Array.isArray(value) ? '[' + value.map(stable).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ':' + stable(item)).join(',') + '}' : JSON.stringify(value) ?? 'null';

/** 明确失败的 MCP 调用必须由同一实际调用的成功回执解除，摘要不能解除失败。仅保存摘要。 */
export function mcpFailureIdentity(call: ToolCall): string | undefined {
  if (!['mcp_call_tool', 'mcp_code_mode'].includes(call.name)) return;
  const args = call.arguments;
  return verificationDigest(stable(call.name === 'mcp_call_tool'
    ? [args.server_id, args.tool_name, args.arguments || {}] : ['mcp_code_mode', args.script]));
}

export function createMcpFailureGuard(seed: string[] = []) {
  const pending = new Set(seed);
  return {
    observe(call: ToolCall, result: ToolResult) {
      if (!['mcp_call_tool', 'mcp_code_mode'].includes(call.name)) return;
      const key = mcpFailureIdentity(call)!;
      if (result.success && result.result?.isError !== true) pending.delete(key);
      else if (pending.size < 256) pending.add(key);
      else pending.add('overflow-unresolved');
    },
    incomplete: () => pending.size > 0,
    snapshot: () => [...pending],
    confirmFromHost: (identities: readonly string[]) => { for (const identity of identities) pending.delete(identity); },
  };
}

/** 防止成功读文件夹在中间重置“原样失败”计数；仅保存摘要，不存命令中的凭据。 */
export function createToolRepeatGuard() {
  const failures = new Map<string, { count: number; kind: RecoveryKind }>();
  const key = (call: ToolCall) => verificationDigest(stable({ name: call.name, arguments: call.arguments }));
  return {
    before(call: ToolCall): ToolResult | undefined {
      const previous = failures.get(key(call));
      if (!previous || previous.kind !== 'outcome-unknown' && previous.count < 2) return;
      return { success: false, error: 'REPEATED_TOOL_FAILURE: 已阻止原样重复的失败操作；请核对状态并修正原因。',
        recovery: { ...previous, attempts: previous.count, instruction: advice[previous.kind] } };
    },
    observe(call: ToolCall, result: ToolResult) {
      if (result.error?.startsWith('REPEATED_TOOL_FAILURE:')) return;
      const id = key(call);
      if (result.success) {
        failures.delete(id);
        if (['write_file', 'replace_text', 'batch_replace', 'rename_symbol'].includes(call.name) && result.changed !== false) {
          // 真实修复后允许再次运行相同检查；结果未知的写操作仍需核对，不能因此解锁。
          for (const [key, previous] of failures) if (previous.kind === 'inspect' || previous.kind === 'correct-input') failures.delete(key);
        }
        return;
      }
      const kind = result.recovery?.kind ?? classifyToolFailure(call, result);
      if (failures.size >= 128 && !failures.has(id)) failures.delete(failures.keys().next().value!);
      failures.set(id, { count: (failures.get(id)?.count ?? 0) + 1, kind });
    },
  };
}
