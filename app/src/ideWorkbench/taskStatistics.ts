import type { ExecutionEvent } from './protocol';

export interface FileStatistics { files: number; additions: number; deletions: number; exact: boolean }

/** 只接受实际回执中的非负计数，未知数据不冒充零或示例统计。 */
export function fileStatistics(event: ExecutionEvent): FileStatistics | undefined {
  if (event.type !== 'notice' || event.kind !== 'file-stats'
    || ![event.files, event.additions, event.deletions].every(value => Number.isSafeInteger(value) && value! >= 0)
    || typeof event.exact !== 'boolean') return;
  return { files: event.files!, additions: event.additions!, deletions: event.deletions!, exact: event.exact };
}
