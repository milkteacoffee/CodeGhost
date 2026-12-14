import type { ApprovalRequest } from './agentTypes';
import { callShape, evaluatePolicy, type PermissionPolicy } from './permissionPolicy';
import type { ExecMode } from '../data/types';

export type IdePermissionMode = 'read-only' | 'confirm-changes' | 'safe' | 'ask-all' | 'plan' | 'fullauto';
export const IDE_SESSION_TOOLS = new Set(['write_file', 'replace_text', 'create_dir']);

/** 宿主显式模式决定自主执行；保留审批回调以处理须确认规则和预算。 */
export function ideExecutionMode(mode: IdePermissionMode | undefined, interactive: boolean): ExecMode {
  return mode === 'plan' ? 'plan' : mode === 'fullauto' || !interactive ? 'fullauto' : 'autoedit';
}

export function idePermissionPolicy(base: PermissionPolicy, mode: IdePermissionMode, tools: readonly string[]): PermissionPolicy {
  const ask = mode === 'ask-all' ? [{ tool: '*' }]
    : mode === 'confirm-changes' ? tools.map(tool => ({ tool })) : [];
  return { ...base, ask: [...base.ask, ...ask] };
}

export function ideApprovalRequest(request: ApprovalRequest, base: PermissionPolicy, mode: IdePermissionMode): ApprovalRequest {
  return { ...request, forcePrompt: mode === 'ask-all' || request.forcePrompt === true
    || evaluatePolicy(base, callShape(request.tool.name, request.tool.arguments)).bucket === 'ask'
    || IDE_SESSION_TOOLS.has(request.tool.name) && typeof request.tool.arguments.path === 'string'
      && evaluatePolicy(base, callShape('write_file', { path: request.tool.arguments.path })).bucket === 'ask' };
}

export function canGrantIdeSession(request: ApprovalRequest): boolean {
  const path = typeof request.tool.arguments.path === 'string' ? request.tool.arguments.path.replace(/\\/g, '/') : '';
  return Boolean(path) && !/(?:^|\/)(?:\.git|\.codeghost)(?:\/|$)|(?:^|\/)(?:\.env(?:[./]|$)|AGENTS\.md$|CLAUDE\.md$)/i.test(path)
    && !request.highRisk && !request.forcePrompt && IDE_SESSION_TOOLS.has(request.tool.name);
}
