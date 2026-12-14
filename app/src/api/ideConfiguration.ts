import { gatewayAddress, findSubscriptionGateway, subscriptionGateways, type SubscriptionGateway } from './subscriptionGateways';
import { PROVIDERS, providerById } from '../data/providers';
import { normalizeModelBaseUrl, buildModelEndpoint, getConfiguredModels, getEffectiveBaseUrl, getEffectiveProtocol, isSafeModelBaseUrl,
  listCustomRelayIds, getConfiguredHeaders, removeCustomRelay, listRelayGroupIds } from './providerConfig';
import { getProviderOverride, readProviderStore, saveProviderOverride, serializeProviderOverride, type ModelCapabilities, type ProviderOverride } from './providerConfigStore';
import { getApiKey, listConfiguredProviders, setApiKey } from './keyring';
import { updatePersistentItem, persistentStorage, readPersistentItem, compareExchangePersistentItem } from './persistentKv';
import { getReasoningCapability } from './modelReasoning';
import { assertIdeConfigurationReadable, idePublicRevision, ideModelRouteRevision } from './ideModelRoute';
import { modelCapabilityPresentation } from './modelCapabilityPresentation';
import { getProviderConnectionName, getProviderName, getProviderRootId } from './providerKeyGroups';
import { normalizeAppearanceOptions, normalizeThemeMode, type AppearanceOptions, type AppearancePreferences } from './appearance';
import { LOCAL_MODEL_SERVICES, isLocalModelProvider, isLocalServiceModel, localModelBaseUrl } from './localModelServices';
import { prepareModelCatalog, requestModelCatalog } from './modelCatalogDiscovery';
import { ideConfigurationSyncRevision } from './ideSync';
import { promptEnhancementSettings, savePromptEnhancementSettings, type PromptEnhancementSettings } from './promptEnhancementSettings';
import { sanitizeWorkspacePaths } from './workspacePreferences';
import { MAX_MODEL_OUTPUT_TOKENS } from './modelRequestBudget';
import { getExecutionPreferences, saveExecutionPreferences, type ExecutionPreferences } from './executionPreferences';
import { profileStorageIdentity } from './profileStorage';

/** 将连接显示名与根供应商品牌身份分别投影，密钥分组不会改变头像。 */
const providerIdentity = (id: string) => ({ id, name: getProviderConnectionName(id), local: isLocalModelProvider(id),
  defaultBaseUrl: LOCAL_MODEL_SERVICES.find(service => service.id === id)?.baseUrl,
  subscriptionGateway: getProviderOverride(id).subscriptionGateway, nativeOutput: getProviderOverride(id).nativeOutput !== false,
  brandId: getProviderRootId(id), avatarName: getProviderName(id) });

const revision = () => idePublicRevision(Object.entries(readProviderStore().providers).map(([id, value]) =>
  [id, value.displayName, value.enabled, value.baseUrl, value.protocol, value.protocolBaseUrls, value.models, value.modelCapabilities, value.catalogCapabilities, value.localAuth, value.nativeOutput, value.subscriptionGateway]));

function readAppearancePreferences(raw: string | null): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(raw ?? '{}'); } catch { throw new Error('偏好格式无效，原配置已保留'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('偏好格式无效，原配置已保留');
  return value as Record<string, unknown>;
}

export interface IdeConfigurationRequest extends Record<string, unknown> {
  action?: 'read' | 'saveProvider' | 'createProvider' | 'prepareDeleteProvider' | 'deleteProvider' | 'select' | 'saveAppearance' | 'saveExecutionPreferences' | 'discoverLocalModels' | 'refreshModels' | 'savePromptEnhancement';
  promptEnhancement?: PromptEnhancementSettings; expectedTemplate?: string; expectedEnhancement?: PromptEnhancementSettings;
  revision?: string; providerId?: string; model?: string; enabled?: boolean; baseUrl?: string;
  protocol?: 'openai' | 'anthropic' | 'responses'; models?: string[];
  capabilities?: Record<string, ModelCapabilities>; apiKey?: string; replaceVisibleCapabilities?: boolean; replaceOutputBudget?: boolean;
  appearancePatch?: Partial<AppearancePreferences>; appearanceFields?: Partial<AppearanceOptions>;
  /** 由原生凭据保存边界注入；不包含密钥。 */
  localAuth?: boolean;
  name?: string;
  subscriptionGateway?: SubscriptionGateway;
  nativeOutput?: boolean;
  workProfileScope?: string;
  executionPreferences?: ExecutionPreferences; expectedExecutionPreferences?: ExecutionPreferences;
}

/** 仅投影连接与能力信息，系统凭据和自定义请求头不进入 Webview。 */
export async function ideConfiguration(request: IdeConfigurationRequest = {}, credentialAlreadyRemoved = false) {
  assertIdeConfigurationReadable();
  const ids = [...new Set([...PROVIDERS.map(item => item.id), ...listCustomRelayIds()])];
  let configured = await listConfiguredProviders(ids);
  const id = request.providerId;
  const action = request.action ?? 'read';
  let providerDeletion: { providerId: string; revision: string } | undefined;
  if (request.action === 'saveExecutionPreferences') {
    if (!request.executionPreferences) throw new Error('缺少权限设置');
    if (!request.expectedExecutionPreferences) throw new Error('缺少权限设置前像');
    await saveExecutionPreferences(request.executionPreferences, request.expectedExecutionPreferences);
    request = { ...request, action: 'read' };
  }
  const effectiveAction = request.action ?? 'read';
  if (!['read', 'saveProvider', 'createProvider', 'prepareDeleteProvider', 'deleteProvider', 'select', 'saveAppearance', 'discoverLocalModels', 'refreshModels', 'savePromptEnhancement'].includes(effectiveAction)) throw new Error('模型设置操作无效');
  if (action === 'createProvider') {
    const preset = subscriptionGateways.find(item => item.id === request.subscriptionGateway);
    if (request.subscriptionGateway !== undefined && !preset) throw new Error('未知订阅网关');
    const name = preset?.name || request.name?.trim() || '自定义中转站';
    if (name.length > 80 || /[\x00-\x1f]/.test(name)) throw new Error('供应商名称需为1至80字');
    const before = await readPersistentItem('codeghost.provider-config.v1');
    if (request.revision !== revision()) throw new Error('模型设置已变化，请刷新后重试');
    if (!preset || !findSubscriptionGateway(preset.id)) {
      const providerId = 'oneapi-' + crypto.randomUUID();
      const saved = await compareExchangePersistentItem('codeghost.provider-config.v1', before,
        serializeProviderOverride(before, providerId, { displayName: name, enabled: true, models: [],
          ...(preset ? { subscriptionGateway: preset.id, nativeOutput: true, protocol: preset.protocol } : {}) }));
      if (!saved.swapped) throw new Error('模型设置已被另一端修改，请刷新后重试');
      ids.push(providerId);
    }
  } else if (action === 'savePromptEnhancement') {
    if (!request.promptEnhancement || (!request.expectedEnhancement && typeof request.expectedTemplate !== 'string')) throw new Error('增强模板配置无效');
    await savePromptEnhancementSettings(request.promptEnhancement, request.expectedEnhancement ?? request.expectedTemplate!);
  } else if (effectiveAction === 'saveAppearance') {
    const patch = request.appearancePatch;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('外观设置格式无效');
    const accepted: Partial<AppearancePreferences> = {};
    if (patch.themeMode !== undefined) accepted.themeMode = normalizeThemeMode(patch.themeMode);
    if (patch.accentColor !== undefined) {
      if (!/^#[a-f\d]{6}$/i.test(patch.accentColor)) throw new Error('强调色格式无效');
      accepted.accentColor = patch.accentColor;
    }
    updatePersistentItem('codeghost.prefs.v1', raw => {
      const saved = readAppearancePreferences(raw);
      const fields = request.appearanceFields ?? patch.appearance;
      return JSON.stringify({ ...saved, ...accepted, ...(fields === undefined ? {} : {
        appearance: normalizeAppearanceOptions({ ...normalizeAppearanceOptions(saved.appearance
          ?? { textScale: saved.textSize === 'large' ? 'large' : 'standard' }), ...fields }) }) });
    });
  } else if (effectiveAction !== 'read') {
    if (!id || !ids.includes(id)) throw new Error('供应商不存在');
    if (request.revision !== revision()) throw new Error('模型设置已变化，请刷新后重试');
    if (action === 'deleteProvider' || action === 'prepareDeleteProvider') {
      if (!id.startsWith('oneapi-')) throw new Error('只能删除自定义供应商配置');
      if (listRelayGroupIds(id).length > 1 && getProviderRootId(id) === id) throw new Error('请先删除该供应商内的其他密钥分组');
      if (action === 'prepareDeleteProvider') providerDeletion = { providerId: id, revision: revision() };
      else {
        // 仅原生显式删除路径在凭据成功删除后注入，不从请求载荷采信。
        if (!credentialAlreadyRemoved) await setApiKey(id, '');
        removeCustomRelay(id);
        ids.splice(ids.indexOf(id), 1);
      }
    } else if (action === 'discoverLocalModels' || action === 'refreshModels') {
      // 目录请求可持续数秒；固定真实磁盘前像，不能把旧回执重放合并进另一端的新配置。
      const beforeCatalog=action==='refreshModels'?await readPersistentItem('codeghost.provider-config.v1'):undefined;
      assertIdeConfigurationReadable();
      if(request.revision!==revision())throw new Error('模型设置已变化，目录请求未发送，请刷新后重试');
      if (action === 'discoverLocalModels' && !isLocalModelProvider(id)) throw new Error('只能读取本地服务的模型目录');
      if (action === 'refreshModels' && getProviderOverride(id).enabled === false) throw new Error('供应商已停用，请先启用');
      const apiKey = request.apiKey || await getApiKey(id);
      const prepared = prepareModelCatalog({ providerId: id, apiKey, baseUrl: action === 'refreshModels' ? getEffectiveBaseUrl(id) : request.baseUrl ?? '',
        protocol: action === 'refreshModels' ? getEffectiveProtocol(id) : 'openai', headers: getConfiguredHeaders(id) });
      if (!prepared.ready) throw new Error(prepared.message);
      const models = (await requestModelCatalog(prepared.request)).filter(item => !isLocalModelProvider(id) || isLocalServiceModel(id, item.id));
      if (!models.length) throw new Error('服务未返回模型，原列表已保留，可稍后重试或手动添加');
      if (request.revision !== revision()) throw new Error('模型设置已变化，目录结果未保存，请刷新后重试');
      if (request.apiKey) await setApiKey(id, request.apiKey);
      const patch:ProviderOverride={ enabled: true, baseUrl: prepared.request.baseUrl, protocol: prepared.request.protocol,
        models: action === 'refreshModels' ? [...new Set([...getConfiguredModels(providerById(id)),...models.map(item=>item.id)])].slice(0,200) : models.map(item => item.id),
        ...(request.apiKey && isLocalModelProvider(id) ? { localAuth: true } : {}), catalogCapabilities: {
          ...getProviderOverride(id).catalogCapabilities,...Object.fromEntries(models.map(item => [item.id, item.capabilities])) } };
      if(action==='refreshModels'){
        const saved=await compareExchangePersistentItem('codeghost.provider-config.v1',beforeCatalog!,serializeProviderOverride(beforeCatalog!,id,patch));
        if(!saved.swapped)throw new Error('模型设置已被另一端修改，目录结果未保存，请刷新后重试');
      }else saveProviderOverride(id,patch);
    } else if (action === 'select') {
      if (getProviderOverride(id).enabled === false || !request.model || !getConfiguredModels(providerById(id)).includes(request.model)) {
        throw new Error('请选择已启用供应商中的模型');
      }
      const selectedPreferences = (raw: string | null) => {
        const prefs = JSON.parse(raw ?? '{}');
        if (request.workProfileScope !== undefined && request.workProfileScope !== profileStorageIdentity(prefs)) {
          throw new Error('工作画像已切换，模型选择未写入，请重新读取');
        }
        return JSON.stringify({ ...prefs, providerId: id, model: request.model, modelSelectionExplicit: true });
      };
      if (request.workProfileScope === undefined) { updatePersistentItem('codeghost.prefs.v1', selectedPreferences); }
      else {
        const raw = await readPersistentItem('codeghost.prefs.v1');
        const saved = await compareExchangePersistentItem('codeghost.prefs.v1', raw, selectedPreferences(raw));
        if (!saved.swapped) { throw new Error('工作画像或选模已变化，模型选择未写入，请重新读取'); }
      }
    } else {
      if (typeof request.enabled !== 'boolean' || !Array.isArray(request.models) || request.models.length > 200
        || request.models.some(model => typeof model !== 'string' || !model.trim() || model.length > 256 || /[\x00-\x1f]/.test(model))
        || !['openai', 'anthropic', 'responses'].includes(request.protocol ?? '')) throw new Error('模型配置格式无效');
      if (new Set(request.models.map(model => model.trim())).size !== request.models.length) throw new Error('模型 ID 不能重复');
      if (request.nativeOutput !== undefined && typeof request.nativeOutput !== 'boolean') throw new Error('回复长度设置无效');
      const gatewayKind = getProviderOverride(id).subscriptionGateway;
      const gateway = gatewayKind ? gatewayAddress(request.baseUrl?.trim() ?? '', gatewayKind) : undefined;
      const baseUrl = gateway ? normalizeModelBaseUrl(gateway.base, request.protocol!) : request.baseUrl?.trim();
      if (gateway && !buildModelEndpoint(baseUrl!, request.protocol!)) throw new Error('订阅网关地址与协议不匹配');
      if (request.baseUrl && !isSafeModelBaseUrl(request.baseUrl)) throw new Error('地址须使用 HTTPS 或本机 HTTP，且不含凭据和查询参数');
      if (request.name !== undefined && (!request.name.trim() || request.name.length > 80 || /[\x00-\x1f]/.test(request.name))) throw new Error('供应商名称需为1至80字');
      if (isLocalModelProvider(id) && (!localModelBaseUrl(id, request.baseUrl ?? '') || request.protocol !== 'openai')) {
        throw new Error('本地服务须使用回环地址及 OpenAI 兼容协议');
      }
      const capabilities: Record<string, ModelCapabilities> = {};
      for (const model of request.models) {
        const input = request.capabilities?.[model] ?? (request.replaceVisibleCapabilities ? {} : undefined);
        if (!input) continue;
        if (input.vision !== undefined && typeof input.vision !== 'boolean' || input.flash !== undefined && typeof input.flash !== 'boolean'
          || input.tools !== undefined && typeof input.tools !== 'boolean'
          || input.contextTokens !== undefined && (!Number.isSafeInteger(input.contextTokens)
            || input.contextTokens < 1000 || input.contextTokens > 2_000_000)
          || input.maxOutputTokens !== undefined && (!Number.isSafeInteger(input.maxOutputTokens)
            || input.maxOutputTokens < 1 || input.maxOutputTokens > MAX_MODEL_OUTPUT_TOKENS
            || input.contextTokens !== undefined && input.maxOutputTokens > input.contextTokens)) throw new Error('模型能力格式无效');
        const previous = { ...getProviderOverride(id).modelCapabilities?.[model.trim()] };
        if (request.replaceVisibleCapabilities) { delete previous.vision; delete previous.flash; delete previous.contextTokens; delete previous.tools; }
        if (request.replaceOutputBudget) { delete previous.maxOutputTokens; }
        capabilities[model.trim()] = { ...previous,
          ...(input.vision === undefined ? {} : { vision: input.vision }),
          ...(input.flash === undefined ? {} : { flash: input.flash }),
          ...(input.tools === undefined ? {} : { tools: input.tools }),
          ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
          ...(input.contextTokens === undefined ? {} : { contextTokens: input.contextTokens }) };
      }
      if (request.apiKey !== undefined) {
        if (typeof request.apiKey !== 'string' || /[\r\n]/.test(request.apiKey) || request.apiKey.length > 16384) throw new Error('密钥格式无效');
        await setApiKey(id, request.apiKey);
      }
      saveProviderOverride(id, { enabled: request.enabled, baseUrl, protocol: request.protocol,
        ...(gateway ? { localAuth: gateway.local, insecureHttpOrigin: undefined } : {}),
        ...(request.nativeOutput === undefined ? {} : { nativeOutput: request.nativeOutput }),
        ...(request.name === undefined ? {} : { displayName: request.name.trim() }),
        ...(isLocalModelProvider(id) && (request.apiKey !== undefined || request.localAuth === true)
          ? { localAuth: request.localAuth === true || Boolean(request.apiKey) } : {}),
        protocolBaseUrls: { ...getProviderOverride(id).protocolBaseUrls, [request.protocol!]: baseUrl ?? '' },
        models: [...new Set(request.models.map(model => model.trim()))], modelCapabilities: {
          ...getProviderOverride(id).modelCapabilities, ...capabilities } });
    }
  }
  if (['saveProvider', 'createProvider', 'deleteProvider', 'discoverLocalModels', 'refreshModels'].includes(action)) configured = await listConfiguredProviders(ids);
  const saved = readAppearancePreferences(persistentStorage.getItem('codeghost.prefs.v1'));
  return { operation: 'configuration', networkRequests: action === 'refreshModels' ? 1 : 0, revision: revision(),
    ...(providerDeletion ? { providerDeletion } : {}),
    recentWorkspacePaths: sanitizeWorkspacePaths(saved.recentWorkspacePaths), executionPreferences: getExecutionPreferences(),
    promptEnhancement: promptEnhancementSettings(saved),
    syncRevision: ideConfigurationSyncRevision(persistentStorage.getItem('codeghost.provider-config.v1'),persistentStorage.getItem('codeghost.prefs.v1')),
    appearance: { themeMode: saved.themeMode === undefined ? 'system' : normalizeThemeMode(saved.themeMode),
      themeColor: '', accentColor: typeof saved.accentColor === 'string' && /^#[a-f\d]{6}$/i.test(saved.accentColor) ? saved.accentColor : '#3ec6ff',
      appearance: saved.appearance ? normalizeAppearanceOptions(saved.appearance)
        : { ...normalizeAppearanceOptions(undefined), textScale: saved.textSize === 'large' ? 'large' : 'standard' } },
    current: { providerId: typeof saved.providerId === 'string' ? saved.providerId : '', model: typeof saved.model === 'string' ? saved.model : '' },
    providers: ids.filter(id => configured.includes(id) || getProviderOverride(id).enabled === true || getProviderOverride(id).subscriptionGateway).map(id => ({
      ...providerIdentity(id), enabled: getProviderOverride(id).enabled !== false,
      hasKey: configured.includes(id), baseUrl: isSafeModelBaseUrl(getEffectiveBaseUrl(id)) ? getEffectiveBaseUrl(id) : '', protocol: getEffectiveProtocol(id),
      models: getConfiguredModels(providerById(id)).map(model => ({ id: model, routeRevision: ideModelRouteRevision(id, model),
        tools: getProviderOverride(id).modelCapabilities?.[model]?.tools ?? getProviderOverride(id).catalogCapabilities?.[model]?.tools,
        maxOutputTokens: getProviderOverride(id).modelCapabilities?.[model]?.maxOutputTokens,
        reasoning: getReasoningCapability({ providerId: id, model }),
        vision: modelCapabilityPresentation(model, getProviderOverride(id).modelCapabilities?.[model], getProviderOverride(id).catalogCapabilities?.[model]).vision,
        flash: modelCapabilityPresentation(model, getProviderOverride(id).modelCapabilities?.[model], getProviderOverride(id).catalogCapabilities?.[model]).flash,
        contextTokens: modelCapabilityPresentation(model, getProviderOverride(id).modelCapabilities?.[model], getProviderOverride(id).catalogCapabilities?.[model]).contextTokens })),
    })), availableProviders: ids.map(providerIdentity) };
}
