// ══════════════════════════════════════════════════
// CodeGhost · API Key 管理（仅桌面端系统 Keychain）
// Tauri 环境：走系统 Keychain（Windows Credential Manager / macOS Keychain / Linux Secret Service）
// 浏览器预览：禁止保存长期密钥，避免把 API Key 暴露给浏览器存储与调试工具。
// ══════════════════════════════════════════════════

import { redactCredentialText } from './credentialRedaction';

const KEY_PREFIX = 'codeghost.key.';
export const BAILIAN_CODING_PLAN_BASE_URL = 'https://coding.dashscope.aliyuncs.com/v1';
export const BAILIAN_TOKEN_PLAN_BASE_URL = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';

export type KeyringOperation = 'read' | 'write' | 'delete' | 'list' | 'verify';

/** 系统凭据库异常必须与“未配置”区分，调用方据此决定是否打开模型中心。 */
export class KeyringError extends Error {
  readonly operation: KeyringOperation;
  readonly providerId?: string;

  constructor(operation: KeyringOperation, message: string, providerId?: string) {
    super(message);
    this.name = 'KeyringError';
    this.operation = operation;
    this.providerId = providerId;
  }
}

function errorDetail(error: unknown, sensitiveValues: readonly string[] = []): string {
  const raw = error instanceof Error && error.message.trim()
    ? error.message.trim()
    : typeof error === 'string' && error.trim()
      ? error.trim()
      : '系统凭据服务返回了未知错误';
  const withoutSensitiveValues = [...sensitiveValues].filter(Boolean).sort((left, right) => right.length - left.length)
    .reduce((detail, secret) => detail.split(secret).join('[REDACTED]'), raw);
  return redactCredentialText(withoutSensitiveValues).slice(0, 240);
}

function logKeyringError(label: string, error: unknown, sensitiveValues: readonly string[] = []): void {
  console.error(label, errorDetail(error, sensitiveValues));
}

function keyringError(operation: KeyringOperation, providerId: string | undefined, error: unknown,
  sensitiveValues: readonly string[] = []): KeyringError {
  const labels: Record<KeyringOperation, string> = {
    read: '读取',
    write: '保存',
    delete: '删除',
    list: '扫描',
    verify: '校验',
  };
  return new KeyringError(operation, `系统凭据${labels[operation]}失败：${errorDetail(error, sensitiveValues)}`, providerId);
}

export type BailianPlanKind = 'coding' | 'token';

/** 根据百炼套餐密钥选择官方 OpenAI 兼容地址。 */
export function getBailianPlanKind(key: string): BailianPlanKind | null {
  const normalizedKey = key.trim().toLowerCase();
  // sk-ws- 是控制台绑定的业务空间密钥，端点必须由用户填写，不能从前缀猜测。
  // sk-sp- 是可使用官方 Coding Plan 端点的套餐密钥。
  if (normalizedKey.startsWith('sk-sp-')) return 'coding';
  return null;
}

export function isBailianPlanApiKey(key: string): boolean {
  return getBailianPlanKind(key) !== null;
}

export function getBailianPlanBaseUrl(key: string): string {
  const kind = getBailianPlanKind(key);
  if (kind === 'coding') return BAILIAN_CODING_PLAN_BASE_URL;
  if (kind === 'token') return BAILIAN_TOKEN_PLAN_BASE_URL;
  return '';
}

// Tauri invoke 的全局函数（仅在 Tauri webview 中存在）
declare global {
  interface Window {
    __TAURI__?: {
      core?: {
        invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
      };
    };
    __TAURI_INTERNALS__?: {
      invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    };
  }
}

/** 是否在 Tauri 桌面环境中运行 */
export function isTauri(): boolean {
  return !!(typeof window !== 'undefined' && (window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke));
}

function invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const fn = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!fn) throw new Error('NOT_IN_TAURI');
  return fn(cmd, args);
}

/** 读取 API Key */
async function readApiKey(providerId: string, sensitiveValues: readonly string[] = []): Promise<string> {
  if (isTauri()) {
    try {
      const result = await invoke('get_api_key', { providerId });
      const key = (result as string | null) ?? '';
      return key;
    } catch (e) {
      logKeyringError('get_api_key failed:', e, sensitiveValues);
      throw keyringError('read', providerId, e, sensitiveValues);
    }
  }
  return '';
}

export async function getApiKey(providerId: string): Promise<string> {
  if (isLocalModelProvider(providerId) && !getProviderOverride(providerId).localAuth) return '';
  return readApiKey(providerId);
}

/** 对话只取供应商引用，最终目标和正文确定后才签发短期单次凭据。 */
export async function getModelCredential(providerId: string): Promise<string> {
  if (!isTauri() || isLocalModelProvider(providerId) && !getProviderOverride(providerId).localAuth) return '';
  try {
    const value = await invoke('get_api_key', { providerId, modelOnly: true });
    return typeof value === 'string' ? value : '';
  } catch (error) { throw keyringError('read', providerId, error); }
}

export async function withModelCredential(url: string, init: RequestInit, send: (request: RequestInit, brokered: boolean) => Promise<Response>) {
  const headers = new Headers(init.headers);
  for (const name of ['authorization', 'x-api-key', 'x-goog-api-key']) {
    const prefix = name === 'authorization' ? 'Bearer ' : '';
    const value = headers.get(name) ?? '';
    if (!value.startsWith(prefix)) continue;
    const marker = /^(?:sk-(?:sp|ws)-)?cg-model-ref:(.+)$/.exec(value.slice(prefix.length));
    if (!marker) continue;
    const method = init.method ?? 'GET';
    if (init.body != null && typeof init.body !== 'string') throw new Error('模型凭据用途不匹配');
    init.signal?.throwIfAborted();
    const ticket = await invoke('prepare_model_credential', { providerId: marker[1], url, method, body: init.body ?? '' });
    if (typeof ticket !== 'string' || !/^cg-ticket-[a-f0-9]{64}$/.test(ticket)) throw new Error('无法获取模型请求凭据');
    try {
      init.signal?.throwIfAborted();
      headers.set(name, prefix + ticket);
      return await send({ ...init, headers, redirect: 'error' }, true);
    } finally { await invoke('discard_model_credential', { ticket }).catch(() => undefined); }
  }
  return send(init, false);
}

/** 保存 API Key */
export async function setApiKey(providerId: string, key: string): Promise<void> {
  if (!key) {
    if (isTauri()) {
      try {
        await invoke('delete_api_key', { providerId });
      } catch (e) {
        logKeyringError('delete_api_key failed:', e);
        throw keyringError('delete', providerId, e);
      }
    }
    return;
  }
  if (isTauri()) {
    try {
      await invoke('set_api_key', { providerId, apiKey: key });
      const stored = await readApiKey(providerId, [key]);
      if (stored !== key) throw keyringError('verify', providerId, '保存后读回内容不一致', [key]);
    } catch (e) {
      logKeyringError('set_api_key failed:', e, [key]);
      if (e instanceof KeyringError) throw e;
      throw keyringError('write', providerId, e, [key]);
    }
  } else {
    throw new Error('API Key 只能在 CodeGhost 桌面版中保存');
  }
}

/** 批量检查已配置的 provider */
export async function listConfiguredProviders(providerIds: string[]): Promise<string[]> {
  if (isTauri()) {
    try {
      const configuredLocal = providerIds.filter(id => {
        if (!isLocalModelProvider(id)) return false;
        const local = getProviderOverride(id);
        return local.enabled === true && !local.localAuth && Boolean(localModelBaseUrl(id, local.baseUrl ?? ''))
          && Boolean(local.models?.some(model => isLocalServiceModel(id, model)));
      });
      const credentialIds = providerIds.filter(id => !isLocalModelProvider(id) || getProviderOverride(id).localAuth);
      const result = (credentialIds.length ? await invoke('list_configured_providers', { providerIds: credentialIds }) : []) as { id: string; has_key: boolean }[];
      if (!Array.isArray(result)) throw new Error('系统凭据服务返回格式无效');
      return [...result.filter(row => row.has_key).map(row => row.id), ...configuredLocal];
    } catch (e) {
      logKeyringError('list_configured_providers failed:', e);
      throw keyringError('list', undefined, e);
    }
  }
  return [];
}

/** 一次性迁移：把 localStorage 中的旧 Key 转移到 keychain（仅 Tauri 环境执行） */
export async function migrateFromLocalStorage(providerIds: string[]): Promise<{ migrated: number; failed: number }> {
  if (!isTauri()) return { migrated: 0, failed: 0 };

  let migrated = 0;
  let failed = 0;

  for (const id of providerIds) {
    const legacy = localStorage.getItem(KEY_PREFIX + id);
    if (legacy === null) continue;

    try {
      const existing = await invoke('get_api_key', { providerId: id });
      if (existing && existing !== legacy) { failed++; continue; }
      // 1. 写入 keychain
      await invoke('set_api_key', { providerId: id, apiKey: legacy });
      // 2. 读回校验
      const verified = (await invoke('get_api_key', { providerId: id })) as string | null;
      // 3. 校验通过才删除 localStorage
      if (verified === legacy) {
        localStorage.removeItem(KEY_PREFIX + id);
        migrated++;
      } else {
        console.warn(`迁移校验失败: ${id}`);
        failed++;
      }
    } catch (e) {
      logKeyringError(`迁移失败: ${id}`, e, [legacy]);
      failed++;
    }
  }

  return { migrated, failed };
}
import { isLocalModelProvider, isLocalServiceModel, localModelBaseUrl } from './localModelServices';
import { getProviderOverride } from './providerConfigStore';
