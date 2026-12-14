import { invoke } from '@tauri-apps/api/core';
import { redactCredentialText } from './credentialRedaction';
import { flushPersistentKv } from './persistentKv';
import { observeExternalAgentUsage } from './externalAgentUsage';

export type ExternalAgentKind = 'codex' | 'claude' | 'gemini' | 'qwen' | 'kimi' | 'zcode' | 'copilot';
export interface ExternalAgentConfig { kind: ExternalAgentKind; program: string; model: string }
export interface ExternalAgentRun {
  runId: string; timedOut: boolean; probe: boolean;
  sequence?: number;
  outputOmitted?: boolean;
  usage?: unknown;
  usagePersisted?: boolean;
  snapshot: { running: boolean; exit_code: number | null; stdout: string; stderr: string };
}
export type ExternalAgentRequest = { command: 'read' }
  | { command: 'usageHistory' }
  | { command: 'save'; config: ExternalAgentConfig; expected: ExternalAgentConfig | null }
  | { command: 'probe'; kind: ExternalAgentKind }
  | { command: 'start'; kind: ExternalAgentKind; prompt: string; sessionKey?: string }
  | { command: 'status' | 'stop'; runId: string };
export interface ExternalAgentReply extends Partial<ExternalAgentRun> { configs?: ExternalAgentConfig[]; version?: number; runs?: unknown[]; omitted?: number }
export type ExternalAgentTransport = (request: ExternalAgentRequest, workspacePath: string) => Promise<ExternalAgentReply>;

export const externalAgentRequest: ExternalAgentTransport = async (request, workspacePath) => {
  if (request.command === 'start') await flushPersistentKv();
  return invoke('external_agent', { request, workspacePath: workspacePath || null });
};

export const EXTERNAL_AGENTS: Array<{ kind: ExternalAgentKind; name: string; providerId: string;
  docs: string; login: string; access: string; executable: boolean }> = [
  { kind: 'codex', name: 'Codex CLI', providerId: 'openai', docs: 'https://developers.openai.com/codex/auth',
    login: 'codex login', access: 'ChatGPT 套餐或 API 登录，由 Codex 判断权益。', executable: true },
  { kind: 'claude', name: 'Claude Code', providerId: 'anthropic', docs: 'https://code.claude.com/docs/en/authentication',
    login: 'claude auth login', access: 'Claude 订阅或 Console 账号，由 Claude Code 判断权益。', executable: true },
  { kind: 'gemini', name: 'Gemini CLI', providerId: 'gemini', docs: 'https://geminicli.com/docs/get-started/authentication/',
    login: 'gemini', access: 'Google 账号或官方支持的认证；额度取决于账号与套餐。', executable: true },
  { kind: 'qwen', name: 'Qwen Code', providerId: 'qwen', docs: 'https://qwenlm.github.io/qwen-code-docs/',
    login: 'qwen', access: '使用 Qwen Code 官方登录；百炼 Coding Plan 仍通过专属 API 配置。', executable: true },
  { kind: 'zcode', name: 'ZCode CLI', providerId: 'zcode', docs: 'https://github.com/zai-org/ZCode/tree/main/apps/zcode-cli/docs/usage',
    login: 'zcode', access: '沿用 ZCode 当前账号和模型 · Build 模式，需交互批准的操作可能被拒绝。', executable: true },
  { kind: 'copilot', name: 'GitHub Copilot', providerId: 'copilot', docs: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    login: 'copilot', access: '使用 Copilot CLI 当前账号和套餐，保留工具审批。', executable: true },
  { kind: 'kimi', name: 'Kimi CLI', providerId: 'kimi', docs: 'https://moonshotai.github.io/kimi-cli/',
    login: 'kimi login', access: '支持保存位置与版本检查；自动执行的逐项授权适配中。', executable: false },
];

/** 外部进程的输出永远只是文字，不执行 ANSI、链接或 HTML。 */
export function externalAgentOutput(run: ExternalAgentRun): string {
  const escape = String.fromCharCode(27), bell = String.fromCharCode(7);
  const osc = new RegExp(escape + '\\][^' + bell + ']*(?:' + bell + '|' + escape + '\\\\)', 'g');
  const ansi = new RegExp(escape + '\\[[0-?]*[ -/]*[@-~]', 'g');
  const clean = (value: string) => redactCredentialText(Array.from(value.slice(-16000).replace(osc, '').replace(ansi, ''))
    .filter(character => { const code = character.charCodeAt(0); return code >= 32 && code !== 127 || [9, 10, 13].includes(code); }).join(''));
  return [clean(run.snapshot.stdout), clean(run.snapshot.stderr)].filter(Boolean).join('\n');
}

// 本次界面生命周期内保存已拥有的 ticket；切换设置页不从 PID 猜测控制权。
const runs = new Map<string, ExternalAgentRun>();
const key = (workspace: string, kind: ExternalAgentKind) => JSON.stringify([workspace, kind]);
export function rememberExternalRun(workspace: string, kind: ExternalAgentKind, run: ExternalAgentRun, expectedRunId?: string): ExternalAgentRun {
  const previous = runs.get(key(workspace, kind));
  if (!run.runId || (expectedRunId !== undefined && expectedRunId !== run.runId)) throw new Error('CLI 回执身份不匹配');
  if (run.sequence !== undefined && (!Number.isSafeInteger(run.sequence) || run.sequence < 1)) throw new Error('CLI 回执序号无效');
  if (expectedRunId !== undefined && previous && previous.runId !== expectedRunId) return previous;
  if (previous?.runId === run.runId) {
    if (previous.sequence !== undefined && (run.sequence === undefined || run.sequence <= previous.sequence)) return previous;
    if (run.probe !== previous.probe || previous.timedOut && !run.timedOut) return previous;
    // 进程退出后仍可能收到输出尾部和用量，终态本身不能回退。
    if (!previous.snapshot.running && (run.snapshot.running || run.snapshot.exit_code !== previous.snapshot.exit_code
      || previous.timedOut !== run.timedOut)) return previous;
  }
  runs.set(key(workspace, kind), run);
  observeExternalAgentUsage(kind,run);
  return run;
}
export function rememberedExternalRun(workspace: string, kind: ExternalAgentKind): ExternalAgentRun | undefined {
  return runs.get(key(workspace, kind));
}
