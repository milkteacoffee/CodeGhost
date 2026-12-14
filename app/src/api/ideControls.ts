import type { PlanDecision, PlanDraft } from './agentTypes';
import { redactCredentialText } from './credentialRedaction';

/** 同一输入通道分流审批、计划与追加要求，避免互相消费或跨轮串消息。 */
export function createIdeControls(options: { signal: AbortSignal; poll: () => string | null | undefined;
  emit: (event: Record<string, unknown>) => void }) {
  const approvals: string[] = [];
  const steering: string[] = [];
  const plans: Array<{ planId: string; decision: string; note?: string }> = [];
  function pump() {
    options.signal.throwIfAborted();
    for (let count = 0; count < 32; count++) {
      const raw = options.poll(); if (!raw) break;
      const item = JSON.parse(raw);
      if (item.type === 'steer') {
        if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > 4000 || steering.length >= 8) throw new Error('追加要求超过限制');
        steering.push(item.text); options.emit({ type: 'notice', kind: 'steering', message: '已接收追加要求', text: redactCredentialText(item.text) });
      } else if (item.type === 'approval' && approvals.length < 8) approvals.push(raw);
      else if (item.type === 'plan' && plans.length < 8) plans.push(item);
      else throw new Error('IDE控制消息格式无效');
    }
  }
  return {
    approval() { pump(); return approvals.shift(); },
    steering() { pump(); return steering.splice(0); },
    async plan(draft: PlanDraft): Promise<PlanDecision> {
      const planId = crypto.randomUUID();
      options.emit({ type: 'notice', kind: 'plan-review', planId, summary: redactCredentialText(draft.summary).slice(0, 12000),
        steps: draft.steps.slice(0, 100).map(step => redactCredentialText(step).slice(0, 2000)) });
      const deadline = Date.now() + 30 * 60_000;
      while (Date.now() < deadline) {
        pump();
        const decision = plans.shift();
        if (decision) {
          if (decision.planId !== planId || !['approve', 'reject'].includes(decision.decision)) throw new Error('计划审批已失效');
          return decision.decision === 'approve' ? { kind: 'approve' } : { kind: 'reject', note: decision.note?.slice(0, 4000) };
        }
        await new Promise<void>((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(options.signal.reason); };
          const timer = setTimeout(() => { options.signal.removeEventListener('abort', abort); resolve(); }, 25);
          options.signal.addEventListener('abort', abort, { once: true });
          if (options.signal.aborted) { options.signal.removeEventListener('abort', abort); abort(); }
        });
      }
      return { kind: 'reject', note: '计划确认已超时' };
    },
  };
}
