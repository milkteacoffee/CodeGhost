export interface SubAgentExecutionLimits { maximumMs: number; maximumCommits: number }
interface Inspection { commits: number; elapsedMs: number }

/** 检查实际提交与累计墙钟时间；取消只请求停止，调用方仍须等待执行器收尾。 */
export async function watchSubAgentBudget(limits: SubAgentExecutionLimits, inspect: () => Promise<Inspection>, parent?: AbortSignal) {
  if (!Number.isInteger(limits.maximumMs) || limits.maximumMs < 1 || limits.maximumMs > 3600000
    || !Number.isInteger(limits.maximumCommits) || limits.maximumCommits < 1 || limits.maximumCommits > 20) throw new Error('子任务执行预算无效');
  const controller = new AbortController();
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener('abort', cancel, { once: true });
  if (parent?.aborted) cancel();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking: Promise<void> | undefined;
  const check = async () => {
    if (stopped || controller.signal.aborted) return;
    try {
      const current = await inspect();
      if (!Number.isSafeInteger(current.commits) || current.commits < 0 || !Number.isSafeInteger(current.elapsedMs) || current.elapsedMs < 0) {
        throw new Error('子任务预算观察缺少可信计数');
      }
      if (current.commits > limits.maximumCommits || current.elapsedMs >= limits.maximumMs) {
        throw new Error('SUBAGENT_BUDGET_EXCEEDED: 子任务达到提交或累计时间上限');
      }
    } catch (error) { controller.abort(error); }
  };
  const poll = async () => {
    await check();
    if (!stopped && !controller.signal.aborted) timer = setTimeout(() => { checking = poll(); }, 1000);
  };
  checking = poll();
  await checking;
  return { signal: controller.signal,
    async verify() { await checking; await check(); controller.signal.throwIfAborted(); },
    async stopInspection() { stopped = true; clearTimeout(timer); await checking; },
    async finish() {
      stopped = true; clearTimeout(timer); parent?.removeEventListener('abort', cancel); await checking;
    } };
}
