import { invoke } from '@tauri-apps/api/core';
import { abortable } from './requestDeadline';
import { shellWorkspaceDigest } from './externalShellProof';

export interface ContainerOperationProof { kind:'container-operation-v1'; operationId:string; workspaceDigest:string }
export type ContainerOperationState='confirmed'|'failed'|'not-started'|'unknown';
export function validContainerProof(raw:unknown):raw is ContainerOperationProof {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return false;
  const value=raw as ContainerOperationProof;
  return value.kind==='container-operation-v1'&&typeof value.operationId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.operationId)
    &&typeof value.workspaceDigest==='string'&&/^[a-f0-9]{64}$/.test(value.workspaceDigest);
}
export function containerOperationProof(operationId:string,workspace:string):ContainerOperationProof {
  const proof:ContainerOperationProof={kind:'container-operation-v1',operationId,workspaceDigest:shellWorkspaceDigest(workspace)};
  if(!validContainerProof(proof))throw new Error('容器操作恢复身份无效');return proof;
}
/** 只读宿主核对：不执行旧Shell、不清验证债务、不把已退出当作远端发布完成。 */
export async function inspectContainerOperation(proof:ContainerOperationProof,workspace:string,signal?:AbortSignal,
  inspect=(args:Record<string,string>)=>invoke<unknown>('inspect_container_operation',args)):Promise<ContainerOperationState> {
  if(!validContainerProof(proof)||shellWorkspaceDigest(workspace)!==proof.workspaceDigest)return 'unknown';
  signal?.throwIfAborted();
  try {
    const raw=await abortable(inspect({workspacePath:workspace,operationId:proof.operationId}),signal);
    signal?.throwIfAborted();
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return 'unknown';
    const value=raw as {operationId?:unknown;state?:unknown;exitCode?:unknown};
    if(value.operationId!==proof.operationId)return 'unknown';
    if(value.state==='not-started'&&(value.exitCode===null||value.exitCode===undefined))return 'not-started';
    if(value.state!=='exited'||!Number.isInteger(value.exitCode)||Number(value.exitCode)<-2147483648||Number(value.exitCode)>2147483647)return 'unknown';
    return value.exitCode===0?'confirmed':'failed';
  }catch{signal?.throwIfAborted();return 'unknown';}
}
