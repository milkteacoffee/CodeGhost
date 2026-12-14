import type { ApprovalDecision, ApprovalRequest } from './agentTypes';
import { canGrantIdeSession } from './idePermissions';
import { redactCredentialText } from './credentialRedaction';

export async function requestIdeApproval(request: ApprovalRequest, options: {
  signal: AbortSignal;
  poll: () => string | null | undefined;
  emit: (event: Record<string, unknown>) => void;
  sessionAllowedTools?: Set<string>;
}): Promise<ApprovalDecision> {
  options.signal.throwIfAborted();
  const sessionEligible = canGrantIdeSession(request);
  if (sessionEligible && options.sessionAllowedTools?.has(request.tool.name)) return 'approve';
  const approvalId = crypto.randomUUID();
  options.emit({ type: 'approval', approvalId, summary: redactCredentialText(request.summary),
    tool: request.tool.name, highRisk: request.highRisk, sessionEligible,
    preview: redactCredentialText(JSON.stringify(request.tool.arguments, null, 2)).slice(0, 6000) });
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    options.signal.throwIfAborted();
    const raw = options.poll();
    if (raw) {
      const control: unknown = JSON.parse(raw);
      if (!control || typeof control !== 'object' || Array.isArray(control)) {
        throw new Error('IDE 审批控制格式无效');
      }
      const value = control as Record<string, unknown>;
      if (value.type !== 'approval' || value.approvalId !== approvalId
        || !['approve', 'approve-session', 'reject'].includes(String(value.decision))) {
        throw new Error('IDE 审批身份不匹配，已停止任务');
      }
      if (value.decision === 'approve-session') {
        if (!sessionEligible) throw new Error('该操作不允许会话级授权，已停止任务');
        options.sessionAllowedTools?.add(request.tool.name);
        return 'approve';
      }
      return value.decision === 'approve' ? 'approve' : 'reject';
    }
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(options.signal.reason); };
      const timer = setTimeout(() => { options.signal.removeEventListener('abort', abort); resolve(); }, 20);
      options.signal.addEventListener('abort', abort, { once: true });
      if (options.signal.aborted) { options.signal.removeEventListener('abort', abort); abort(); }
    });
  }
  options.emit({ type: 'notice', kind: 'approval-timeout', message: '审批等待超过 5 分钟，尚未获得授权，已停止等待；该操作未执行。' });
  return 'timeout';
}
