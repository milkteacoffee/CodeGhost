import type {ToolDefinition} from './toolSchemas';
import {estimateTextTokens} from './textTokenEstimate';
export type ToolWireProtocol='openai'|'responses'|'anthropic'|'gemini';
function ordered(value:unknown):unknown {
  if(Array.isArray(value))return value.map(ordered);
  if(value===null||typeof value!=='object')return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered((value as Record<string,unknown>)[key])]));
}
/** 仅稳定当前授权目录，不补工具、不修改调用参数或Schema数组顺序。 */
export function stableToolDefinitions(tools:readonly ToolDefinition[]):ToolDefinition[] {
  const names=new Set<string>();
  return [...tools].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(tool=>{
    if(names.has(tool.name))throw new Error('MODEL_DUPLICATE_TOOL_NAME');names.add(tool.name);
    return {...tool,inputSchema:ordered(JSON.parse(JSON.stringify(tool.inputSchema))) as ToolDefinition['inputSchema']};
  });
}
function project(tools:readonly ToolDefinition[],protocol:ToolWireProtocol):Record<string,unknown>[] {
  if(!['openai','responses','anthropic','gemini'].includes(protocol))throw new Error('MODEL_TOOL_PROTOCOL_UNSUPPORTED');
  return tools.map(tool=>protocol==='openai'?{type:'function',function:{name:tool.name,description:tool.description,parameters:tool.inputSchema}}
    :protocol==='responses'?{type:'function',name:tool.name,description:tool.description,parameters:tool.inputSchema}
      :protocol==='gemini'?{name:tool.name,description:tool.description,parametersJsonSchema:tool.inputSchema}
        :{name:tool.name,description:tool.description,input_schema:tool.inputSchema});
}
export function nativeToolDefinitions(tools:readonly ToolDefinition[],protocol:ToolWireProtocol):Record<string,unknown>[] {
  return project(stableToolDefinitions(tools),protocol);
}
/** 字节来自实际协议JSON；Token仍是保守本地估算，不能当作供应商计费。 */
export function nativeToolFootprint(tools:readonly ToolDefinition[],protocol:ToolWireProtocol) {
  const stable=stableToolDefinitions(tools),definitions=project(stable,protocol);
  const framingTokens=tools.length?estimateTextTokens((protocol==='gemini'?'[{"functionDeclarations":[':'[')+','.repeat(tools.length-1)+(protocol==='gemini'?']}]':']')):0;
  const entries=definitions.map((tool,index)=>({name:stable[index].name,tokens:estimateTextTokens(JSON.stringify(tool))}));
  return {entries,framingTokens,bytes:tools.length?new TextEncoder().encode(JSON.stringify(protocol==='gemini'?[{functionDeclarations:definitions}]:definitions)).byteLength:0,
    estimatedTokens:entries.reduce((sum,row)=>sum+row.tokens,framingTokens)};
}
