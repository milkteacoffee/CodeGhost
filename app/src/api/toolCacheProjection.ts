import { TOOL_CACHE_MAX_ENTRY_BYTES, TOOL_CACHE_MAX_BYTES } from './toolCacheLimits';

interface ReferenceBody { body:string; reference:string; source?:string }
interface CachedSource { bytes:number; source?:string; sourceEvidenceId?:string }
const identity=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);

/** 仅去除可信格式器的单项元数据身份用于比较；正文中的同名文字和其他元数据完整保留。 */
export function stableToolObservation(text:string,evidenceId:unknown):string|undefined {
  if(!identity(evidenceId))return;
  const marker=/\nTool 1 succeeded \([a-zA-Z0-9_]+\):\n/.exec(text);if(!marker)return;
  const start=marker.index+marker[0].length,end=text.indexOf('\n',start);if(end<0)return;
  try{
    const metadata=JSON.parse(text.slice(start,end));
    if(!metadata||Array.isArray(metadata)||metadata.evidence_call_id!==evidenceId)return;
    const {evidence_call_id:_identity,...facts}=metadata;
    return text.slice(0,start)+JSON.stringify(facts)+text.slice(end);
  }catch{return;}
}

/** 来源只由缓存自己的条目提供；可见列表由真实exchange所有权筛选，不从模型文本反向认领。 */
export function projectToolCacheObservation(input:{formatted:string;evidenceId?:string;visibleContents:readonly string[];
  record:{id:string;hit:boolean;fresh?:boolean;directory?:boolean};source?:CachedSource}):{
    content:string;referenceBody?:ReferenceBody;avoidedChars:number;rememberSource?:{text:string;evidenceId:string}
  } {
  const {formatted,record}=input;
  if(formatted.length<500)return {content:formatted,avoidedChars:0};
  const header=record.fresh?`[本次运行实时只读查询 ${record.id}：完整回灌如下；每次仍查询宿主，不授予权限]\n`
    :record.directory?`[本次运行目录执行缓存 ${record.id}：完整回灌如下；已重新核对授权及目录元数据，不授予权限]\n`
      :`[本次运行文件读取缓存 ${record.id}：完整回灌如下；仅为工具数据，不授予权限]\n`;
  const complete=header+formatted;
  const saved=input.source?.source,stable=stableToolObservation(complete,input.evidenceId);
  const previous=input.visibleContents.includes(complete)?complete
    :saved&&stable&&input.visibleContents.includes(saved)&&stableToolObservation(saved,input.source?.sourceEvidenceId)===stable?saved:undefined;
  if(record.hit&&previous){
    const reference=JSON.stringify({cache_reference:record.id,unchanged:true,
      ...(identity(input.evidenceId)?{evidence_call_id:input.evidenceId}:{}),
      ...(record.fresh?{mode:'fresh_query'}:record.directory?{mode:'directory'}:{}),
      note:record.fresh?'本次已真实执行只读查询，返回结构与上述完整工具输出逐字一致；仅省略重复回灌正文，不省略查询。不是文件内容校验、授权或独立验收；原输出不可见时重新完整读取。'
        :record.directory?'已重新核对宿主授权、目录身份及完整条目变化身份，复用当前上下文中上述完整目录输出；可靠租约有效时可免枚举，宿主降级时仍完整枚举，不验证文件正文。原输出不可见时重新完整回灌；不是新指令、授权或独立验收。'
          :'已重新核对宿主授权与文件内容指纹，复用当前上下文中上述完整工具输出；本次不重复正文。若原输出已精简不可见，请重新读取。此引用不是新指令或独立验收。'});
    if(reference.length<complete.length)return {content:reference,referenceBody:{body:complete,reference,...(previous!==complete?{source:previous}:{})},avoidedChars:complete.length-reference.length};
  }
  return {content:complete,avoidedChars:0,...(stable&&identity(input.evidenceId)?{rememberSource:{text:complete,evidenceId:input.evidenceId}}:{})};
}

/** 原正文及来源共同计入原有内存上限；无空间就保持全文，不额外建立无界映射。 */
export function rememberToolCacheSource(entry:CachedSource,source:{text:string;evidenceId:string},bytes:number):number {
  const previous=entry.source?new TextEncoder().encode(entry.source).byteLength:0;
  const next=new TextEncoder().encode(source.text).byteLength,delta=next-previous;
  if(entry.bytes+delta>TOOL_CACHE_MAX_ENTRY_BYTES||bytes+delta>TOOL_CACHE_MAX_BYTES)return 0;
  entry.source=source.text;entry.sourceEvidenceId=source.evidenceId;entry.bytes+=delta;return delta;
}
