import { abortable, createRequestDeadline } from './requestDeadline';

export const LOCAL_READ_TIMEOUT_MS = 30_000;
export const LOCAL_READ_CONCURRENCY = 4;
export const LOCAL_READ_QUEUE_LIMIT = 16;

const LOCAL_READ_TOOLS = new Set(['read_file', 'read_files', 'list_dir', 'list_project_files',
  'search_files', 'search_content', 'read_tool_output', 'search_history', 'read_history', 'list_project_facts']);

export function isControlledLocalRead(name: string): boolean { return LOCAL_READ_TOOLS.has(name); }

export class LocalReadWaitError extends Error {
  constructor(kind: 'timeout' | 'busy', timeoutMs: number) {
    super(kind === 'timeout'
      ? `LOCAL_READ_TIMEOUT: 本地只读工具等待超过${timeoutMs / 1000}秒，未收到完整结果；本次不采信迟到结果，不代表文件不存在或已读完。底层只读任务可能仍在结束中，请缩小范围后重试，不要立即重复调用。`
      : 'LOCAL_READ_BUSY: 之前的本地读取尚未返回，等待队列已满；本次未发起新读取。请停止当前任务并等待原读取结束后再试，不要立即重复调用。');
    this.name = 'LocalReadWaitError';
  }
}

interface ReadControlOptions { timeoutMs?: number; maxPending?: number; maxQueued?: number }
interface QueuedRead { start: () => void; cancel: () => void }

class LocalReadController {
  private pending = 0;
  private queue = new Set<QueuedRead>();
  private timeoutMs: number;
  private maxPending: number;
  private maxQueued: number;
  constructor(options: ReadControlOptions) {
    this.timeoutMs = options.timeoutMs ?? LOCAL_READ_TIMEOUT_MS;
    this.maxPending = options.maxPending ?? LOCAL_READ_CONCURRENCY;
    this.maxQueued = options.maxQueued ?? LOCAL_READ_QUEUE_LIMIT;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1
      || !Number.isSafeInteger(this.maxPending) || this.maxPending < 1
      || !Number.isSafeInteger(this.maxQueued) || this.maxQueued < 0) {
      throw new Error('本地读取等待边界必须为有效整数，时限和并发数必须大于零。');
    }
  }
  getSnapshot(): { pending: number; queued: number } { return { pending: this.pending, queued: this.queue.size }; }
  async run<Result>(operation: (signal: AbortSignal) => Promise<Result>, parent?: AbortSignal): Promise<Result> {
    parent?.throwIfAborted();
    const deadline = createRequestDeadline(this.timeoutMs, parent, new LocalReadWaitError('timeout', this.timeoutMs));
    try { return await abortable(this.enqueue(operation, deadline.signal), deadline.signal); }
    finally { deadline.dispose(); }
  }
  private enqueue<Result>(operation: (signal: AbortSignal) => Promise<Result>, signal: AbortSignal): Promise<Result> {
    return new Promise((resolve, reject) => {
      const entry: QueuedRead = {
        start: () => {
          signal.removeEventListener('abort', entry.cancel);
          if (signal.aborted) { reject(signal.reason); return; }
          this.pending++;
          Promise.resolve().then(() => { signal.throwIfAborted(); return operation(signal); }).then(
            value => { this.release(); resolve(value); },
            error => { this.release(); reject(error); });
        },
        cancel: () => {
          if (this.queue.delete(entry)) reject(signal.reason);
          signal.removeEventListener('abort', entry.cancel);
        },
      };
      if (this.pending < this.maxPending) entry.start();
      else if (this.queue.size >= this.maxQueued) reject(new LocalReadWaitError('busy', this.timeoutMs));
      else {
        this.queue.add(entry);
        signal.addEventListener('abort', entry.cancel, { once: true });
        if (signal.aborted) entry.cancel();
      }
    });
  }
  private release(): void {
    this.pending--;
    while (this.pending < this.maxPending && this.queue.size) {
      const entry = this.queue.values().next().value!;
      this.queue.delete(entry);
      entry.start();
    }
  }
}

export function createLocalReadController(options: ReadControlOptions = {}) { return new LocalReadController(options); }
export const localReadController = createLocalReadController();
