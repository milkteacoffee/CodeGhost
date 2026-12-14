import {verificationDigest} from './verificationIdentity';
import type {GeminiCacheObject} from './geminiCacheState';

export interface GeminiCacheTemplate {
  systemInstruction?:{parts:Array<{text:string}>;role?:'system'};
  tools?:Array<{functionDeclarations:Array<{name:string;description?:string;parametersJsonSchema?:Record<string,unknown>}>}>;
  toolConfig?:{functionCallingConfig:{mode:'AUTO'}};
}
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const keys=(value:Record<string,unknown>,allowed:readonly string[])=>Object.keys(value).every(key=>allowed.includes(key));
function canonical(value:unknown,depth=0,counter={nodes:0}):unknown {
  if(depth>24||++counter.nodes>32768)throw new Error('缓存模板超过深度或结构预算');
  if(value===null||typeof value==='boolean'||typeof value==='string')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(item=>canonical(item,depth+1,counter));
  if(object(value))return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key],depth+1,counter)]));
  throw new Error('缓存模板只接受可读JSON值');
}
/** 模板仅包含可缓存的稳定系统与函数定义；不接受模型、认证、路径、生成设置或内容替换。 */
export function readGeminiCacheTemplate(raw:unknown):GeminiCacheTemplate {
  if(typeof raw==='string'){if(raw.length>524288)throw new Error('缓存模板超过524288字符');raw=JSON.parse(raw);}
  if(!object(raw)||!keys(raw,['systemInstruction','tools','toolConfig']))throw new Error('缓存模板只接受systemInstruction、tools和toolConfig');
  if(JSON.stringify(raw).length>524288)throw new Error('缓存模板超过524288字符');
  if(raw.systemInstruction!==undefined){
    const system=raw.systemInstruction;
    if(!object(system)||!keys(system,['parts','role'])||system.role!==undefined&&system.role!=='system'||!Array.isArray(system.parts)||system.parts.length>128
      ||system.parts.some(part=>!object(part)||!keys(part,['text'])||typeof part.text!=='string'))throw new Error('缓存系统指令必须为文本parts');
  }
  if(raw.tools!==undefined){
    if(!Array.isArray(raw.tools)||raw.tools.length>1)throw new Error('缓存只接受当前原生函数目录，不启用服务端自动执行工具');
    for(const tool of raw.tools){
      if(!object(tool)||!keys(tool,['functionDeclarations'])||!Array.isArray(tool.functionDeclarations)||tool.functionDeclarations.length>256)throw new Error('缓存函数目录无效或超过256项');
      const names=new Set<string>();
      for(const declaration of tool.functionDeclarations){
        if(!object(declaration)||!keys(declaration,['name','description','parametersJsonSchema'])||typeof declaration.name!=='string'
          ||!/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(declaration.name)||names.has(declaration.name)
          ||declaration.description!==undefined&&typeof declaration.description!=='string'
          ||declaration.parametersJsonSchema!==undefined&&!object(declaration.parametersJsonSchema))throw new Error('缓存函数名或JSON Schema无效');
        names.add(declaration.name);
      }
    }
  }
  if(raw.toolConfig!==undefined&&JSON.stringify(canonical(raw.toolConfig))!==JSON.stringify(canonical({functionCallingConfig:{mode:'AUTO'}})))
    throw new Error('缓存工具配置只接受当前AUTO函数模式');
  return canonical(raw) as GeminiCacheTemplate;
}
export function geminiRequestTemplate(request:Record<string,unknown>):GeminiCacheTemplate {
  return readGeminiCacheTemplate(Object.fromEntries(['systemInstruction','tools','toolConfig'].filter(key=>request[key]!==undefined).map(key=>[key,request[key]])));
}
export function geminiTemplateDigest(template:GeminiCacheTemplate):string {
  return verificationDigest(JSON.stringify(readGeminiCacheTemplate(template)));
}
export function freezeGeminiTemplate(template:GeminiCacheTemplate):GeminiCacheTemplate {
  const value=readGeminiCacheTemplate(template);
  const freeze=(item:unknown)=>{if(item&&typeof item==='object'){for(const child of Object.values(item))freeze(child);Object.freeze(item);}};
  freeze(value);return value;
}

/** 已缓存内容不重复放入请求；模板不同、对象过期或无证明时拒绝，不猜测缓存的系统和工具。 */
export function projectGeminiCachedRequest(request:Record<string,unknown>,binding?:GeminiCacheObject,now=Date.now()) {
  if(!binding)return {request,additionalInputTokens:0};
  if(request.cachedContent!==undefined)throw new Error('GEMINI_CACHE_BINDING_INVALID: 请求已含另一个缓存对象');
  if(binding.state!=='active'||!binding.bound||!binding.name||!/^cachedContents\/[a-zA-Z0-9_-]{1,160}$/.test(binding.name)
    ||!Number.isSafeInteger(binding.tokens)||binding.tokens<1||binding.tokens>2000000||!Number.isSafeInteger(now)
    ||(binding.expiresAt??0)<=now+30000||!binding.templateDigest||binding.templateDigest!==geminiTemplateDigest(geminiRequestTemplate(request)))
    throw new Error('GEMINI_CACHE_TEMPLATE_MISMATCH: 缓存模板与当前系统／工具或期限不匹配，请停止绑定或创建准确新模板；未发送模型请求');
  const {systemInstruction:_system,tools:_tools,toolConfig:_config,...contents}=request;
  return {request:{...contents,cachedContent:binding.name},additionalInputTokens:binding.tokens,
    objectDigest:verificationDigest(JSON.stringify([binding.id,binding.name,binding.templateDigest,binding.routeDigest,binding.tokens]))};
}
