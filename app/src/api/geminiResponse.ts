import type {NativeToolCall} from './chat';
import type {ReasoningReplay} from './reasoningReplay';
import {assertNativeToolCalls} from './toolCallContract';
import {geminiNativeCall,readGeminiPart,type GeminiPart} from './geminiWire';
import {createTokenUsageTracker} from './tokenUsage';

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const MAX_TEXT=4194304,MAX_ARGUMENTS=1048576,MAX_SIGNATURES=1048576,MAX_PARTS=4096;
export function createGeminiResponse(input:{providerId:string;model:string;tools:number;probeOneToken?:boolean;
  onDelta:(text:string)=>void;onThinking?:(text:string)=>void;usage?:ReturnType<typeof createTokenUsageTracker>}) {
  const usage=input.usage??createTokenUsageTracker('gemini'),parts:GeminiPart[]=[],calls:NativeToolCall[]=[],ids=new Set<string>();
  let text='',thinking='',finish='',argumentsChars=0,signatureChars=0;
  return {usage,
    observe(raw:unknown){
      if(!object(raw))throw new Error('STREAM_INVALID_EVENT: Gemini响应须为对象');
      if(raw.usageMetadata!==undefined)usage.read(raw.usageMetadata);
      if(raw.error)throw new Error('STREAM_PROVIDER_ERROR: Gemini原生响应报告错误');
      if(raw.promptFeedback!==undefined){
        if(!object(raw.promptFeedback))throw new Error('STREAM_INVALID_EVENT');
        if(raw.promptFeedback.blockReason&&raw.promptFeedback.blockReason!=='BLOCKED_REASON_UNSPECIFIED')throw new Error('STREAM_PROVIDER_BLOCKED: Gemini拒绝当前输入');
      }
      if(raw.candidates===undefined)return;
      if(!Array.isArray(raw.candidates)||raw.candidates.length>1)throw new Error('STREAM_INVALID_EVENT: Gemini只接收单候选');
      const candidate=raw.candidates[0];if(candidate===undefined)return;
      if(!object(candidate)||candidate.index!==undefined&&candidate.index!==0)throw new Error('STREAM_INVALID_EVENT: Gemini候选身份无效');
      if(candidate.content!==undefined){
        if(!object(candidate.content)||candidate.content.role!==undefined&&candidate.content.role!=='model'||!Array.isArray(candidate.content.parts))throw new Error('STREAM_INVALID_EVENT: Gemini候选内容无效');
        if(finish&&candidate.content.parts.length)throw new Error('STREAM_OUTPUT_AFTER_FINISH');
        for(const rawPart of candidate.content.parts){
          if(parts.length>=MAX_PARTS)throw new Error('STREAM_RESPONSE_TOO_LARGE: 原生part超过4096项，未静默截断');
          const part=readGeminiPart(rawPart);signatureChars+=part.thoughtSignature?.length??0;
          if(signatureChars>MAX_SIGNATURES)throw new Error('STREAM_RESPONSE_TOO_LARGE: 签名超过1048576字符');
          const call=geminiNativeCall(part);
          if(call){
            argumentsChars+=JSON.stringify(call.arguments).length;
            if(calls.length>=64||argumentsChars>MAX_ARGUMENTS)throw new Error('STREAM_TOOL_CALL_TOO_LARGE');
            if(ids.has(call.id))throw new Error('STREAM_INVALID_TOOL_CALL: Gemini调用ID重复');
            ids.add(call.id);calls.push(call);
          }
          if(part.text!==undefined){
            if(part.thought){if(thinking.length+part.text.length>MAX_TEXT)throw new Error('STREAM_RESPONSE_TOO_LARGE');thinking+=part.text;input.onThinking?.(thinking);}
            else{if(text.length+part.text.length>MAX_TEXT)throw new Error('STREAM_RESPONSE_TOO_LARGE');text+=part.text;input.onDelta(text);}
          }
          parts.push(part);
        }
      }
      if(candidate.finishReason!==undefined){
        if(typeof candidate.finishReason!=='string'||!candidate.finishReason)throw new Error('STREAM_INVALID_EVENT');
        if(finish&&finish!==candidate.finishReason)throw new Error('STREAM_INVALID_EVENT: Gemini结束原因冲突');
        finish=candidate.finishReason;
        if(finish!=='STOP'&&!(input.probeOneToken&&finish==='MAX_TOKENS'))throw new Error('STREAM_OUTPUT_INCOMPLETE: Gemini结束原因 '+finish);
      }
    },
    finish(){
      if(!finish)throw new Error('STREAM_INCOMPLETE: Gemini缺少明确结束回执');
      if(!text&&!calls.length&&!input.probeOneToken)throw new Error('STREAM_EMPTY_RESPONSE');
      assertNativeToolCalls(text,calls.length,input.tools);usage.finish();
      const replay:ReasoningReplay={providerId:input.providerId,model:input.model,protocol:'gemini',
        geminiParts:structuredClone(parts),geminiCallIds:calls.map(call=>call.id)};
      return {text,thinking,usage:{...usage.usage},toolCalls:structuredClone(calls),reasoningReplay:replay};
    },
  };
}
