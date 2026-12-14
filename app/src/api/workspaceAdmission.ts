import { isTauri } from './keyring';
import { normalizeWorkspacePath, workspacesOverlap } from './runScheduler';
import { verificationDigest } from './verificationIdentity';

// 同一会话切换宿主或工作树时保持不变。这个摘要只用于互斥，不携带审批。
export function sessionLeaseKey(sessionId?: string): string | undefined {
  return sessionId ? verificationDigest(JSON.stringify(['codeghost.session-lease.v1', sessionId])) : undefined;
}

/** 仅在内存中传递，不可序列化为可复用授权。 */
export interface WorkspaceLease {
  readonly release: () => void;
  readonly bindNative: () => Promise<void>;
  readonly quarantine?: () => void;
}

type Entry = {
  path: string;
  readOnly: boolean;
  root: WorkspaceLease;
  nativeId?: string;
  binding?: Promise<void>;
  sessionKey?: string;
  quarantined?: boolean;
};

let nativePending: Promise<void> = Promise.resolve();

function nativeInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const fn = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!fn) throw new Error('NOT_IN_TAURI');
  return fn(cmd, args) as Promise<T>;
}

function runNative<T>(work: () => Promise<T>): Promise<T> {
  const next = nativePending.then(work, work);
  nativePending = next.then(() => undefined, () => undefined);
  return next;
}

/** 离线测试默认跳过原生命令；专项可打开 window.__CODEGHOST_NATIVE_WORKSPACE_LOCK__。 */
function nativeLockEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.__CODEGHOST_TEST__ && !window.__CODEGHOST_NATIVE_WORKSPACE_LOCK__) return false;
  return isTauri();
}

/** 同一 JS 运行上下文内的准入；桌面端根任务会再绑定跨进程文件锁。不能识别符号链接别名。 */
export function createWorkspaceAdmission() {
  const active = new Map<WorkspaceLease, Entry>();
  return {
    acquire(path: string | undefined, readOnly: boolean, parent?: WorkspaceLease, sessionId?: string): WorkspaceLease {
      const normalized = normalizeWorkspacePath(path || '');
      if (path && !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(path.trim())) throw new Error('工作区准入需要绝对路径');
      let root: WorkspaceLease | undefined;
      let sessionKey = sessionLeaseKey(sessionId);
      if (parent) {
        const entry = active.get(parent);
        if (!entry || !readOnly || entry.path !== normalized) throw new Error('子任务工作区准入无效：父任务已结束、范围不匹配或请求写权限');
        if (active.get(entry.root)?.quarantined) throw new Error('工作区停止状态未确认，暂不接受新任务');
        if (sessionKey && sessionKey !== entry.sessionKey) throw new Error('只读子任务不能更换父任务的会话');
        sessionKey = entry.sessionKey;
        root = entry.root;
      }
      for (const [lease, entry] of active) {
        if (root && (lease === root || entry.root === root)) continue;
        if (sessionKey && sessionKey === entry.sessionKey) throw new Error('此会话已有运行任务，请先停止或等待当前任务完成后再接手');
        if (workspacesOverlap(entry.path, normalized) && (!readOnly || !entry.readOnly)) {
          throw new Error('工作区已有冲突任务：相同或父子目录不能同时写入；请等待任务结束或使用隔离工作区');
        }
      }
      const lease: WorkspaceLease = Object.freeze({
        release: () => {
          const entry = active.get(lease);
          if (entry?.quarantined || entry && active.get(entry.root)?.quarantined) return;
          active.delete(lease);
          if (entry?.nativeId && nativeLockEnabled()) {
            void runNative(() => nativeInvoke('workspace_lock_release', { leaseId: entry.nativeId }));
          }
        },
        quarantine: () => {
          const entry = active.get(lease);
          const rootEntry = entry && active.get(entry.root);
          if (rootEntry) rootEntry.quarantined = true;
        },
        bindNative: async () => {
          const entry = active.get(lease);
          if (!entry || entry.quarantined) throw new Error('工作区租约已失效，未启动任务');
          if (entry.nativeId || !nativeLockEnabled()) return;
          if (entry.binding) return entry.binding;
          const parentId = entry.root !== lease ? active.get(entry.root)?.nativeId : undefined;
          if (entry.root !== lease && !parentId) {
            throw new Error('子任务工作区准入无效：父任务已结束、范围不匹配或请求写权限');
          }
          entry.binding = runNative(async () => {
            if (!active.has(lease) || !active.has(entry.root)) throw new Error('工作区租约已失效，未启动任务');
            const nativeId = await nativeInvoke<string>('workspace_lock_acquire', {
              path: entry.path, readOnly: entry.readOnly, parentLeaseId: parentId ?? null,
              ...(sessionKey && { sessionKey }),
            });
            if (typeof nativeId !== 'string' || !nativeId.trim()) throw new Error('未取得有效的工作区租约');
            if (!active.has(lease) || !active.has(entry.root) || active.get(entry.root)?.quarantined) {
              await nativeInvoke('workspace_lock_release', { leaseId: nativeId });
              throw new Error('工作区租约已失效，未启动任务');
            }
            entry.nativeId = nativeId;
          });
          try { await entry.binding; } finally { entry.binding = undefined; }
        },
      });
      active.set(lease, { path: normalized, readOnly, root: root || lease, sessionKey });
      return lease;
    },
    activeCount: () => active.size,
  };
}

export const workspaceAdmission = createWorkspaceAdmission();

export function flushNativeWorkspaceLock(): Promise<void> {
  return nativePending;
}

declare global {
  interface Window {
    __CODEGHOST_TEST__?: boolean;
    __CODEGHOST_NATIVE_WORKSPACE_LOCK__?: boolean;
  }
}
