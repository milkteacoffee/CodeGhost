export interface StorageFailure { code: string; message: string; retryable: boolean }

/** 仅映射固定分类，不把原始路径、正文或凭据拼入界面与日志。 */
export function storageFailure(error: unknown): StorageFailure | undefined {
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/STORAGE_HISTORY_MERGE_CONFLICT/.test(detail)) return { code: 'history_conflict', retryable: false,
    message: '同一会话存在并发修改，当前内容与磁盘原记录均已保留。请先导出恢复副本，任务结束后再重新打开应用。' };
  if (/STORAGE_CONFLICT/.test(detail)) return { code: 'conflict', retryable: true,
    message: '历史已被其他窗口更新，当前内容已保留。重试将先核对版本，仅合并互不冲突的会话。' };
  if (/STORAGE_VALUE_TOO_LARGE/.test(detail)) return { code: 'size', retryable: false,
    message: '待保存内容超过存储安全上限，重复重试不会缩小数据。请先导出恢复副本或诊断日志，原数据仍保留。' };
  if (/disk full|not enough space|磁盘空间|空间不足|os error 112/i.test(detail)) return { code: 'disk_full', retryable: true,
    message: '磁盘空间不足，当前内容尚未落盘。释放空间后重试，原记录仍保留。' };
  if (/STORAGE_FILE_BUSY|os error (32|33)\b|sharing violation|存储正在被其他进程更新/i.test(detail)) return { code: 'busy', retryable: true,
    message: '本地存储持续忙碌，自动保存尚未完成。请保留当前窗口，稍后重试；当前内容仍在窗口中。' };
  if (/STORAGE_REPLACE_DENIED|access.*denied|permission denied|拒绝访问|os error 5\b/i.test(detail)) return { code: 'permission', retryable: true,
    message: '存储目录写入被拒绝。请检查目录权限或安全软件，修复后重试；当前内容已保留。' };
  if (/历史引用|历史快照|历史消息|历史会话/.test(detail)) return { code: 'history_invalid', retryable: false,
    message: '历史快照或分页引用需要恢复，重复提交相同内容无法修复。请导出恢复副本与诊断日志，原记录未覆盖。' };
  return undefined;
}
