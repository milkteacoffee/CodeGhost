import type { ApprovalDecision, ApprovalRequest } from './agentTypes';
import { TASK_BUDGET_APPROVAL_TOOL } from './taskBudgetApproval';

function canApproveAll(request: ApprovalRequest) {
  return !request.mandatory && request.tool.name !== TASK_BUDGET_APPROVAL_TOOL;
}

export function terminalApprovalPrompt(request: ApprovalRequest, invalid: boolean) {
  const allowAll = canApproveAll(request);
  const correction = allowAll ? '请输入 y/n/a。' : request.tool.name === TASK_BUDGET_APPROVAL_TOOL
    ? '请输入 y/n；预算确认不支持全部允许。' : '请输入 y/n。此操作需要单独确认。';
  return { type: 'approval' as const, summary: (invalid ? correction : '') + request.summary,
    tool: request.tool, choices: allowAll ? '[y 允许 / n 拒绝 / a 本轮全部允许] > ' : '[y 允许 / n 拒绝] > ' };
}

/** 宿主仅提供非阻塞轮询；取消期间不再消费下一条终端输入。 */
export async function terminalApproval(
  request: ApprovalRequest,
  options: { poll: () => string | null | undefined; signal: AbortSignal;
    prompt: (request: ApprovalRequest, invalid: boolean) => void },
): Promise<ApprovalDecision> {
  options.signal.throwIfAborted();
  options.prompt(request, false);
  while (true) {
    options.signal.throwIfAborted();
    const line = options.poll();
    if (line != null) {
      const decision = line.trim().toLowerCase();
      if (decision === 'y') return 'approve';
      if (decision === 'n') return 'reject';
      if (decision === 'a' && canApproveAll(request)) return 'approve-all';
      options.prompt(request, true);
    }
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => options.signal.removeEventListener('abort', abort);
      const timer = setTimeout(() => { cleanup(); resolve(); }, 20);
      const abort = () => { clearTimeout(timer); cleanup(); reject(options.signal.reason); };
      options.signal.addEventListener('abort', abort, { once: true });
      if (options.signal.aborted) abort();
    });
  }
}
