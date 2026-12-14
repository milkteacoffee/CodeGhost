import type {ChatContent,ChatMessage,NativeToolCall} from './chat';
import {matchingReplay} from './reasoningReplay';
import {ToolCallFormatError} from './toolFormatRecovery';
import {verificationDigest} from './verificationIdentity';

export interface GeminiFunctionCall {name:string;args?:Record<string,unknown>;id?:string}
export interface GeminiPart {text?:string;thought?:boolean;thoughtSignature?:string;functionCall?:GeminiFunctionCall}
export interface GeminiContent {role:'user'|'model';parts:Array<GeminiPart|{inlineData:{mimeType:string;data:string}}|{functionResponse:{name:string;id?:string;response:{output?:string;error?:string}}}>}
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const functionName=/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
function ordered(value:unknown):unknown {
  if(Array.isArray(value))return value.map(ordered);
  if(!record(value))return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])]));
}
const identity=(value:unknown)=>verificationDigest(JSON.stringify(ordered(value)));

/** 原生part保持顺序与签名，不拼接签名、不从文字提取工具、不丢弃未知输出种类。 */
export function readGeminiPart(raw:unknown):GeminiPart {
  if(!record(raw)||Object.keys(raw).some(key=>!['text','thought','thoughtSignature','functionCall'].includes(key)))
    throw new Error('GEMINI_OUTPUT_TYPE_UNSUPPORTED: 原生文本适配器收到未支持的part，未静默丢弃');
  if(raw.text!==undefined&&(typeof raw.text!=='string'||raw.text.length>4194304)||raw.thought!==undefined&&typeof raw.thought!=='boolean'
    ||raw.thoughtSignature!==undefined&&(typeof raw.thoughtSignature!=='string'||raw.thoughtSignature.length>262144)
    ||raw.text!==undefined&&raw.functionCall!==undefined
    ||raw.text===undefined&&raw.functionCall===undefined&&raw.thoughtSignature===undefined)
    throw new Error('STREAM_INVALID_EVENT: Gemini part无效');
  if(raw.functionCall!==undefined){
    const call=raw.functionCall;
    if(!record(call)||typeof call.name!=='string'||!functionName.test(call.name)
      ||Object.keys(call).some(key=>!['name','args','id'].includes(key))
      ||call.args!==undefined&&!record(call.args)||call.id!==undefined&&(typeof call.id!=='string'||!call.id||call.id.length>4096))
      throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL','Gemini只接受完整的原生函数名与对象参数，不接受分段参数或服务端自动执行');
    if(JSON.stringify(call.args??{}).length>262144)throw new Error('STREAM_TOOL_CALL_TOO_LARGE');
  }
  return structuredClone(raw) as GeminiPart;
}

function inputParts(content:ChatContent):GeminiContent['parts'] {
  if(typeof content==='string')return [{text:content}];
  return content.map(part=>{
    if(part.type==='text')return {text:part.text};
    if(part.type==='input_audio')throw new Error('AUDIO_REQUIRES_TRANSCRIPTION: Gemini原生文本接线须先通过ASR转写');
    const match=part.image_url.url.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
    if(!match)throw new Error('INVALID_IMAGE_ATTACHMENT');
    return {inlineData:{mimeType:match[1],data:match[2]}};
  });
}

export function geminiMessageHistory(messages:readonly ChatMessage[],target:{providerId:string;model:string}) {
  const system:Array<{text:string}>=[],contents:GeminiContent[]=[];
  for(const message of messages){
    if(message.role==='system'){
      for(const part of inputParts(message.content)){if(!('text' in part)||typeof part.text!=='string')throw new Error('GEMINI_SYSTEM_REQUIRES_TEXT');system.push({text:part.text});}
      continue;
    }
    const replay=matchingReplay(message.reasoningReplay,target,'gemini');
    const parts=replay?.geminiParts?.map(readGeminiPart);
    if(message.role==='assistant'&&parts&&(typeof message.content!=='string'||parts.filter(part=>!part.thought).map(part=>part.text??'').join('')!==message.content))
      throw new Error('GEMINI_TOOL_HISTORY_UNAVAILABLE: 原生内容已改变，不能回传旧签名');
    const exchange=message.toolExchange??[];
    if(exchange.length){
      const calls=parts?.flatMap(part=>part.functionCall?[part.functionCall]:[])??[];
      if(message.role!=='assistant'||!parts||calls.length!==exchange.length||replay?.geminiCallIds?.length!==exchange.length
        ||exchange.some((item,index)=>item.call.id!==replay.geminiCallIds![index]
          ||item.call.name!==calls[index].name||identity(item.call.arguments)!==identity(calls[index].args??{})))
        throw new Error('GEMINI_TOOL_HISTORY_UNAVAILABLE: 缺少同路由的原生part与调用身份，不能丢弃签名或猜测重放；请整理上下文后继续');
      contents.push({role:'model',parts});
      contents.push({role:'user',parts:exchange.map((item,index)=>({functionResponse:{name:calls[index].name,
        ...(calls[index].id?{id:calls[index].id}:{}),response:item.isError?{error:item.content}:{output:item.content}}}))});
    }else{
      if(parts?.some(part=>part.functionCall))throw new Error('GEMINI_TOOL_HISTORY_UNAVAILABLE: 原生调用缺少成对工具结果');
      contents.push({role:message.role==='assistant'?'model':'user',parts:message.role==='assistant'&&parts?.length?parts:inputParts(message.content)});
    }
  }
  return {contents,...(system.length?{systemInstruction:{parts:system}}:{})};
}

export function geminiStreamEndpoint(base:string,model:string):string {
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(model))throw new Error('GEMINI_MODEL_INVALID: 原生模型ID不得包含路径、查询或动作');
  const url=new URL(base);
  if(!url.pathname.endsWith('/models')||url.search||url.hash||url.username||url.password)throw new Error('GEMINI_ENDPOINT_INVALID');
  return base+'/'+encodeURIComponent(model)+':streamGenerateContent?alt=sse';
}

/** 调用ID只用于宿主成对关联；供应商未给ID时不向其历史捏造该字段。 */
export function geminiNativeCall(part:GeminiPart):NativeToolCall|undefined {
  return part.functionCall?{id:part.functionCall.id??crypto.randomUUID(),name:part.functionCall.name,arguments:structuredClone(part.functionCall.args??{})}:undefined;
}
