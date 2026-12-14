import type { ModelProtocol } from '../providerConfig';
import { isJwtCredentialCandidate } from '../credentialPatterns';
import { isBearerCredentialCandidate, isCredentialCandidate, isStandaloneCredentialCandidate } from './keyPatterns';

export interface PasteCandidates {
  /** 凭据仅供连接流程在内存中使用；禁止序列化整个对象。 */
  keys: string[];
  urls: string[];
  models: string[];
  protocols: ModelProtocol[];
  providerHints: string[];
  issues: Array<'input-too-large' | 'too-many-candidates' | 'basic-auth-unsupported'>;
}

function hasBasicAuthorizationInText(text: string): boolean {
  for (const match of text.matchAll(/(?:^|[^A-Za-z0-9_-])(?:proxy-)?authorization["']?\s*:\s*["']?\s*Basic\s+([A-Za-z0-9+/]+={0,2})(?![A-Za-z0-9+/=])/gi)) {
    try {
      if (atob(match[1]).includes(':')) return true;
    } catch {
      // Invalid Base64 is not a valid Basic credential.
    }
  }
  const commandText = text.replace(/\\\r?\n/g, ' ');
  return /\bcurl(?:\.exe)?\b[^\r\n]*(?:\s-u(?=\s|=|[^-\s])|\s--user(?=\s|=)|\s-U(?=\s|=|[^-\s])|\s--proxy-user(?=\s|=))/i.test(commandText)
    || /https?:\/\/[^/?#\s@]+@/i.test(text);
}

export function hasBasicAuthorizationCredential(text: string): boolean {
  if (hasBasicAuthorizationInText(text)) return true;
  try {
    const parsed: unknown = JSON.parse(text);
    const decoded = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    return Boolean(decoded && decoded !== text && hasBasicAuthorizationInText(decoded));
  } catch {
    return false;
  }
}


const MAX_INPUT = 128 * 1024;
const MAX_CANDIDATES = 32;
const environmentBearerReference = /^(?:process\.env|import\.meta\.env)\./i;
const fieldName = (s: string) => s.replace(/[_-]/g, '').toLowerCase();
const providers: Record<string, string> = {
  anthropic: 'anthropic', openai: 'openai', deepseek: 'deepseek', dashscope: 'qwen',
  moonshot: 'kimi', gemini: 'gemini', siliconflow: 'siliconflow',
};

/** 本机解析数据，不执行用户粘贴的命令或代码，不读剪贴板，不写存储。 */
export function extractPasteConfig(text: string): PasteCandidates {
  const result: PasteCandidates = { keys: [], urls: [], models: [], protocols: [], providerHints: [], issues: [] };
  if (text.length > MAX_INPUT) { result.issues.push('input-too-large'); return result; }
  if (hasBasicAuthorizationCredential(text)) { result.issues.push('basic-auth-unsupported'); return result; }
  const add = <T extends string>(list: T[], value: T) => {
    if (!value || list.includes(value)) return;
    if (list.length >= MAX_CANDIDATES) {
      if (!result.issues.includes('too-many-candidates')) result.issues.push('too-many-candidates');
      return;
    }
    list.push(value);
  };
  const key = (value: string) => { if (isCredentialCandidate(value)) add(result.keys, value); };
  const bearerKey = (value: string) => {
    if (isBearerCredentialCandidate(value) && !environmentBearerReference.test(value)) add(result.keys, value);
  };
  const model = (value: string) => {
    if (value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9_./:@+-]*$/.test(value)
      && !/^(?:undefined|null|your[-_]|example)/i.test(value)) add(result.models, value);
  };
  const field = (name: string, value: string) => {
    const n = fieldName(name);
    if (n === 'authorization' || n === 'proxyauthorization') {
      const bearer = value.match(/^Bearer\s+(.+)$/i);
      if (bearer) bearerKey(bearer[1]);
    }
    if (/(?:apikey|authtoken|accesstoken)$/.test(n)) {
      key(value);
      for (const [prefix, id] of Object.entries(providers)) if (n.startsWith(prefix)) add(result.providerHints, id);
    }
    if (/(?:token|jwt)$/.test(n) && isJwtCredentialCandidate(value)) add(result.keys, value);
    if (/(?:baseurl|apiurl|endpoint)$/.test(n)) {
      add(result.urls, value);
      if (n.startsWith('anthropic')) add(result.protocols, 'anthropic');
    }
    if (/(?:^model$|modelname$|(?:anthropic|openai|deepseek)model$)/.test(n)) model(value);
    if (n === 'wireapi' || n === 'protocol') {
      if (value === 'responses' || value === 'anthropic' || value === 'openai'||value==='gemini') add(result.protocols, value);
      if (value === 'chat') add(result.protocols, 'openai');
    }
  };
  const scan = (value: string) => {
    const standalone = value.trim();
    if (isStandaloneCredentialCandidate(standalone)) key(standalone);
    // 读取整个连续token后校验，不能从脱敏值或含特殊字符的凭据中截取前半段。
    for (const m of value.matchAll(/(?:sk-|AIza|hf_)[^\s"'`<>,;(){}\[\]\\]+/g)) {
      const before = value[m.index! - 1] || '';
      if (!/[A-Za-z0-9_.-]/.test(before)) key(m[0]);
    }
    for (const m of value.matchAll(/https?:\/\/[^\s<>"'`\\]+/gi)) add(result.urls, m[0].replace(/[),.;，。；）]+$/, ''));
  };
  // JSON成功解析后仅扫描解码后的字段与值，不再扫描原文，避免转义产生截断候选。
  const walk = (value: unknown, depth: number) => {
    if (depth > 16 || !value || typeof value !== 'object') return;
    for (const [name, item] of Object.entries(value)) {
      if (typeof item === 'string') { field(name, item); scan(item); }
      else walk(item, depth + 1);
    }
  };
  try {
    const decoded: unknown = JSON.parse(text);
    if (typeof decoded === 'string') {
      if (isJwtCredentialCandidate(decoded.trim())) add(result.keys, decoded.trim());
      scan(decoded);
    } else walk(decoded, 0);
    return result;
  } catch { /* env、curl、SDK和混合片段继续按文本解析 */ }
  // 带引号的JSON、TOML、Python/JS参数、Shell/PowerShell环境变量。
  const quoted = /["']?([A-Za-z_][A-Za-z0-9_-]*)["']?\s*[:=]\s*(["'])([^\r\n]*?)\2/g;
  for (const m of text.matchAll(quoted)) field(m[1], m[3]);
  const bare = /(?:^|[\s;])(?:export\s+|\$env:)?([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*([^\s"'`;#]+)/gm;
  for (const m of text.matchAll(bare)) field(m[1], m[2]);
  // Header可识别凭据；其余头部不会进入配置候选。
  for (const m of text.matchAll(/(?:Authorization|Proxy-Authorization)\s*:\s*Bearer\s+([^\s"'`<>]+)/gi)) bearerKey(m[1]);
  for (const m of text.matchAll(/x-api-key\s*:\s*([^\s"'`<>]+)/gi)) key(m[1]);
  for (const line of text.split(/\r?\n/)) {
    const token = line.trim();
    if (isJwtCredentialCandidate(token)) add(result.keys, token);
    if (isStandaloneCredentialCandidate(token)) key(token);
  }
  scan(text);
  // SDK调用名只提供协议线索，不把中转地址误认作官方。
  if (/\b(?:new\s+)?Anthropic\s*\(/.test(text)) add(result.protocols, 'anthropic');
  if (/\b(?:new\s+)?OpenAI\s*\(/.test(text)) add(result.protocols, 'openai');
  return result;
}
