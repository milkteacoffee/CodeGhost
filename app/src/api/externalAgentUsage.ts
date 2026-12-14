import type { ExternalAgentKind, ExternalAgentRun } from './externalAgents';
import { nativeUsage, nativeUsageObservation } from './externalNativeUsage';

export interface ExternalUsageObservation {
  kind: ExternalAgentKind;
  source: 'cli-structured-output' | 'cli-structured-stream';
  scope: 'retained-output' | 'native-stdout';
  samples: number;
  inputTokens: number;
  readTokens?: number;
  writeTokens?: number;
  outputTokens?: number;
  partial: boolean;
  persisted?: boolean;
  invalidEvents?: number;
  omittedLines?: number;
  streamLimited?: boolean;
}
const object = (raw:unknown):Record<string,unknown> => raw!==null&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:{};
const count = (raw:unknown):raw is number => typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=0;

/** 各CLI终止事件的官方字段合同；普通文字、嵌套工具输出与未核型号不猜用量。 */
function sample(kind:ExternalAgentKind,event:Record<string,unknown>) {
  const usage=object(kind==='gemini'?event.stats:event.usage);
  if(kind==='codex'&&event.type!=='turn.completed'||kind!=='codex'&&event.type!=='result'||kind==='kimi')return;
  if(kind==='gemini'&&!['success','error'].includes(String(event.status)))return;
  if((kind==='claude'||kind==='qwen')&&(typeof event.is_error!=='boolean'||typeof event.session_id!=='string'))return;
  let input=usage.input_tokens;
  const read=kind==='codex'?usage.cached_input_tokens:kind==='gemini'?usage.cached:usage.cache_read_input_tokens;
  const write=kind==='codex'?usage.cache_write_input_tokens:usage.cache_creation_input_tokens;
  const output=usage.output_tokens;
  if(!count(input)||[read,write,output].some(value=>value!==undefined&&!count(value)))return;
  // Claude的input_tokens不含读写缓存；Qwen和Codex/Gemini的输入计数已经包含缓存。
  if(kind==='claude')input+=(read as number|undefined??0)+(write as number|undefined??0);
  if(!count(input)||(read as number|undefined??0)+(write as number|undefined??0)>input)return;
  return {input,read:read as number|undefined,write:write as number|undefined,output:output as number|undefined};
}

/** 每次重算当前快照，不将轮询次数加到Token；输出省略时明确限定统计范围。 */
export function externalAgentUsage(kind:ExternalAgentKind,run:ExternalAgentRun):ExternalUsageObservation|undefined {
  if (!run.probe && run.usage !== undefined && run.usage !== null) {
    const row = nativeUsage(run.usage);
    return row && row.kind === kind && row.runId === run.runId ? nativeUsageObservation(row, run.usagePersisted === true) : undefined;
  }
  if(run.probe||kind==='zcode'||kind==='copilot'||typeof run.snapshot.stdout!=='string')return;
  const text=run.snapshot.stdout.slice(-16000),seen=new Set<string>();
  const rows:NonNullable<ReturnType<typeof sample>>[]=[];
  let malformed=false;
  for(const line of text.split('\n').slice(0,512)){
    if(!line.trim().startsWith('{'))continue;
    let event:Record<string,unknown>;
    try{event=object(JSON.parse(line));}catch{malformed=true;continue;}
    const value=sample(kind,event);
    if(!value){if(event.type==='turn.completed'||event.type==='result')malformed=true;continue;}
    // 只有CLI提供事件身份时才按身份去重；相同Token数不代表相同请求。
    const identity=typeof event.uuid==='string'?event.uuid:undefined;
    if(identity&&seen.has(identity))continue;
    if(identity)seen.add(identity);
    rows.push(value);
  }
  if(!rows.length)return;
  const sum=(key:keyof typeof rows[number])=>rows.every(row=>row[key]!==undefined)
    ? rows.reduce((total,row)=>total+row[key]!,0):undefined;
  const input=sum('input')!,read=sum('read'),write=sum('write'),output=sum('output');
  if(![input,read,write,output].every(value=>value===undefined||count(value)))return;
  return {kind,source:'cli-structured-output',scope:'retained-output',samples:rows.length,inputTokens:input,
    ...(read!==undefined?{readTokens:read}:{}),...(write!==undefined?{writeTokens:write}:{}),...(output!==undefined?{outputTokens:output}:{}),
    partial:run.snapshot.running||run.outputOmitted!==false||run.snapshot.stdout.length>16000||malformed||text.split('\n').length>512};
}

interface ExternalUsageRow {runId:string;observation:ExternalUsageObservation;startedAt?:number}
let snapshot:{runs:readonly ExternalUsageRow[];omitted:number;unreported:number;historyStatus:'unread'|'loaded'|'error'}=Object.freeze({runs:Object.freeze([]),omitted:0,unreported:0,historyStatus:'unread'});
const listeners=new Set<()=>void>();
export const externalUsageRuns={
  subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
  getSnapshot:()=>snapshot,
};
export function observeExternalAgentUsage(kind:ExternalAgentKind,run:ExternalAgentRun):void {
  const observation=externalAgentUsage(kind,run);if(!observation)return;
  const rows=snapshot.runs.filter(row=>row.runId!==run.runId);
  const native = nativeUsage(run.usage);
  rows.push({runId:run.runId,observation,...(native?{startedAt:native.startedAt}:{})});
  snapshot=Object.freeze({...snapshot,runs:Object.freeze(rows.slice(-32)),omitted:snapshot.omitted+Math.max(0,rows.length-32)});
  for(const listener of listeners){try{listener();}catch{/* 观察不干扰CLI控制。 */}}
}

export function restoreExternalUsageHistory(raw: unknown): void {
  const history = raw as { version?: number; runs?: unknown[]; omitted?: number };
  if (!history || history.version !== 1 || !Array.isArray(history.runs) || history.runs.length > 32 || !count(history.omitted)) throw new Error('CLI用量历史不可读，原记录保留');
  const values = history.runs.map(nativeUsage);
  if (values.some(row => !row) || new Set(values.map(row => row!.runId)).size !== values.length) throw new Error('CLI用量历史身份无效，原记录保留');
  const merged = new Map<string, ExternalUsageRow>(); let unreported = 0;
  for (const row of values) { const observation = nativeUsageObservation(row!, true);
    if (observation) merged.set(row!.runId, { runId: row!.runId, observation, startedAt:row!.startedAt }); else unreported++;
  }
  const order = (a:{startedAt?:number;runId:string},b:{startedAt?:number;runId:string}) =>
    (a.startedAt??0)-(b.startedAt??0) || (a.runId<b.runId?-1:a.runId>b.runId?1:0);
  const oldest = values.length===32 ? values.reduce((a,b)=>order(a!,b!)<0?a:b) : undefined;
  const savedIds = new Set(values.map(row=>row!.runId));
  for (const row of snapshot.runs) {
    if (!savedIds.has(row.runId) && oldest && row.startedAt!==undefined && order(row,oldest)<0) continue;
    const saved = merged.get(row.runId);
    if (!saved || row.observation.samples > saved.observation.samples || row.observation.inputTokens > saved.observation.inputTokens
      || (row.observation.invalidEvents??0)>(saved.observation.invalidEvents??0) || (row.observation.omittedLines??0)>(saved.observation.omittedLines??0)
      || row.observation.streamLimited===true&&saved.observation.streamLimited!==true) merged.set(row.runId, row);
  }
  const rows = [...merged.values()].sort(order);
  snapshot = Object.freeze({ runs: Object.freeze(rows.slice(-32)), omitted: history.omitted! + Math.max(0, rows.length - 32), unreported, historyStatus: 'loaded' });
  for (const listener of listeners) { try { listener(); } catch { /* 观察不影响执行。 */ } }
}
let loading: Promise<void> | undefined;
export function loadExternalUsageHistory(): Promise<void> {
  loading ??= import('./externalAgents').then(module => module.externalAgentRequest({ command: 'usageHistory' }, ''))
    .then(restoreExternalUsageHistory).catch(() => {
      snapshot = Object.freeze({ ...snapshot, historyStatus: 'error' });
      for (const listener of listeners) { try { listener(); } catch { /* 观察不影响执行。 */ } }
    }).finally(() => { loading = undefined; });
  return loading;
}
