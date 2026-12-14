import { compareExchangePersistentItem, persistentStorage, readPersistentItem } from './persistentKv';

export interface ExecutionPreferences { accessScope: 'project' | 'machine'; computerEnabled: boolean }
const PREFERENCES_KEY = 'codeghost.prefs.v1';
export const EXECUTION_PREFERENCES_EVENT = 'codeghost:execution-preferences';

/** 缺省和损坏的能力字段均关闭电脑控制，不继承旧会话的临时窗口授权。 */
export function normalizeExecutionPreferences(value: unknown): ExecutionPreferences {
  const data = value && typeof value === 'object' ? value as Partial<ExecutionPreferences> : {};
  return { accessScope: data.accessScope === 'machine' ? 'machine' : 'project', computerEnabled: data.computerEnabled === true };
}

function parsePreferences(raw: string | null): Record<string, unknown> {
  const value = JSON.parse(raw ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('权限设置格式无效，原配置已保留');
  return value;
}

/** 设置结果只供宿主签发本轮租约，不是可传递给模型的授权凭证。 */
export function getExecutionPreferences(): ExecutionPreferences {
  return normalizeExecutionPreferences(parsePreferences(persistentStorage.getItem(PREFERENCES_KEY)).executionAccess);
}

export async function loadExecutionPreferences(): Promise<ExecutionPreferences> {
  return normalizeExecutionPreferences(parsePreferences(await readPersistentItem(PREFERENCES_KEY)).executionAccess);
}

/** 只比较能力字段；合并同期外观和选模变更，跨端权限冲突则保留用户草稿。 */
export async function saveExecutionPreferences(next: ExecutionPreferences, expected: ExecutionPreferences): Promise<ExecutionPreferences> {
  const before = await readPersistentItem(PREFERENCES_KEY);
  const saved = parsePreferences(before);
  const current = normalizeExecutionPreferences(saved.executionAccess);
  if (current.accessScope !== expected.accessScope || current.computerEnabled !== expected.computerEnabled) {
    throw new Error('权限设置已在另一端修改，请重新读取后保存');
  }
  const normalized = normalizeExecutionPreferences(next);
  const result = await compareExchangePersistentItem(PREFERENCES_KEY, before, JSON.stringify({ ...saved, executionAccess: normalized }));
  if (!result.swapped) throw new Error('设置正在被其他窗口修改，草稿已保留，请重试');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EXECUTION_PREFERENCES_EVENT));
  return normalized;
}

/** 电脑能力与文件范围分开；只读/对话/子任务由执行入口继续裁减。 */
export function executionPreferenceOptions(settings: ExecutionPreferences) {
  return { accessScope: settings.accessScope, computerAllowed: settings.computerEnabled,
    computerTarget: settings.computerEnabled ? 'desktop-auto' : undefined };
}
