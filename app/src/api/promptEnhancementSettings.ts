import { readPersistentItem, compareExchangePersistentItem } from './persistentKv';
import { checkedEnhancementTemplate, DEFAULT_ENHANCEMENT_TEMPLATE } from './promptEnhancement';
import { getProviderOverride } from './providerConfigStore';

export interface EnhancementModel { providerId: string; model: string }
export interface PromptEnhancementSettings { template: string; model?: EnhancementModel }
const PREFS_KEY = 'codeghost.prefs.v1';

function readPreferences(raw: string | null): Record<string, unknown> {
  let prefs: unknown;
  try { prefs = JSON.parse(raw ?? '{}'); } catch { throw new Error('偏好格式无效，原配置已保留'); }
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('偏好格式无效，原配置已保留');
  return prefs as Record<string, unknown>;
}

/** 缺少旧字段使用默认值，非法已存模板不静默覆盖。 */
export function promptEnhancementSettings(prefs: Record<string, unknown>): PromptEnhancementSettings {
  if (prefs.promptEnhancement === undefined) return { template: DEFAULT_ENHANCEMENT_TEMPLATE };
  const value = prefs.promptEnhancement as Partial<PromptEnhancementSettings> | null;
  const template = checkedEnhancementTemplate(value?.template);
  if (value?.model === undefined) return { template };
  const model = value.model;
  if (!model || typeof model.providerId !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(model.providerId)
    || typeof model.model !== 'string' || !model.model.trim() || model.model !== model.model.trim()
    || model.model.length > 256 || Array.from(model.model).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error('提示词增强模型配置无效');
  return { template, model: { providerId: model.providerId, model: model.model } };
}

/** 模板和独立模型共同参与修订，防止双端修改互相覆盖。 */
export const enhancementSettingsIdentity = (value: PromptEnhancementSettings) =>
  JSON.stringify([value.template, value.model?.providerId ?? '', value.model?.model ?? '']);

/** 只允许已保存的可用文本模型，独立选择不修改主对话路由。 */
export async function assertEnhancementModelAvailable(model: EnhancementModel): Promise<void> {
  const [{ providerById }, config, { listConfiguredProviders }, { generationOnlyModelNotice }] = await Promise.all([
    import('../data/providers'), import('./providerConfig'), import('./keyring'), import('./modelOutput')]);
  if (getProviderOverride(model.providerId).enabled === false || !config.getConfiguredModels(providerById(model.providerId)).includes(model.model)
    || !(await listConfiguredProviders([model.providerId])).includes(model.providerId)) {
    throw new Error('增强模型已移除、停用或未连接，请到模型设置重新选择');
  }
  const reason = generationOnlyModelNotice(model.providerId, model.model);
  if (reason) throw new Error('请选择支持文本输出的增强模型');
}

export async function readPromptEnhancementSettings(): Promise<PromptEnhancementSettings> {
  return promptEnhancementSettings(readPreferences(await readPersistentItem(PREFS_KEY)));
}

/** 合并最新偏好并使用磁盘 CAS，模板有并发修改时拒绝覆盖，保留其他设置。 */
export async function savePromptEnhancementSettings(next: PromptEnhancementSettings, expected: string | PromptEnhancementSettings) {
  const checked = promptEnhancementSettings({ promptEnhancement: next });
  const raw = await readPersistentItem(PREFS_KEY);
  const prefs = readPreferences(raw);
  const current = promptEnhancementSettings(prefs);
  if (typeof expected === 'string' ? current.template !== expected
    : enhancementSettingsIdentity(current) !== enhancementSettingsIdentity(expected)) {
    throw new Error('增强配置已在另一端修改，请重新打开后再保存');
  }
  const saved = typeof expected === 'string' ? { ...current, template: checked.template } : checked;
  if (saved.model && JSON.stringify(saved.model) !== JSON.stringify(current.model)) await assertEnhancementModelAvailable(saved.model);
  const result = await compareExchangePersistentItem(PREFS_KEY, raw, JSON.stringify({ ...prefs, promptEnhancement: saved }));
  if (!result.swapped) throw new Error('偏好已变化，本次模板未保存，请重试');
  return saved;
}
