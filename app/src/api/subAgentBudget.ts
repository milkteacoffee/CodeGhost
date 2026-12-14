export const MAX_SUB_AGENT_DEPTH = 2;
export const MAX_SUB_AGENT_TOTAL = 12;
export const MAX_SUB_AGENT_WRITERS = 8;
export const MAX_SUB_AGENT_REQUESTS = 96;

export interface SubAgentBudget {
  active: number;
  writers: number;
  requests: number;
  maximumRequests: number;
  integrationFailure?: string;
}

export function newSubAgentBudget(parentRounds = 8): SubAgentBudget {
  const rounds = Number.isFinite(parentRounds) ? Math.max(1, Math.floor(parentRounds)) : 8;
  return { active: 0, writers: 0, requests: 0, maximumRequests: Math.min(MAX_SUB_AGENT_REQUESTS, rounds * 12) };
}

export function subAgentDepth(value?: number): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || value < 0 || value > MAX_SUB_AGENT_DEPTH) throw new Error('子任务深度必须为0–2');
  return value;
}

export function subAgentRoundLimit(depth: number, parentRounds = 8): number {
  const normalized = subAgentDepth(depth);
  const parent = Number.isFinite(parentRounds) ? Math.max(1, Math.floor(parentRounds)) : 8;
  return normalized === 0 ? parent : Math.min(normalized === 1 ? 8 : 4, parent);
}

export function takeSubAgentSlot(budget: SubAgentBudget, write: boolean): () => void {
  if (budget.active >= MAX_SUB_AGENT_TOTAL || (write && budget.writers >= MAX_SUB_AGENT_WRITERS)) {
    throw new Error('整棵子任务树已达到并发预算；不排队等待祖先造成死锁');
  }
  budget.active++;
  if (write) budget.writers++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    budget.active--;
    if (write) budget.writers--;
  };
}

export function takeSubAgentRequest(budget: SubAgentBudget): void {
  if (budget.requests >= budget.maximumRequests) throw new Error('整棵子任务树请求预算已耗尽');
  budget.requests++;
}
