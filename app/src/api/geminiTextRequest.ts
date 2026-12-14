import type {ChatMessage} from './chat';
import type {ToolDefinition} from './toolSchemas';
import type {ContextUsage} from './contextUsage';
import type {GeminiCacheObject} from './geminiCacheState';
import {geminiMessageHistory,geminiStreamEndpoint} from './geminiWire';
import {nativeToolDefinitions} from './modelToolWire';
import {geminiTextCacheEndpoint} from './geminiCacheRoutes';
import {readCurrentGeminiCache} from './geminiCacheObjects';
import {projectGeminiCachedRequest} from './geminiCacheTemplate';
import {abortable} from './requestDeadline';
import {verificationDigest} from './verificationIdentity';
import {rememberGeminiTextTemplate} from './geminiTextTemplates';

export interface GeminiTextPlan {
  request:Record<string,unknown>;url:string;additionalInputTokens:number;objectDigest?:string;
  providerId:string;apiModel:string;baseEndpoint:string;cacheEnabled:boolean;bindingIdentity:string;
}
const identity=(value?:GeminiCacheObject)=>value?verificationDigest(JSON.stringify([
  value.id,value.routeDigest,value.name,value.templateDigest,value.tokens,value.expiresAt,value.state,value.bound])):'absent';
export async function prepareGeminiTextPlan(input:{providerId:string;model:string;apiModel:string;baseEndpoint:string;messages:ChatMessage[];
  tools:ToolDefinition[];maxOutputTokens?:number;thinkingBudget?:number;cacheEnabled:boolean;signal?:AbortSignal}):Promise<GeminiTextPlan> {
  input.signal?.throwIfAborted();
  if(input.thinkingBudget!==undefined&&(!Number.isSafeInteger(input.thinkingBudget)||input.thinkingBudget<1||input.thinkingBudget>1000000
    ||input.maxOutputTokens!==undefined&&input.thinkingBudget>input.maxOutputTokens))throw new Error('MODEL_OUTPUT_BUDGET: Gemini思考预算无效或超过总输出上限');
  const request={...geminiMessageHistory(input.messages,{providerId:input.providerId,model:input.model}),generationConfig:{candidateCount:1,
    ...(input.maxOutputTokens?{maxOutputTokens:input.maxOutputTokens}:{}),...(input.thinkingBudget!==undefined?{thinkingConfig:{thinkingBudget:input.thinkingBudget}}:{})},
    ...(input.tools.length?{tools:[{functionDeclarations:nativeToolDefinitions(input.tools,'gemini')}],toolConfig:{functionCallingConfig:{mode:'AUTO'}}}:{})};
  const url=geminiStreamEndpoint(input.baseEndpoint,input.apiModel),endpoint=input.cacheEnabled?geminiTextCacheEndpoint(input.providerId):undefined;
  if(endpoint&&endpoint.baseUrl+'/models'!==input.baseEndpoint)throw new Error('GEMINI_CACHE_ROUTE_CHANGED: 原生连接已改变，请重新准备');
  if(endpoint)rememberGeminiTextTemplate(endpoint,input.apiModel,request);
  const binding=endpoint?await abortable(readCurrentGeminiCache(endpoint,input.apiModel),input.signal):undefined;
  const projected=projectGeminiCachedRequest(request,binding);
  return {...projected,url,providerId:input.providerId,apiModel:input.apiModel,baseEndpoint:input.baseEndpoint,
    cacheEnabled:input.cacheEnabled,bindingIdentity:identity(binding)};
}
/** 费用预约后、发送前再次核对；不把新绑定临时塞进已按旧输入预约的请求。 */
export async function assertGeminiTextPlan(plan:GeminiTextPlan,signal?:AbortSignal):Promise<void> {
  signal?.throwIfAborted();if(!plan.cacheEnabled)return;
  const endpoint=geminiTextCacheEndpoint(plan.providerId);
  if(endpoint&&endpoint.baseUrl+'/models'!==plan.baseEndpoint)throw new Error('GEMINI_CACHE_ROUTE_CHANGED: 原生连接已改变，未发送');
  const current=endpoint?await abortable(readCurrentGeminiCache(endpoint,plan.apiModel),signal):undefined;
  if(identity(current)!==plan.bindingIdentity)throw new Error('GEMINI_CACHE_BINDING_CHANGED: 缓存绑定或期限已改变，请重新准备；未发送');
}
/** 保守保留原模板估算并加入完整远端对象计数，不能把缓存内容按零输入准入。 */
export function withGeminiCachedContext(usage:ContextUsage,plan?:Pick<GeminiTextPlan,'additionalInputTokens'>):ContextUsage {
  const tokens=plan?.additionalInputTokens??0;if(!tokens)return usage;
  if(!Number.isSafeInteger(tokens)||tokens<0||tokens>2000000||!Number.isSafeInteger(usage.estimatedTotal+tokens))throw new Error('GEMINI_CACHE_INPUT_BUDGET_INVALID');
  return {...usage,categories:{...usage.categories,other:usage.categories.other+tokens},estimatedTotal:usage.estimatedTotal+tokens,cachedInputReservation:tokens};
}
