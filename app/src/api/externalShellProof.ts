import {verificationDigest,verificationIdentity} from './verificationIdentity';
import {sessionWorkspaceKey} from './sessionWorkspace';
import {operationArgumentsDigest} from './externalOperationProof';
import type {ToolCall} from './tools';

export interface ShellRecoveryRule {id:string;workspace:string;cmd:string;args:string[];cwd:string;statusTool:string}
export interface ShellOperationProof {
  kind:'shell-operation-v1';serverId:string;ruleId:string;connectionDigest:string;ruleDigest:string;
  operationId:string;argumentsDigest:string;commandIdentity:string;workspaceDigest:string;
}
const name=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const digest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const safeText=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length<=max&&![...value].some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127);
function workspaceKey(value:unknown):string|undefined {
  if(!safeText(value,2048)||!value.trim()||value!==value.trim()||!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(value)||value.replaceAll('\\','/').split('/').some(part=>part==='.'||part==='..'))return;
  const key=sessionWorkspaceKey(value);return key&&key!=='literal:/'&&!/^windows:[a-z]:\/$/i.test(key)?key:undefined;
}
function argv(value:unknown):value is string[] {return Array.isArray(value)&&value.length<=32&&value.every(item=>safeText(item,2048))&&JSON.stringify(value).length<=64000;}
const cmdFor=(cmd:string,workspace:string)=>sessionWorkspaceKey(workspace)?.startsWith('windows:')?cmd.replaceAll('\\','/').toLowerCase():cmd;
export function parseShellRecoveryRules(raw:unknown):ShellRecoveryRule[] {
  if(!Array.isArray(raw)||raw.length>16)throw new Error('Shell恢复适配器须为最多16项的JSON数组');
  const ids=new Set<string>(),invocations=new Set<string>();
  return raw.map(row=>{
    if(!row||!name(row.id)||!workspaceKey(row.workspace)||!safeText(row.cmd,2048)||!row.cmd.trim()||row.cmd!==row.cmd.trim()||!argv(row.args)||!name(row.statusTool))throw new Error('Shell适配器须有准确的id、绝对项目workspace、cmd、args数组与statusTool');
    const cwd=row.cwd??'.';
    if(!safeText(cwd,512)||!cwd||cwd!==cwd.trim()||cwd.startsWith('/')||cwd.startsWith('\\')||cwd.includes(':')||cwd.replaceAll('\\','/').split('/').some(part=>part==='..'))throw new Error('Shell适配器cwd须为当前项目内的相对目录');
    const identity=verificationIdentity(cmdFor(row.cmd,row.workspace),row.args,cwd,row.workspace);
    if(ids.has(row.id)||invocations.has(identity))throw new Error('Shell适配器id和实际调用不能重复');
    ids.add(row.id);invocations.add(identity);return {id:row.id,workspace:row.workspace,cmd:row.cmd,args:[...row.args],cwd,statusTool:row.statusTool};
  });
}
export function shellCommandIdentity(call:ToolCall,workspace:string):string|undefined {
  if(call.name!=='exec_command'||!workspaceKey(workspace)||!safeText(call.arguments.cmd,2048)||!call.arguments.cmd.trim())return;
  const args=call.arguments.args||[];if(!argv(args)||call.arguments.cwd&&(!safeText(call.arguments.cwd,2048)||call.arguments.cwd!==call.arguments.cwd.trim()))return;
  return verificationIdentity(cmdFor(call.arguments.cmd,workspace),args,call.arguments.cwd||workspace,workspace);
}
export function shellRuleMatches(rule:ShellRecoveryRule,call:ToolCall,workspace:string):boolean {
  return workspaceKey(workspace)===workspaceKey(rule.workspace)&&shellCommandIdentity(call,workspace)===verificationIdentity(cmdFor(rule.cmd,rule.workspace),rule.args,rule.cwd,rule.workspace);
}
export function shellRecoveryRuleDigest(rule:ShellRecoveryRule):string {
  return verificationDigest(JSON.stringify(['shell-recovery-rule-v1',rule.id,workspaceKey(rule.workspace),verificationIdentity(cmdFor(rule.cmd,rule.workspace),rule.args,rule.cwd,rule.workspace),rule.statusTool]));
}
export function shellWorkspaceDigest(workspace:string):string {const key=workspaceKey(workspace);if(!key)throw new Error('Shell恢复缺少准确项目身份');return verificationDigest(key);}
export function shellArgumentsDigest(call:ToolCall,workspace:string):string {
  const identity=shellCommandIdentity(call,workspace);if(!identity)throw new Error('Shell恢复调用身份无效');
  return operationArgumentsDigest(['shell-operation-v1',identity,shellWorkspaceDigest(workspace)]);
}
export function validShellOperationProof(raw:unknown):raw is ShellOperationProof {
  if(!raw||typeof raw!=='object')return false;const value=raw as ShellOperationProof;
  return value.kind==='shell-operation-v1'&&name(value.serverId)&&name(value.ruleId)
    &&[value.connectionDigest,value.ruleDigest,value.argumentsDigest,value.commandIdentity,value.workspaceDigest].every(digest)
    &&typeof value.operationId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.operationId);
}
