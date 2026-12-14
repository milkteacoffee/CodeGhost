import { flushPersistentKv } from './persistentKv';
import { checkedPersonalization, readPersonalization, savePersonalization, type Personalization } from './personalization';
import { getAgentSettings } from './agentSettings';
import { BUILTIN_OUTPUT_STYLES } from './outputStyles';
import { profileStorageScope, profileStorageIdentity } from './profileStorage';
export interface PersonalizationSnapshot {
  value: Personalization;
  scope?: string;
  output?: { id: string; choices: Array<{ id: string; name: string; prompt: string }> };
  configuration: { revision: string; current?: { providerId: string; model: string };
    providers: Array<{ id: string; name: string; enabled: boolean; hasKey: boolean; models: Array<{ id: string }> }> };
}
export type PersonalizationCommand =
  | { command: 'read' }
  | { command: 'save'; value: Personalization; expected: Personalization; scope?: string }
  | { command: 'saveOutputStyle'; value: string; expected: string; scope?: string }
  | { command: 'selectMain'; providerId: string; model: string; revision: string; scope?: string };
export type PersonalizationTransport = (input: PersonalizationCommand) => Promise<PersonalizationSnapshot>;

/** 两端使用同一保存和模型入口；本操作不发模型请求，也不新建会话。 */
export const personalizationCommand: PersonalizationTransport = async input => {
  const scope = profileStorageIdentity();
  const storage = profileStorageScope('codeghost.agent-settings.v1');
  if (input.command !== 'read' && input.scope !== undefined && input.scope !== profileStorageIdentity()) {
    throw new Error('工作画像已切换，当前草稿未写入，请重新读取后对照');
  }
  const { ideConfiguration } = await import('./ideConfiguration');
  let configuration: PersonalizationSnapshot['configuration'] | undefined;
  if (input.command === 'save') {
    await savePersonalization(checkedPersonalization(input.value), checkedPersonalization(input.expected), input.scope);
  } else if (input.command === 'saveOutputStyle') {
    const raw = await storage.read(), settings = getAgentSettings();
    if (settings.outputStyleId !== input.expected) { throw new Error('输出风格已变化，当前选择保留，请重新读取'); }
    if (![...BUILTIN_OUTPUT_STYLES, ...settings.customOutputStyles].some(style => style.id === input.value)) {
      throw new Error('输出风格不存在');
    }
    const saved = await storage.exchange(raw, JSON.stringify({ ...settings, outputStyleId: input.value }));
    if (!saved.swapped) { throw new Error('输出风格已在另一端修改，请重新读取'); }
    await flushPersistentKv();
  } else if (input.command === 'selectMain') {
    configuration = await ideConfiguration({ action: 'select', providerId: input.providerId, model: input.model,
      revision: input.revision, workProfileScope: input.scope ?? scope });
    await flushPersistentKv();
  } else if (input.command !== 'read') { throw new Error('个性化操作无效'); }
  const settings = getAgentSettings();
  return { value: await readPersonalization(), scope: profileStorageIdentity(), configuration: configuration ?? await ideConfiguration(),
    output: { id: settings.outputStyleId, choices: [...BUILTIN_OUTPUT_STYLES, ...settings.customOutputStyles]
      .map(style => ({ id: style.id, name: style.name, prompt: style.prompt })) } };
};
