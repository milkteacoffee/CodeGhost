import { readPersistentItem, compareExchangePersistentItem } from './persistentKv';
import { parseWorkspacePathInput, MAX_RECENT_WORKSPACES } from './workspacePreferences';

/** CLI 只开放桌面普通偏好；不接受存储键、凭据或任意 JSON 对象。 */
const booleanKeys = ['modelSelectionExplicit', 'thinking', 'reviewCollapsed', 'sidebarCollapsed'];
const choices: Record<string, string[]> = {
  power: ['低', '中', '高', '超高', '最高', '极限'],
  exec: ['plan', 'autoedit', 'fullauto'],
  themeMode: ['dark', 'light', 'system', 'oled'],
  textSize: ['standard', 'large'],
};
export const CLI_PREFERENCE_KEYS = [...booleanKeys, ...Object.keys(choices), 'providerId', 'mmProvider',
  'model', 'ctxMax', 'accentColor', 'defaultWorkspacePath', 'recentWorkspacePaths'];
const keyName = 'codeghost.prefs.v1';

function validate(key: string, value: unknown): boolean {
  if (booleanKeys.includes(key)) return typeof value === 'boolean';
  if (Object.hasOwn(choices, key)) return typeof value === 'string' && choices[key].includes(value);
  if (key === 'ctxMax') return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  if (key === 'recentWorkspacePaths') return Array.isArray(value) && value.length <= MAX_RECENT_WORKSPACES
    && value.every(path => typeof path === 'string' && validPath(path));
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value) || /^sk-/i.test(value)) return false;
  if (key === 'defaultWorkspacePath') return value === '' || validPath(value);
  if (key === 'accentColor') return /^#[0-9a-f]{6}$/i.test(value);
  if (key === 'providerId' || key === 'mmProvider') return /^[a-zA-Z0-9_-]{1,128}$/.test(value);
  return key === 'model' && value.length <= 256 && value.trim() === value;
}
function validPath(value: string): boolean {
  try { parseWorkspacePathInput(value); return value.length <= 32767; } catch { return false; }
}

export async function cliPreference(operation: string, key: string, raw?: string) {
  const fail = (exitCode: number, error: string) => ({ success: false, exitCode, error });
  if (!CLI_PREFERENCE_KEYS.includes(key) || !['get', 'set'].includes(operation)) return fail(2, '不支持的普通偏好键或操作；密钥只能使用系统凭据库或环境变量');
  let value: unknown = raw;
  if (operation === 'set') {
    if (booleanKeys.includes(key) || key === 'ctxMax' || key === 'recentWorkspacePaths') {
      try { value = JSON.parse(raw ?? ''); } catch { return fail(2, '配置值类型无效'); }
    }
    if (!validate(key, value)) return fail(2, '配置值不符合该字段的类型或范围');
  }
  let current = await readPersistentItem(keyName);
  for (let attempt = 0; attempt < 4; attempt++) {
    const saved: unknown = current === null ? {} : JSON.parse(current);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return fail(6, '配置格式无效，拒绝覆盖');
    const prefs = saved as Record<string, unknown>;
    if (operation === 'get') {
      if (!Object.hasOwn(prefs, key)) return fail(3, '此配置尚未保存');
      const storedValue = key === 'themeMode' && ['minimal', 'custom'].includes(String(prefs[key])) ? 'dark' : prefs[key];
      if (!validate(key, storedValue)) return fail(6, '已保存的配置值无效，未输出原始内容');
      return { success: true, exitCode: 0, key, value: storedValue };
    }
    const result = await compareExchangePersistentItem(keyName, current, JSON.stringify({ ...prefs, [key]: value,
      ...(key === 'textSize' ? { appearance: { ...(prefs.appearance as object), textScale: value } } : {}),
      ...(['providerId', 'model'].includes(key) ? { modelSelectionExplicit: true } : {}) }));
    if (result.swapped) return { success: true, exitCode: 0, key, value };
    current = result.currentValue;
  }
  return fail(6, '配置并发更新冲突，未保存本次修改');
}
