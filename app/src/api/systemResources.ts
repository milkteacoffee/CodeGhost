import { persistentStorage } from './persistentKv';
import { invoke } from '@tauri-apps/api/core';

export interface ResourceSnapshot {
  cpuPercent: number | null;
  gpuPercent: number | null;
  systemMemoryUsedBytes: number | null;
  systemMemoryTotalBytes: number | null;
  processMemoryBytes: number | null;
  agentMemoryLimitBytes: number | null;
  memoryLimitSupported: boolean;
  sampledAtMs: number;
}

export interface LocalModelEnvironment {
  availableMemoryBytes: number | null;
  logicalProcessors: number | null;
  dedicatedVideoMemoryBytes: number | null;
  unifiedMemory: boolean;
  modelDiskAvailableBytes: number | null;
}

export function getLocalModelEnvironment(): Promise<LocalModelEnvironment> {
  return invoke('get_local_model_environment');
}

export const MIN_AGENT_MEMORY_MIB = 512;
export const DEFAULT_AGENT_MEMORY_MIB = 4096;
const MEMORY_PREF_KEY = 'codeghost.resource-settings.v1';
export const RESOURCE_SETTINGS_CHANGED = 'codeghost:resource-settings';

interface ResourcePrefs {
  agentMemoryLimitMiB: number;
}

export function getSavedAgentMemoryLimitMiB(): number {
  try {
    const value = JSON.parse(persistentStorage.getItem(MEMORY_PREF_KEY) || 'null') as Partial<ResourcePrefs> | null;
    const limit = Number(value?.agentMemoryLimitMiB);
    return Number.isFinite(limit) && limit >= MIN_AGENT_MEMORY_MIB
      ? Math.round(limit)
      : DEFAULT_AGENT_MEMORY_MIB;
  } catch {
    return DEFAULT_AGENT_MEMORY_MIB;
  }
}

export function saveAgentMemoryLimitMiB(agentMemoryLimitMiB: number): void {
  const value = Math.max(MIN_AGENT_MEMORY_MIB, Math.round(agentMemoryLimitMiB));
  try {
    persistentStorage.setItem(MEMORY_PREF_KEY, JSON.stringify({ agentMemoryLimitMiB: value }));
  } catch {
    // 本地偏好不可用时仍允许本次运行使用后端限制。
  }
}

export async function getSystemResources(): Promise<ResourceSnapshot> {
  return invoke<ResourceSnapshot>('get_system_resources');
}

export async function setAgentMemoryLimit(agentMemoryLimitMiB: number): Promise<ResourceSnapshot> {
  const limitMiB = Math.max(MIN_AGENT_MEMORY_MIB, Math.round(agentMemoryLimitMiB));
  const snapshot = await invoke<ResourceSnapshot>('set_agent_memory_limit', { limitMiB });
  saveAgentMemoryLimitMiB(limitMiB);
  window.dispatchEvent(new CustomEvent(RESOURCE_SETTINGS_CHANGED, { detail: snapshot }));
  return snapshot;
}

export function formatResourceBytes(value: number | null): string {
  if (value == null || !Number.isFinite(value) || value < 0) return '不可用';
  const mib = value / (1024 * 1024);
  if (mib < 1024) return `${Math.round(mib)} MiB`;
  return `${(mib / 1024).toFixed(1)} GiB`;
}

export function formatResourcePercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '不可用';
  return `${Math.round(Math.max(0, Math.min(100, value)))}%`;
}
