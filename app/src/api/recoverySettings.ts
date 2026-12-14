import { compareExchangePersistentItem, flushPersistentKv, readPersistentItem } from './persistentKv';

export const UI_RECOVERY_KEY = 'codeghost.recovery-ui.v1';
const PREFS_KEY = 'codeghost.prefs.v1';
export const RECOVERY_UI_DEFAULTS = { themeMode: 'dark', themeColor: '#0a0e17', accentColor: '#3ec6ff',
  textSize: 'standard', sidebarCollapsed: true, reviewCollapsed: true } as const;
type Field = keyof typeof RECOVERY_UI_DEFAULTS;
export type RecoveryUiPatch = Record<Field, string | boolean>;
type SavedField = { present: boolean; value?: string | boolean };
type UiBackup = { schemaVersion: 1; createdAt: number; fields: Record<Field, SavedField> };
const fields = Object.keys(RECOVERY_UI_DEFAULTS) as Field[];

function object(raw: string | null): Record<string, unknown> {
  const value: unknown = JSON.parse(raw ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('界面偏好格式无效，原记录已保留');
  return value as Record<string, unknown>;
}
function allowed(key: Field, value: unknown): value is string | boolean {
  if (key === 'sidebarCollapsed' || key === 'reviewCollapsed') return typeof value === 'boolean';
  if (key === 'textSize') return value === 'standard' || value === 'large';
  if (key === 'themeMode') return ['dark', 'light', 'system', 'custom', 'minimal'].includes(String(value));
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}
function savedFields(prefs: Record<string, unknown>): Record<Field, SavedField> {
  return Object.fromEntries(fields.map(key => {
    if (!Object.hasOwn(prefs, key)) return [key, { present: false }];
    if (!allowed(key, prefs[key])) throw new Error('界面偏好包含无效字段，未覆盖或清空配置');
    return [key, { present: true, value: prefs[key] }];
  })) as Record<Field, SavedField>;
}
function backup(raw: string): UiBackup {
  const value = object(raw);
  if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) <= 0) throw new Error('界面恢复点无效，原记录已保留');
  const saved = value.fields as Record<string, SavedField> | undefined;
  if (!saved || Object.keys(saved).length !== fields.length || !fields.every(key => saved[key]
    && typeof saved[key].present === 'boolean' && (!saved[key].present || allowed(key, saved[key].value)))) {
    throw new Error('界面恢复点字段无效，拒绝写入其他设置');
  }
  return value as unknown as UiBackup;
}

/** 只返回恢复点时间，不输出模型配置、会话或备份内容。 */
export async function uiRecoveryStatus(): Promise<{ available: boolean; createdAt?: number }> {
  const raw = await readPersistentItem(UI_RECOVERY_KEY);
  return raw === null ? { available: false } : { available: true, createdAt: backup(raw).createdAt };
}

/** 先原子保存六个界面字段的恢复点，再修改偏好；不触碰模型、权限、费用或会话。 */
export async function resetRecoveryUi(): Promise<RecoveryUiPatch> {
  await flushPersistentKv([PREFS_KEY]);
  const raw = await readPersistentItem(PREFS_KEY), prefs = object(raw);
  const point: UiBackup = { schemaVersion: 1, createdAt: Date.now(), fields: savedFields(prefs) };
  const reserved = await compareExchangePersistentItem(UI_RECOVERY_KEY, null, JSON.stringify(point));
  if (!reserved.swapped) throw new Error('已有界面恢复点，请先撤销上次重置，不会覆盖原备份');
  const changed = await compareExchangePersistentItem(PREFS_KEY, raw, JSON.stringify({ ...prefs, ...RECOVERY_UI_DEFAULTS }));
  if (!changed.swapped) throw new Error('设置已被其他窗口修改，本次未重置；恢复点已保留');
  return { ...RECOVERY_UI_DEFAULTS };
}

/** 撤销仅还原六个字段；重置后有新的界面编辑时拒绝覆盖，其他偏好始终保留。 */
export async function undoRecoveryUi(): Promise<RecoveryUiPatch> {
  await flushPersistentKv([PREFS_KEY]);
  const rawPoint = await readPersistentItem(UI_RECOVERY_KEY);
  if (rawPoint === null) throw new Error('暂无可撤销的界面重置');
  const point = backup(rawPoint), raw = await readPersistentItem(PREFS_KEY), prefs = object(raw);
  const originalMatches = fields.every(key => point.fields[key].present
    ? prefs[key] === point.fields[key].value : !Object.hasOwn(prefs, key));
  const resetMatches = fields.every(key => prefs[key] === RECOVERY_UI_DEFAULTS[key]);
  if (!originalMatches && !resetMatches) throw new Error('重置后界面设置已改变，未覆盖新修改；原恢复点仍保留');
  const next = { ...prefs }, patch = { ...RECOVERY_UI_DEFAULTS } as RecoveryUiPatch;
  for (const key of fields) {
    const saved = point.fields[key];
    if (saved.present) { next[key] = saved.value; patch[key] = saved.value!; }
    else delete next[key];
  }
  if (!originalMatches && !(await compareExchangePersistentItem(PREFS_KEY, raw, JSON.stringify(next))).swapped) {
    throw new Error('设置并发冲突，未覆盖；恢复点仍保留');
  }
  if (!(await compareExchangePersistentItem(UI_RECOVERY_KEY, rawPoint, null)).swapped) throw new Error('恢复点已变化，请重新检查；未删除其他恢复点');
  if (patch.themeMode === 'minimal' || patch.themeMode === 'custom') patch.themeMode = 'dark';
  return patch;
}
