import { invoke } from '@tauri-apps/api/core';
import { CURRENT_VERSION } from '@generated/version-history';
import { isTauri } from './keyring';

export interface RestorePoint { schemaVersion: number; version: string; sha256: string; bytes: number; createdAt: number }
export interface RecoveryStatus { supported: boolean; reason: string; points: RestorePoint[]; unavailable: number; retention: number; currentSha256: string | null }

/** 恢复目录固定由原生端解析，前端不传入任意磁盘路径或下载地址。 */
export function readRecoveryStatus(): Promise<RecoveryStatus> {
  return isTauri() ? invoke('codeghost_recovery_status') : Promise.resolve({ supported: false,
    reason: '浏览器预览不能创建或回退本机程序。', points: [], unavailable: 0, retention: 2, currentSha256: null });
}
export function createRestorePoint(): Promise<void> {
  return invoke('create_codeghost_restore_point', { currentVersion: CURRENT_VERSION });
}
export function exportRestorePoint(id: string, filePath: string): Promise<void> {
  return invoke('export_codeghost_restore_point', { id, filePath });
}
