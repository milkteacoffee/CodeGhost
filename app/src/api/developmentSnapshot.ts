import type { ExecMode } from '../data/types';

/** 仅内存保存当前可见输入区状态，不含消息、凭据或请求正文。 */
export interface DevelopmentSnapshot {
  mode: ExecMode;
  workspacePath: string;
  agentId: string;
  pendingCount: number;
  lastRequest?: { tools: string[]; providerId: string; model: string };
}
let visible: DevelopmentSnapshot | undefined;
export function setDevelopmentSnapshot(snapshot: DevelopmentSnapshot) { visible = snapshot; }
export function getDevelopmentSnapshot() { return visible; }
