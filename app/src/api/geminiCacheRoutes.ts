import {getGenerationEndpoints} from './generation/registry';
import {getEffectiveEndpoint,getEffectiveProtocol,getConfiguredModels,getProviderOverride} from './providerConfig';
import {readProviderStore} from './providerConfigStore';
import {providerById} from '../data/providers';
import {toApiModelName} from './modelApiName';
import type {GeminiCacheEndpoint} from './geminiCacheState';

/** 虚拟文本连接仍使用原供应商的凭据与模型配置，不建立第二套账号或生成端点。 */
export function geminiTextCacheEndpoint(providerId:string):GeminiCacheEndpoint|undefined {
  if(getEffectiveProtocol(providerId)!=='gemini')return;
  const endpoint=getEffectiveEndpoint(providerId),override=getProviderOverride(providerId);
  if(!endpoint.endsWith('/models'))return;
  return {id:'text::'+providerId,providerId,shape:'gemini-text',baseUrl:endpoint.slice(0,-7),enabled:override.enabled!==false,
    models:getConfiguredModels(providerById(providerId)).map(model=>toApiModelName(providerId,model))};
}
export function geminiCacheEndpoints():GeminiCacheEndpoint[] {
  return [...getGenerationEndpoints(),...Object.keys(readProviderStore().providers).flatMap(providerId=>{
    const endpoint=geminiTextCacheEndpoint(providerId);return endpoint?[endpoint]:[];
  })];
}
