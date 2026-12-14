import { invoke } from '@tauri-apps/api/core';

export interface LanguageServerRuntime {
  scope: string;
  servers: Array<{id:string;status:'running'|'stopped'|'crashed';memoryBytes:number|null}>;
}

/** 只查询或重置当前宿主拥有的连接，不根据配置猜测运行状态。 */
export const desktopLspRuntime=(workspacePath:string,serverId?:string)=>
  invoke<LanguageServerRuntime>('lsp_runtime',{workspacePath,serverId:serverId??null});
export type LspRuntimeTransport=typeof desktopLspRuntime;
