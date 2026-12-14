import { restoreCacheGuardBaseline, restoreCacheGuardScope, type CacheGuardBaseline, type CacheGuardScope } from './cachePolicyGuard';

/** 缓存参数按明确档案注入；缺少合同、路由绑定或费用授权时保持原请求。 */
export type CacheProtocol = 'openai' | 'responses' | 'anthropic' | 'gemini';
export type CacheTtl = '5m' | '1h' | '30m' | '12h';
export type CacheProfileId = 'openai-legacy' | 'openai-modern' | 'openai-explicit' | 'anthropic-system' | 'qwen-system' | 'kimi-chat' | 'kimi-messages' | 'automatic';
export interface ModelCachePolicy {
  enabled: boolean;
  profile?: CacheProfileId | 'auto';
  ttl?: CacheTtl;
  namespace?: string;
  routeBinding?: string;
  gatewayConfirmed?: boolean;
  retentionApproved?: boolean;
  writePricingApproved?: boolean;
  guardBaseline?: CacheGuardBaseline;
}
export interface CacheRoute { providerId: string; apiModel: string; protocol: CacheProtocol; endpoint: string }
export interface CachePricing { inputPerMillion?: number; cacheWritePerMillion?: number; multiplier?: number; billingMode?: string; currency?: string }
export interface CacheProfile {
  id: CacheProfileId;
  title: string;
  revision: string;
  checkedAt: string;
  protocols: readonly CacheProtocol[];
  ttl: readonly CacheTtl[];
  writes: boolean;
  evidence: string;
  minimumPrefixTokens?: number;
}
export interface CachePolicyAudit {
  cycleId?: string;
  guardScope?: CacheGuardScope;
  revision: 1;
  state: 'default' | 'applied' | 'not-applied';
  profile?: CacheProfileId;
  profileRevision?: string;
  reason?: string;
  ttl?: CacheTtl;
  parameters?: string[];
  circuitStatus?: 'stored' | 'not-stored';
}
const REVISION = '2026-12-11.1';
const CHECKED_AT = '2026-12-11';
export const CACHE_PROFILES: readonly CacheProfile[] = [
  {id:'openai-legacy',title:'OpenAI旧版路由键',revision:REVISION,checkedAt:CHECKED_AT,protocols:['openai','responses'],ttl:[],writes:false,evidence:'OpenAI官方SDK与总方案S01'},
  {id:'openai-modern',title:'OpenAI新版隐式缓存',revision:REVISION,checkedAt:CHECKED_AT,protocols:['openai','responses'],ttl:['30m','12h'],writes:true,evidence:'OpenAI官方SDK；Chat仅30m，Responses可12h'},
  {id:'openai-explicit',title:'OpenAI Responses显式系统断点',revision:'2026-12-12.1',checkedAt:'2026-12-12',protocols:['responses'],ttl:['30m','12h'],writes:true,evidence:'OpenAI官方SDK Responses PromptCacheOptions与ResponseInputText；需逐模型确认支持'},
  {id:'anthropic-system',title:'Claude稳定系统前缀',revision:REVISION,checkedAt:CHECKED_AT,protocols:['anthropic'],ttl:['5m','1h'],writes:true,evidence:'Anthropic官方SDK及总方案S02'},
  {id:'qwen-system',title:'百炼显式系统前缀',revision:REVISION,checkedAt:CHECKED_AT,protocols:['openai'],ttl:[],writes:true,evidence:'百炼官方缓存指南S06；模型与地域需确认'},
  {id:'kimi-chat',title:'Kimi K3隐式缓存',revision:REVISION,checkedAt:CHECKED_AT,protocols:['openai','responses'],ttl:['5m','1h'],writes:true,evidence:'总方案S07；需确认实际端点合同'},
  {id:'kimi-messages',title:'Kimi K3 Messages顶层缓存',revision:REVISION,checkedAt:CHECKED_AT,protocols:['anthropic'],ttl:['5m','1h'],writes:true,evidence:'总方案S07；不使用块内标记'},
  {id:'automatic',title:'服务自动缓存，不加控制字段',revision:REVISION,checkedAt:CHECKED_AT,protocols:['openai','responses','anthropic','gemini'],ttl:[],writes:false,evidence:'仅观察服务回执，不推定所有型号支持缓存'},
];
const object = (value:unknown):Record<string,unknown> => value!==null && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
const namespace = (value:unknown):value is string => typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const amount = (value:unknown):value is number => typeof value==='number' && Number.isFinite(value) && value>=0;
export function parseModelCachePolicy(raw:unknown):ModelCachePolicy|undefined {
  const value=object(raw);
  if(typeof value.enabled!=='boolean' || value.profile!==undefined && value.profile!=='auto' && !CACHE_PROFILES.some(profile=>profile.id===value.profile)
    || value.ttl!==undefined && !['5m','1h','30m','12h'].includes(String(value.ttl))
    || value.namespace!==undefined && !namespace(value.namespace)
    || value.routeBinding!==undefined && (typeof value.routeBinding!=='string' || !/^[a-f0-9]{64}$/.test(value.routeBinding))
    || value.guardBaseline!==undefined && !restoreCacheGuardBaseline(value.guardBaseline)
    || ['gatewayConfirmed','retentionApproved','writePricingApproved'].some(key=>value[key]!==undefined && typeof value[key]!=='boolean'))return;
  return {enabled:value.enabled,...Object.fromEntries(['profile','ttl','namespace','routeBinding','gatewayConfirmed','retentionApproved','writePricingApproved'].filter(key=>value[key]!==undefined).map(key=>[key,value[key]])),
    ...(value.guardBaseline ? {guardBaseline:restoreCacheGuardBaseline(value.guardBaseline)} : {})} as ModelCachePolicy;
}
function endpoint(route:CacheRoute):URL {
  const value=new URL(route.endpoint);
  if(value.protocol!=='https:' || value.username || value.password || value.search || value.hash)throw new Error('CACHE_ROUTE_UNVERIFIABLE');
  return value;
}
// 精确匹配官方请求地址和在线模型名。未证实可写的型号仅观察服务回执。
const contracts = new Map<string,Map<string,CacheProfileId>>();
function register(protocol:CacheProtocol, url:string, profile:CacheProfileId, models:string[]) {
  const key=protocol+' '+url;
  const entries=contracts.get(key)??new Map<string,CacheProfileId>();
  for(const model of models) entries.set(model,profile);
  contracts.set(key,entries);
}
const legacy=['gpt-5','gpt-5-mini','gpt-5-nano','gpt-5.1','gpt-5.2','gpt-5.4','gpt-5.4-mini','gpt-5.4-nano','gpt-5.5','gpt-4.1','gpt-4.1-mini','gpt-4.1-nano','gpt-4o','gpt-4o-mini','o3','o3-mini','o4-mini',
  'gpt-4.1-2025-04-14','gpt-4o-2024-11-20','gpt-5-2025-08-07'];
const responses='https://api.openai.com/v1/responses';
const completions='https://api.openai.com/v1/chat/completions';
register('responses',responses,'openai-legacy',[...legacy,'gpt-5-codex','gpt-5.1-codex','gpt-5.2-codex','gpt-5.3-codex','gpt-5.4-pro','gpt-5.5-pro']);
register('openai',completions,'openai-legacy',legacy);
register('responses',responses,'openai-modern',['gpt-5.6','gpt-5.6-pro']);
register('openai',completions,'openai-modern',['gpt-5.6']);
register('anthropic','https://api.anthropic.com/v1/messages','anthropic-system',[
  'claude-opus-4-1','claude-opus-4-1-20250805','claude-sonnet-4-5','claude-sonnet-4-5-20250929',
  'claude-opus-4-5','claude-haiku-4-5','claude-haiku-4-5-20251001','claude-sonnet-4-6','claude-opus-4-6','claude-sonnet-5-5','claude-opus-5-5']);
const geminiModels=['gemini-2.0-flash','gemini-2.5-flash','gemini-2.5-pro','gemini-2.5-flash-lite','gemini-3-pro-preview','gemini-3-flash-preview','gemini-3.1-pro-preview'];
register('gemini','https://generativelanguage.googleapis.com/v1beta/models','automatic',geminiModels);
register('openai','https://generativelanguage.googleapis.com/v1beta/openai/chat/completions','automatic',geminiModels);
for(const base of ['https://api.deepseek.com','https://api.deepseek.com/v1'])
  register('openai',base+'/chat/completions','automatic',['deepseek-chat','deepseek-reasoner','deepseek-v4-flash','deepseek-v4-pro']);
register('openai','https://api.moonshot.cn/v1/chat/completions','automatic',['kimi-k2-0711-preview','kimi-k1.5','kimi-k2.5','kimi-k2-thinking']);
register('openai','https://api.moonshot.cn/v1/chat/completions','kimi-chat',['kimi-k3']);
register('anthropic','https://api.moonshot.cn/anthropic/v1/messages','kimi-messages',['kimi-k3']);
register('openai','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions','automatic',
  ['qwen3.7-plus','qwen3.6-plus','qwen3.5-plus','kimi-k2.5','glm-5','MiniMax-M2.5','qwen3-max-2026-01-23','qwen3-coder-next','glm-4.7']);
register('openai','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions','qwen-system',['qwen3-coder-plus','qwen-plus','qwen-max']);
register('openai','https://open.bigmodel.cn/api/paas/v4/chat/completions','automatic',['glm-4.6','glm-4-air','codegeex-4','glm-4.7','glm-5']);
register('openai','https://ark.cn-beijing.volces.com/api/v3/chat/completions','automatic',['doubao-pro','doubao-seed-code']);
register('openai','https://api.minimax.chat/v1/text/chatcompletion_v2','automatic',['MiniMax-Text-01','abab6.5s-chat']);
register('openai','https://qianfan.baidubce.com/v2/chat/completions','automatic',['ernie-4.5-turbo', 'ernie-lite-pro-128k']);
register('openai','https://api.hunyuan.cloud.tencent.com/v1/chat/completions','automatic',['hunyuan-turbo', 'hunyuan-pro']);
register('openai','https://spark-api-open.xf-yun.com/v1/chat/completions','automatic',['generalv3.5', 'max-32k', '4.0Ultra']);
register('openai','https://api.lingyiwanwu.com/v1/chat/completions','automatic',['yi-large', 'yi-lightning']);
register('openai','https://api.baichuan-ai.com/v1/chat/completions','automatic',['Baichuan4-Turbo', 'Baichuan4-Air']);
const officialHosts=new Set([...contracts.keys()].map(key=>new URL(key.split(' ')[1]).hostname));

export function resolveModelCacheProfile(route:CacheRoute,requested:CacheProfileId|'auto'='auto'):CacheProfile|undefined {
  let uri:URL;try{uri=endpoint(route);}catch{return;}
  if(!route.apiModel || route.apiModel.trim()!==route.apiModel || route.endpoint!==uri.href || /[?#]/.test(route.endpoint))return;
  const model=route.apiModel;
  let id=contracts.get(route.protocol+' '+uri.href)?.get(model);
  if(requested!=='auto') {
    if(officialHosts.has(uri.hostname.replace(/\.$/,''))) {
      if(!id || (requested!==id && requested!=='automatic'
        && !(id==='openai-modern' && route.protocol==='responses' && requested==='openai-explicit')))return;
    } else {
      const suffix={openai:'/chat/completions',responses:'/responses',anthropic:'/messages',gemini:'/models'}[route.protocol];
      if(!uri.pathname.endsWith(suffix))return;
    }
    id=requested;
  }
  const profile=CACHE_PROFILES.find(profile=>profile.id===id && profile.protocols.includes(route.protocol));
  const minimum:Record<string,number>={'claude-sonnet-4-6':1024,'claude-opus-4-6':4096,'claude-haiku-4-5':4096,'claude-sonnet-5-5':512,'claude-opus-5-5':512};
  return profile?{...profile,...(minimum[model]?{minimumPrefixTokens:minimum[model]}:{})}:undefined;
}
async function hash(value:string):Promise<string> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const bytes=await Promise.race([crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('CACHE_BINDING_TIMEOUT')),250);})]);
    return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  }finally{if(timer!==undefined)clearTimeout(timer);}
}
export async function modelCacheRouteBinding(route:CacheRoute,profile:CacheProfile,ttl:CacheTtl|undefined,pricing:CachePricing={}):Promise<string> {
  const uri=endpoint(route);
  return hash(JSON.stringify(['cache-policy-binding-v1',route.providerId,route.apiModel,route.protocol,uri.origin,uri.pathname,profile.id,profile.revision,ttl??null,
    pricing.inputPerMillion??null,pricing.cacheWritePerMillion??null,pricing.multiplier??1,pricing.billingMode??'tokens',pricing.currency??null]));
}
function contentControls(value:unknown):boolean {
  if(Array.isArray(value))return value.some(contentControls);
  const item=object(value);
  return item.cache_control!==undefined || item.prompt_cache_breakpoint!==undefined || item.content!==undefined && contentControls(item.content);
}
function hasControls(request:Record<string,unknown>):boolean {
  return ['cache_control','prompt_cache_options','prompt_cache_key','prompt_cache_retention','prompt_cache_breakpoint'].some(key=>request[key]!==undefined)
    || contentControls(request.system) || contentControls(request.messages) || contentControls(request.input)
    || contentControls(request.instructions)
    || Array.isArray(request.tools) && request.tools.some(tool=>object(tool).cache_control!==undefined);
}
function staticSystem(request:Record<string,unknown>,protocol:CacheProtocol,ttl:CacheTtl|undefined):string|undefined {
  const control={type:'ephemeral',...(ttl?{ttl}:{})};
  if(protocol==='anthropic') {
    if(typeof request.system==='string' && request.system.trim()){request.system=[{type:'text',text:request.system,cache_control:control}];return 'system.0.cache_control';}
    if(Array.isArray(request.system)) {
      const index=request.system.findLastIndex(item=>object(item).type==='text' && typeof object(item).text==='string');
      if(index>=0){object(request.system[index]).cache_control=control;return `system.${index}.cache_control`;}
    }
    return;
  }
  if(!Array.isArray(request.messages))return;
  const messageIndex=request.messages.findLastIndex(item=>object(item).role==='system');
  const message=object(request.messages[messageIndex]);
  if(typeof message.content==='string' && message.content.trim()){message.content=[{type:'text',text:message.content,cache_control:control}];return `messages.${messageIndex}.content.0.cache_control`;}
  if(Array.isArray(message.content)) {
    const index=message.content.findLastIndex(item=>object(item).type==='text' && typeof object(item).text==='string');
    if(index>=0){object(message.content[index]).cache_control=control;return `messages.${messageIndex}.content.${index}.cache_control`;}
  }
  return;
}
export function cacheProfileReview(profile: CacheProfile, now = Date.now()) {
  const start = Date.parse(profile.checkedAt + 'T00:00:00Z');
  const end = start + 90 * 86400000;
  if (!Number.isFinite(start) || !Number.isFinite(end) || new Date(start).toISOString().slice(0, 10) !== profile.checkedAt) {
    return { reason: 'profile-expired' as const };
  }
  const expiresAt = new Date(end).toISOString().slice(0, 10);
  if (!Number.isFinite(now) || now < start) return { expiresAt, reason: 'clock-unavailable' as const };
  return { expiresAt, reason: now >= end ? 'profile-expired' as const : undefined };
}

export async function projectModelCacheRequest(input:{route:CacheRoute;policy:unknown;request:Record<string,unknown>;pricing?:CachePricing;now?:number}):Promise<{request:Record<string,unknown>;audit:CachePolicyAudit}> {
  const {route,request}=input,policy=parseModelCachePolicy(input.policy);
  const audit:CachePolicyAudit={revision:1,state:'default'};
  const unchanged=(reason:string)=>({request,audit:{...audit,state:'not-applied' as const,reason}});
  if(input.policy===undefined || policy?.enabled===false)return {request,audit};
  if(!policy)return unchanged('policy-invalid');
  const profile=resolveModelCacheProfile(route,policy.profile);
  if(!profile)return unchanged('profile-unknown');
  Object.assign(audit,{profile:profile.id,profileRevision:profile.revision});
  const review = cacheProfileReview(profile, input.now);
  if (review.reason) return unchanged(review.reason);
  if(profile.id==='automatic')return {request,audit:{...audit,reason:'service-automatic'}};
  if(!namespace(policy.namespace))return unchanged('namespace-required');
  if(!profile.ttl.includes(policy.ttl as CacheTtl) && (profile.ttl.length>0 || policy.ttl!==undefined))return unchanged('ttl-unsupported');
  if(profile.id==='openai-modern' && route.protocol==='openai' && policy.ttl!=='30m')return unchanged('ttl-unsupported');
  if(hasControls(request))return unchanged('existing-controls');
  const pricing=input.pricing??{};
  if(profile.writes && (!policy.retentionApproved || !policy.writePricingApproved || !amount(pricing.inputPerMillion) || !amount(pricing.cacheWritePerMillion)
    || pricing.multiplier!==undefined && (!amount(pricing.multiplier) || pricing.multiplier<=0)
    || pricing.billingMode!==undefined && pricing.billingMode!=='tokens'))return unchanged('write-consent-or-pricing-required');
  try {
    const binding=await modelCacheRouteBinding(route,profile,policy.ttl,pricing);
    if(binding!==policy.routeBinding)return unchanged('route-binding-changed');
    if(policy.profile!==undefined && policy.profile!=='auto' && !policy.gatewayConfirmed)return unchanged('gateway-confirmation-required');
    if(request.model!==route.apiModel)return unchanged('model-mismatch');
    const result=structuredClone(request),parameters:string[]=[];
    if(profile.id==='openai-legacy' || profile.id==='openai-modern' || profile.id==='openai-explicit') {
      const system=request.instructions??request.system??(Array.isArray(request.messages)?request.messages.filter(item=>object(item).role==='system'):[]);
      const stable=JSON.stringify([system,request.tools??[],request.reasoning??request.thinking??null]);
      if(stable.length>2*1024*1024)return unchanged('stable-prefix-too-large');
      result.prompt_cache_key=await hash(JSON.stringify(['codeghost-cache-v1',policy.namespace,binding,stable]));parameters.push('prompt_cache_key');
      if(profile.id==='openai-modern'){result.prompt_cache_options={mode:'implicit',ttl:policy.ttl};parameters.push('prompt_cache_options');}
      if(profile.id==='openai-explicit') {
        // 只在平台原有静态指令末尾标记；用户消息、工具结果和文件观察不擅自持久化。
        if(typeof request.instructions!=='string'||!request.instructions.trim())return unchanged('no-static-system');
        result.instructions=[{type:'message',role:'system',content:[{type:'input_text',text:request.instructions,
          prompt_cache_breakpoint:{mode:'explicit',ttl:policy.ttl}}]}];
        result.prompt_cache_options={mode:'explicit',ttl:policy.ttl};
        parameters.push('prompt_cache_options','instructions.0.content.0.prompt_cache_breakpoint');
      }
    } else if(profile.id==='anthropic-system' || profile.id==='qwen-system') {
      const parameter=staticSystem(result,route.protocol,policy.ttl);
      if(!parameter)return unchanged('no-static-system');
      parameters.push(parameter);
    } else if(profile.id==='kimi-chat') {result.prompt_cache_options={mode:'implicit',ttl:policy.ttl};parameters.push('prompt_cache_options');}
    else if(profile.id==='kimi-messages'){result.cache_control={type:'ephemeral',ttl:policy.ttl};parameters.push('cache_control');}
    return {request:result,audit:{...audit,state:'applied',...(policy.ttl?{ttl:policy.ttl}:{}),parameters}};
  } catch{return unchanged('route-or-hash-unavailable');}
}

export function restoreCachePolicyAudit(raw:unknown):CachePolicyAudit|undefined {
  const value=object(raw),profile=CACHE_PROFILES.find(item=>item.id===value.profile);
  const reasons=['policy-invalid','model-mismatch','profile-unknown','profile-expired','clock-unavailable','service-automatic','namespace-required','ttl-unsupported','existing-controls','write-consent-or-pricing-required','route-binding-changed','gateway-confirmation-required','stable-prefix-too-large','no-static-system','route-or-hash-unavailable','circuit-open','circuit-state-unavailable',
    'guard-baseline-expired','guard-cost','guard-latency','guard-unknown-coverage','guard-response-quality','guard-state-unavailable',
    'guard-task-validation','guard-task-evidence','guard-task-state-unavailable'];
  const validParameter=(item:unknown)=>typeof item==='string'&&item.length<=128&&/^(?:prompt_cache_key|prompt_cache_options|cache_control|system\.\d+\.cache_control|messages\.\d+\.content\.\d+\.cache_control|instructions\.0\.content\.0\.prompt_cache_breakpoint)$/.test(item);
  if(value.revision!==1 || !['default','applied','not-applied'].includes(String(value.state))
    || value.profile!==undefined&&!profile || value.profileRevision!==undefined&&profile?.revision!==value.profileRevision
    || value.ttl!==undefined&&!['5m','1h','30m','12h'].includes(String(value.ttl))
    || value.reason!==undefined&&!reasons.includes(String(value.reason))
    || value.circuitStatus!==undefined&&!['stored','not-stored'].includes(String(value.circuitStatus))
    || value.cycleId!==undefined&&!namespace(value.cycleId)
    || value.guardScope!==undefined&&!restoreCacheGuardScope(value.guardScope)
    || value.parameters!==undefined&&(!Array.isArray(value.parameters)||value.parameters.length>3||!value.parameters.every(validParameter)))return;
  return {revision:1,state:value.state as CachePolicyAudit['state'],...(profile?{profile:profile.id}:{}),
    ...(value.cycleId?{cycleId:value.cycleId as string}:{}),...(value.guardScope?{guardScope:restoreCacheGuardScope(value.guardScope)}:{}),
    ...(value.profileRevision?{profileRevision:value.profileRevision as string}:{}),...(value.reason?{reason:value.reason as string}:{}),
    ...(value.ttl?{ttl:value.ttl as CacheTtl}:{}),...(value.parameters?{parameters:[...value.parameters as string[]]}:{}),
    ...(value.circuitStatus?{circuitStatus:value.circuitStatus as 'stored'|'not-stored'}:{})};
}
