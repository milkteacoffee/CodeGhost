import {getAgentSettings,type McpServerConfig} from './agentSettings';
import {codeModeTrustIdentity,trustedCodeModeTool} from './mcpCodeMode';
import {callMcpTool} from './mcp';
import {getStopUnconfirmed} from './executionFailure';
import {parseShellRecoveryRules,shellRuleMatches,shellCommandIdentity,shellWorkspaceDigest,shellArgumentsDigest,shellRecoveryRuleDigest,validShellOperationProof,type ShellOperationProof} from './externalShellProof';
import type {ToolCall} from './tools';
type ShellServer=McpServerConfig;
/** 已声明的发布调用属于逐次审批；连接停用不将已知写调用变成普通命令。 */
export function shellOperationApprovalReason(call:ToolCall,workspace:string|undefined,servers:readonly ShellServer[]=getAgentSettings().mcpServers):string|undefined {
  if(call.name!=='exec_command'||!workspace)return;
  for(const server of servers){if(server.shellRecovery===undefined)continue;
    try{if(parseShellRecoveryRules(server.shellRecovery).some(rule=>shellRuleMatches(rule,call,workspace)))return '执行已配置的Shell外部发布；须对本次实际命令逐次确认';}catch{/* 无效配置在写前准备中明确拒绝。 */}}
}
export function prepareShellOperation(call:ToolCall,workspace:string|undefined,servers:readonly ShellServer[]=getAgentSettings().mcpServers):{
  proof:ShellOperationProof;environment:Record<string,string>;
}|undefined {
  if(call.name!=='exec_command'||!workspace)return;
  const matches=servers.flatMap(server=>server.shellRecovery===undefined?[]:parseShellRecoveryRules(server.shellRecovery).filter(rule=>shellRuleMatches(rule,call,workspace)).map(rule=>({server,rule})));
  if(!matches.length)return;if(matches.length!==1)throw new Error('同一Shell调用匹配多个恢复适配器，已阻止执行');
  const {server,rule}=matches[0],connectionDigest=codeModeTrustIdentity(server);
  if(!server.enabled||server.shellRecoveryTrustDigest!==connectionDigest||!trustedCodeModeTool(server,server.id+'/'+rule.statusTool))throw new Error('Shell恢复信任已失效；请确认连接及可信只读状态工具后重新保存适配器');
  if(call.arguments.verification===true||['env','operation_id','arguments_digest'].some(key=>Object.hasOwn(call.arguments,key)))throw new Error('Shell发布恢复不用于验证命令；操作ID、摘要和环境由宿主填写');
  const proof:ShellOperationProof={kind:'shell-operation-v1',serverId:server.id,ruleId:rule.id,connectionDigest,ruleDigest:shellRecoveryRuleDigest(rule),
    operationId:crypto.randomUUID(),argumentsDigest:shellArgumentsDigest(call,workspace),commandIdentity:shellCommandIdentity(call,workspace)!,workspaceDigest:shellWorkspaceDigest(workspace)};
  return {proof,environment:{CODEGHOST_OPERATION_ID:proof.operationId,CODEGHOST_ARGUMENTS_DIGEST:proof.argumentsDigest}};
}
/** 只接受已确认只读服务的精确状态；不执行原Shell，不把回显或普通成功文字当证明。 */
export async function inspectShellOperation(proof:ShellOperationProof,context:{workspace:string;signal?:AbortSignal;servers?:readonly ShellServer[];
  allowed:(serverId:string,statusTool:string,args:Record<string,string>)=>boolean;call?:typeof callMcpTool}):Promise<boolean> {
  if(!validShellOperationProof(proof))throw new Error('Shell操作核对证据无效');context.signal?.throwIfAborted();
  if(shellWorkspaceDigest(context.workspace)!==proof.workspaceDigest)return false;
  const server=(context.servers??getAgentSettings().mcpServers).find(item=>item.id===proof.serverId);
  if(!server?.enabled||codeModeTrustIdentity(server)!==proof.connectionDigest||server.shellRecoveryTrustDigest!==proof.connectionDigest)return false;
  let rule;try{rule=parseShellRecoveryRules(server.shellRecovery??[]).find(item=>item.id===proof.ruleId);}catch{return false;}
  const args={operation_id:proof.operationId,arguments_digest:proof.argumentsDigest};
  if(!rule||shellRecoveryRuleDigest(rule)!==proof.ruleDigest||shellWorkspaceDigest(rule.workspace)!==proof.workspaceDigest
    ||!trustedCodeModeTool(server,server.id+'/'+rule.statusTool)||!context.allowed(server.id,rule.statusTool,args))return false;
  try{const value=await(context.call??callMcpTool)(server.id,rule.statusTool,args,context.signal);context.signal?.throwIfAborted();
    if(!value||typeof value!=='object')return false;
    const result=value as {isError?:unknown;content?:Array<{type?:unknown;text?:unknown}>};
    if(result.isError===true||!Array.isArray(result.content)||result.content.length!==1)return false;
    const block=result.content[0];if(block.type!=='text'||typeof block.text!=='string'||block.text.length>64000)return false;
    const status=JSON.parse(block.text);return !!status&&status.operation_id===proof.operationId&&status.arguments_digest===proof.argumentsDigest&&status.state==='completed';
  }catch(error){if(getStopUnconfirmed(error))throw error;context.signal?.throwIfAborted();return false;}
}
