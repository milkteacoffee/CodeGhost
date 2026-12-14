import { useEffect, useState } from 'react';
import type { ExecMode } from '../data/types';
import { probeCommandSandboxStatus, type CommandSandboxStatus } from './workspace';

/**
 * 沙箱开关是进程级状态：全应用共享一份，不需要每个组件各查一次。
 *
 * 本机开关只用于执行面板等设置说明。命令审批使用本次宿主准备的快照。
 * 多个组件共用探测结果。
 */
let cached: CommandSandboxStatus | null = null;
let inflight: Promise<CommandSandboxStatus> | null = null;
const listeners = new Set<() => void>();

export function loadSandboxStatus(): Promise<CommandSandboxStatus> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = probeCommandSandboxStatus().then(status => {
      cached = status;
      inflight = null;
      return status;
    });
  }
  return inflight;
}

/** 供设置面板在开关成功后同步缓存，避免界面还显示旧状态。 */
export function setSandboxStatusCache(next: CommandSandboxStatus) {
  cached = next;
  listeners.forEach(listener => listener());
}

export function useSandboxStatus(): CommandSandboxStatus | null {
  const [status, setStatus] = useState<CommandSandboxStatus | null>(cached);
  useEffect(() => {
    setStatus(cached);
    const listener = () => setStatus(cached);
    listeners.add(listener);
    if (cached) {
      return () => { listeners.delete(listener); };
    }
    let alive = true;
    void loadSandboxStatus().then(value => { if (alive) setStatus(value); });
    return () => { alive = false; listeners.delete(listener); };
  }, []);
  return status;
}

/**
 * 执行环境的如实描述。
 *
 * 关键点：开了沙箱就不能再写"无沙箱隔离"，没开也不能写"受限沙箱"。
 * 这句文案是用户判断风险的依据，写错了比不写更糟。
 */
export function executionEnvironmentNote(status: CommandSandboxStatus | null, mode?: ExecMode): string {
  if (mode === 'fullauto') return '本机命令按当前账号权限执行，可访问项目外文件。文件工具沿用设置范围，不自动提权，显式规则与预算仍有效。';
  if (status?.enabled && status.available) {
    return '执行环境：本机 · 受限沙箱（项目与专属临时目录可写、子进程继承限制、禁止提权、AppContainer 禁止直接联网）';
  }
  return '执行环境：本机 · 无沙箱隔离';
}
