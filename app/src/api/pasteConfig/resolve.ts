import { PROVIDERS } from '../../data/providers';
import { isSafeModelBaseUrl, normalizeModelBaseUrl, type ModelProtocol } from '../providerConfig';
import { extractPasteConfig, type PasteCandidates } from './extract';
import { resolveKnownKeyPrefix } from './keyPatterns';

export interface ResolvedConfig {
  /** 中转站这里只给出模板id；确认保存时再创建唯一条目。 */
  providerId: string;
  providerName: string;
  baseUrl: string;
  protocol: ModelProtocol;
  /** 只有地址和协议均明确后才允许验证，不把默认协议当成实测结果。 */
  protocolConfirmed: boolean;
  apiKey: string;
  modelHint?: string;
  confidence: 'certain' | 'likely' | 'unknown';
  evidence: string[];
  isRelay: boolean;
}
export interface PasteResolution {
  status: 'ready' | 'needs-key' | 'needs-provider' | 'needs-address' | 'needs-choice' | 'invalid';
  configs: ResolvedConfig[];
  candidates: PasteCandidates;
  keyHelp?: { providerId: string; providerName: string; url: string };
  /** 固定文案，不包含原始输入、密钥或URL参数。 */
  message: string;
}

function byHost(value: string, consoleOnly = false) {
  try {
    const hostname = new URL(value).hostname;
    return PROVIDERS.find(p => (consoleOnly ? [p.consoleUrl] : [p.base, p.endpoint]).some(address => {
      try { return Boolean(address) && new URL(address!).hostname === hostname; } catch { return false; }
    }));
  } catch { return undefined; }
}
function consoleProvider(value: string) {
  const provider = byHost(value, true);
  if (!provider) return undefined;
  if (!byHost(value)) return provider;
  // OpenRouter等厂商的控制台与API同域，需同时核对控制台路径。
  const path = new URL(value).pathname.replace(/\/+$/, '');
  const consolePath = new URL(provider.consoleUrl!).pathname.replace(/\/+$/, '');
  return consolePath && (path === consolePath || path.startsWith(consolePath + '/')) ? provider : undefined;
}
function providerKeyHelp(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined;
    const provider = byHost(value, true);
    if (provider?.type !== 'official' || !provider.consoleUrl) return undefined;
    const canonical = new URL(provider.consoleUrl);
    if (canonical.protocol !== 'https:' || canonical.username || canonical.password || canonical.port) return undefined;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const consolePath = canonical.pathname.replace(/\/+$/, '') || '/';
    if (path !== consolePath && (consolePath === '/' || !path.startsWith(consolePath + '/'))) return undefined;
    return provider;
  } catch { return undefined; }
}
function pathProtocol(value: string): ModelProtocol | undefined {
  const path = new URL(value).pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) return 'openai';
  if (path.endsWith('/messages')) return 'anthropic';
  if (path.endsWith('/responses')) return 'responses';
  return undefined;
}

export interface PasteSelection { key?: number; url?: number; model?: number; protocol?: number }

/** 显式确认厂商后保留已选密钥和模型；套餐密钥沿用已知地址或继续要求项目地址。 */
export function selectPasteProvider(text: string, selection: PasteSelection, providerId: string): string | undefined {
  const resolution = resolvePasteConfig(text, selection);
  if (resolution.status !== 'needs-provider') return undefined;
  const provider = PROVIDERS.find(item => item.id === providerId && item.type === 'official' && item.base);
  if (!provider) return undefined;
  const key = resolution.candidates.keys[selection.key ?? 0];
  const model = resolution.candidates.models[selection.model ?? 0];
  const prefix = resolveKnownKeyPrefix(key);
  const baseURL = prefix?.providerId === provider.id ? undefined : provider.base;
  return JSON.stringify({ apiKey: key, baseURL,
    protocol: provider.protocol === 'anthropic' ? 'anthropic' : 'openai', model });
}

/** 纯解析，不请求网络、不保存凭据；多候选仅接受用户逐项选择，不推断配对。 */
export function resolvePasteConfig(text: string, selection: PasteSelection = {}): PasteResolution {
  const original = extractPasteConfig(text);
  let invalidSelection = false;
  const selected = <T>(values: T[], index: number | undefined): T[] => {
    if (index === undefined) return values;
    if (!Number.isSafeInteger(index) || index < 0 || index >= values.length) { invalidSelection = true; return []; }
    return [values[index]];
  };
  const candidates = { ...original, keys: selected(original.keys, selection.key), urls: selected(original.urls, selection.url),
    models: selected(original.models, selection.model), protocols: selected(original.protocols, selection.protocol) };
  const reply = (status: PasteResolution['status'], message: string, configs: ResolvedConfig[] = [], keyHelp?: PasteResolution['keyHelp']): PasteResolution =>
    ({ status, message, configs, candidates: original, ...(keyHelp ? { keyHelp } : {}) });
  if (invalidSelection) return reply('invalid', '选择已失效，请重新识别这份配置。');
  if (candidates.issues.includes('basic-auth-unsupported')) {
    return reply('invalid', '暂不支持 Basic 账号密码认证，请粘贴厂商提供的 API 密钥。');
  }
  if (candidates.issues.length) return reply('invalid', '内容太多，请只粘贴这次要连接的配置。');
  if (candidates.keys.length > 1 || candidates.models.length > 1) return reply('needs-choice', '找到了多个密钥或模型，请选择这次要使用的一项。');
  // 官方控制台只作为厂商线索，绝不作为携带凭据的请求地址。
  const urls = [...new Set(candidates.urls)];
  const consoles = urls.filter(u => consoleProvider(u));
  const addresses = urls.filter(u => !consoles.includes(u));
  const keyHelpProviders = [...new Set(urls.map(providerKeyHelp).filter((provider): provider is NonNullable<typeof provider> => Boolean(provider)))];
  const keyHelpProvider = !candidates.keys.length && !addresses.length && keyHelpProviders.length === 1 ? keyHelpProviders[0] : undefined;
  if (addresses.some(u => !isSafeModelBaseUrl(u))) return reply('invalid', '地址不安全或不完整，请复制 HTTPS 接口地址。');
  if (addresses.length > 1) {
    // 同一接口的base与完整路径重复出现可以归一；协议不同依然保留歧义。
    const normalized = addresses.map(u => {
      const protocol = pathProtocol(u);
      return protocol ? normalizeModelBaseUrl(u, protocol) : u.replace(/\/+$/, '');
    });
    const explicit = new Set(addresses.map(pathProtocol).filter(Boolean));
    if (new Set(normalized).size > 1 || explicit.size > 1) return reply('needs-choice', '找到了多个地址，请选择要连接的一个。');
  }
  if (candidates.protocols.length > 1) return reply('needs-choice', '配置中的协议不一致，请只保留要使用的那一份配置。');
  if (!candidates.keys.length) {
    const provider = keyHelpProvider;
    const canonical = provider?.consoleUrl;
    if (provider && canonical) {
      return reply('needs-key', `还差 ${provider.name} 的密钥，请从厂商控制台复制后粘贴。`, [], {
        providerId: provider.id, providerName: provider.name, url: canonical,
      });
    }
    return reply('needs-key', '还差密钥，请从厂商控制台复制后粘贴。');
  }
  const apiKey = candidates.keys[0];
  const prefix = resolveKnownKeyPrefix(apiKey);
  const address = addresses.find(u => pathProtocol(u)) || addresses[0];
  let provider = address ? byHost(address) : undefined;
  let baseUrl = address;
  let confidence: ResolvedConfig['confidence'] = provider ? 'certain' : 'unknown';
  const evidence: string[] = [];
  if (address) evidence.push(provider ? '接口主机与内置厂商一致' : '用户提供第三方地址');
  if (!address) {
    const hinted = [...new Set([...candidates.providerHints, ...consoles.map(u => byHost(u, true)!.id)])];
    if (hinted.length > 1 || (prefix && hinted.some(id => id !== prefix.providerId))) return reply('needs-provider', '厂商线索不一致，请选择密钥所属厂商。');
    if (prefix?.requiresAddress) return reply('needs-address', '这个密钥还需要对应的项目接口地址，请一并粘贴。');
    if (prefix?.baseUrl) {
      provider = PROVIDERS.find(p => p.id === prefix.providerId);
      baseUrl = prefix.baseUrl; confidence = 'certain'; evidence.push('已支持的百炼套餐前缀');
    } else if (hinted.length === 1) {
      // 变量名、控制台只是倾向；没有地址时仍需确认，不允许调用方直接发送。
      return reply('needs-provider', '这个密钥是哪家的？请确认后再连接。');
    } else return reply('needs-provider', '这个密钥是哪家的？');
  }
  const fromPath = address ? pathProtocol(address) : undefined;
  const hint = candidates.protocols[0];
  if (selection.protocol !== undefined && fromPath && hint !== fromPath) {
    return reply('invalid', '选中的协议与接口路径不一致，请重新选择。');
  }
  // 完整接口路径比SDK名/环境变量更明确。
  const protocol = fromPath || hint || (provider?.protocol === 'anthropic' ? 'anthropic' : 'openai');
  const matchesDefaultAddress = !address || Boolean(provider && [provider.base, provider.endpoint].some(value => {
    try {
      const supplied = new URL(address);
      const known = new URL(value!);
      return supplied.origin === known.origin && supplied.pathname.replace(/\/+$/, '') === known.pathname.replace(/\/+$/, '');
    } catch { return false; }
  }));
  const protocolConfirmed = Boolean(fromPath || hint || (provider && matchesDefaultAddress));
  if (!baseUrl) return reply('needs-address', '还差接口地址，请一并粘贴。');
  baseUrl = normalizeModelBaseUrl(baseUrl, protocol);
  if (!isSafeModelBaseUrl(baseUrl)) return reply('invalid', '地址不安全或不完整，请重新粘贴。');
  if (fromPath) evidence.push('接口路径明确协议');
  else if (hint) evidence.push('配置字段或SDK明确协议');
  else if (provider && matchesDefaultAddress) evidence.push('内置厂商默认协议');
  else evidence.push('协议尚待此地址实测确认');
  if (!provider) confidence = protocolConfirmed ? 'likely' : 'unknown';
  return reply('ready', protocolConfirmed ? '已识别配置，尚未连接或验证。' : '已识别地址，连接时还需在此地址验证协议。', [{
    providerId: provider?.id || 'oneapi', providerName: provider?.name || '第三方中转站',
    baseUrl, protocol, protocolConfirmed, apiKey, modelHint: candidates.models[0], confidence, evidence,
    isRelay: !provider || provider.type === 'relay',
  }]);
}
