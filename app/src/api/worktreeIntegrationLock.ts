import { sessionWorkspaceKey } from './sessionWorkspace';

const queues = new Map<string, Promise<void>>();

/** 仅串行化同项目的回带、集成复验和收尾；候选实现仍由现有 DAG 调度器并行。 */
export async function acquireWorktreeIntegration(workspace: string, signal?: AbortSignal): Promise<() => void> {
  const key = sessionWorkspaceKey(workspace);
  if (!key) throw new Error('集成工作区身份无效');
  const previous = queues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const lock = new Promise<void>(resolve => { release = resolve; });
  const current = previous.then(() => lock);
  queues.set(key, current);
  let released = false;
  const finish = () => {
    if (released) return;
    released = true; release();
    if (queues.get(key) === current) queues.delete(key);
  };
  await previous;
  try { signal?.throwIfAborted(); return finish; }
  catch (error) { finish(); throw error; }
}
