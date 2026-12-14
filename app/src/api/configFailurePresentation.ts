import { PROVIDERS } from '../data/providers';
import { classifyProviderFailure } from './providerHealth';
import { redactCredentialText } from './credentialRedaction';

export type ConfigFailureKind = 'credentials' | 'authorization' | 'quota' | 'rate-limit' | 'network' | 'deadline' | 'stream-idle' | 'upstream' | 'platform' | 'catalog-access' | 'endpoint' | 'workspace-endpoint' | 'model-missing' | 'tools' | 'budget' | 'config' | 'catalog' | 'catalog-empty' | 'catalog-invalid' | 'unknown';
export type ConfigFailureAction = 'retry' | 'key' | 'endpoint' | 'model' | 'budget' | 'console' | 'none';
export interface ConfigFailurePresentation { kind: ConfigFailureKind; summary: string; label: string; action: ConfigFailureAction; detail: string; consoleUrl?: string; providerId?: string }
const copy: Record<ConfigFailureKind, [string, string, ConfigFailureAction]> = {
  credentials: ['密钥无效或已过期。', '检查密钥', 'key'],
  authorization: ['供应商拒绝了当前账号、密钥或接口权限。', '检查账号权限', 'key'],
  quota: ['这个账号的余额或额度不足。', '检查账号与密钥', 'key'],
  'rate-limit': ['请求太频繁，请稍后再测试。', '稍后重试', 'retry'],
  network: ['暂时连不上服务器，请检查网络。', '检查后重试', 'retry'],
  deadline: ['单次模型调用已达到本地等待时限。', '检查时限后重试', 'retry'],
  'stream-idle': ['模型连续90秒没有返回数据，本轮测试已停止。', '稍后重试', 'retry'],
  upstream: ['供应商服务器暂时出错。', '手动重试', 'retry'],
  platform: ['模型目录只能在 CodeGhost 桌面版中读取。', '仅桌面端可用', 'none'],
  'catalog-access': ['CodeGhost 桌面端无法启动模型目录请求。', '检查桌面运行环境', 'none'],
  endpoint: ['连接地址或接口协议不匹配。', '检查连接地址', 'endpoint'],
  'workspace-endpoint': ['这个百炼密钥需要专属连接地址。', '补充专属连接地址', 'endpoint'],
  'model-missing': ['没有找到这个模型，或账号无权使用。', '检查模型名称', 'model'],
  tools: ['这个模型未通过编程工具测试。', '换一个模型', 'model'],
  budget: ['测试用量已达到你设置的上限。', '查看用量设置', 'budget'],
  config: ['连接信息不完整，请补充后再测试。', '补充连接信息', 'endpoint'],
  catalog: ['供应商没有提供可读取的模型目录。', '手动添加模型', 'model'],
  'catalog-empty': ['供应商目录响应成功，但没有可用模型。', '手动添加模型', 'model'],
  'catalog-invalid': ['供应商返回的数据不是可识别的模型目录。', '检查接口地址', 'endpoint'],
  unknown: ['这次配置测试未通过，请查看详情。', '检查连接信息', 'endpoint'],
};

/** The error retains only redacted diagnostic text, never a credential-bearing cause. */
export class ConfigTestFailure extends Error {
  readonly kind: ConfigFailureKind;
  readonly detail: string;
  constructor(kind: ConfigFailureKind, detail: string, secrets: readonly string[] = []) {
    super(copy[kind][0]);
    this.name = 'ConfigTestFailure';
    this.kind = kind;
    this.detail = safeDetail(detail, secrets);
  }
}
function safeDetail(text: string, secrets: readonly string[]): string {
  for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join('[REDACTED]').split(encodeURIComponent(secret)).join('[REDACTED]');
  }
  return redactCredentialText(text);
}

/** Classify only known error contracts. An arbitrary body mentioning a status is not proof. */
export function configTestFailure(error: unknown, phase: 'catalog' | 'test' = 'test', secrets: readonly string[] = []): ConfigTestFailure {
  if (error instanceof ConfigTestFailure) return new ConfigTestFailure(error.kind, error.detail, secrets);
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '测试未返回可识别的错误信息。';
  const make = (kind: ConfigFailureKind) => new ConfigTestFailure(kind, text, secrets);
  if ((error as { errorResponseIncomplete?: boolean })?.errorResponseIncomplete || /^本地流回调执行失败：/.test(text)) return make('unknown');
  if (/^PLATFORM_NOT_TAURI\b/.test(text)) return make('platform');
  if (/^CATALOG_ACCESS\b/.test(text)) return make('catalog-access');
  if (/^CATALOG_EMPTY\b/.test(text)) return make('catalog-empty');
  if (/^CATALOG_INVALID\b/.test(text)) return make('catalog-invalid');
  if (/^CATALOG_(?:NETWORK|TIMEOUT|TLS)\b/.test(text)) return make('network');
  if (/^CATALOG_HTTP_(\d{3})\b/.test(text)) {
    const status = Number(text.match(/^CATALOG_HTTP_(\d{3})\b/)?.[1]);
    if (status === 401) return make('credentials');
    if (status === 403) return make('authorization');
    if (status === 402) return make('quota');
    if (status === 429) return make(/insufficient|quota.*(?:exhaust|exceed|limit)|余额|额度不足/i.test(text) ? 'quota' : 'rate-limit');
    if ([400, 404, 405, 415].includes(status)) return make(status === 404 && phase === 'catalog' ? 'catalog' : 'endpoint');
    if (status >= 500) return make('upstream');
    return make('unknown');
  }
  if (/^(?:USAGE_BUDGET(?:_UNAVAILABLE)?|TASK_USAGE_BUDGET)\b/.test(text) || /^(?:日|月)预算已达上限/.test(text)) return make('budget');
  if (/^(?:NO_KEY|NO_AVAILABLE_PROVIDER)\b/.test(text) || /^API Key (?:不能为空|为必填)/.test(text)) return make('credentials');
  if (/^(?:DEVELOPMENT_PROBE_FAILED|NON_NATIVE_TOOL_CALL)\b/.test(text)) return make('tools');
  const code = text.match(/^API_(\d+)(?::|$)/)?.[1]
    ?? text.match(/^curl: \(22\) The requested URL returned error: (\d+)\b/)?.[1];
  if (code) {
    const failure = classifyProviderFailure(new Error(`API_${code}: ${text}`));
    if (failure.kind === 'quota' || failure.kind === 'credentials' || failure.kind === 'rate-limit' || failure.kind === 'model-missing') return make(failure.kind);
    if (code === '404' && phase === 'catalog') return make('catalog');
    if (['400', '404', '405', '415'].includes(code)) return make('endpoint');
    if (failure.kind === 'network') return make('network');
    return make('unknown');
  }
  if (/^FAILOVER_DEADLINE\b/.test(text)) return make('deadline');
  if (/^STREAM_IDLE_TIMEOUT\b/.test(text)) return make('stream-idle');
  if (/^TRANSPORT_(?:NETWORK|TIMEOUT|TLS|PROXY)\b/.test(text)
    || /^curl: \((?:5|6|7|28|35|51|60)\)/.test(text)
    || /^(?:fetch failed|Failed to fetch|NetworkError\b)/i.test(text)
    || (error instanceof Error && error.name === 'TimeoutError')) return make('network');
  if (/^BAILIAN_WORKSPACE_ENDPOINT_REQUIRED\b/.test(text)) return make('workspace-endpoint');
  if (/^ENDPOINT_NOT_FOUND\b/.test(text)) return make('endpoint');
  return make('unknown');
}

export function isKnownProviderConsoleUrl(providerId: string, consoleUrl: string): boolean {
  const provider = PROVIDERS.find(item => item.id === providerId);
  if (!provider?.consoleUrl || provider.consoleUrl !== consoleUrl) return false;
  try {
    const address = new URL(consoleUrl);
    return address.protocol === 'https:' && !address.username && !address.password;
  } catch { return false; }
}

export function trustedProviderConsoleUrl(providerId: string, configuredBaseUrl: string): string | undefined {
  const provider = PROVIDERS.find(item => item.id === providerId);
  if (!provider?.base || !provider.consoleUrl || !isKnownProviderConsoleUrl(providerId, provider.consoleUrl)) return undefined;
  try {
    const expectedBase = new URL(provider.base);
    const actualBase = new URL(configuredBaseUrl || provider.base);
    return expectedBase.protocol === 'https:' && actualBase.protocol === 'https:'
      && !actualBase.username && !actualBase.password && actualBase.origin === expectedBase.origin
      ? provider.consoleUrl : undefined;
  } catch { return undefined; }
}

export function presentConfigFailure(
  error: unknown,
  phase: 'catalog' | 'test' = 'test',
  secrets: readonly string[] = [],
  context?: { providerId: string; baseUrl: string },
): ConfigFailurePresentation {
  const failure = configTestFailure(error, phase, secrets);
  const [summary, fallbackLabel, fallbackAction] = copy[failure.kind];
  if (failure.kind === 'budget' && /^USAGE_BUDGET_UNAVAILABLE\b/.test(failure.detail)) {
    return { kind: failure.kind, summary: '无法核对最新预算或用量，本次测试未发送。', label: fallbackLabel, action: fallbackAction, detail: failure.detail };
  }
  if (failure.kind !== 'quota' || !context) {
    return { kind: failure.kind, summary, label: fallbackLabel, action: fallbackAction, detail: failure.detail };
  }
  const consoleUrl = trustedProviderConsoleUrl(context.providerId, context.baseUrl);
  return {
    kind: failure.kind, summary,
    label: consoleUrl ? '打开供应商控制台' : '检查接口地址',
    action: consoleUrl ? 'console' : 'endpoint',
    detail: failure.detail,
    ...(consoleUrl ? { consoleUrl, providerId: context.providerId } : {}),
  };
}
