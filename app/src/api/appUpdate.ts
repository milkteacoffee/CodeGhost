import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { checkForCodeGhostUpdate, type CodeGhostRelease } from './clientConfig';
import { isTauri } from './keyring';
import { prepareUpdatePersistence } from './updatePersistence';
import { acquireUpdateIdle } from './backgroundActivity';
import { CURRENT_VERSION } from '@generated/version-history';

export interface UpdateCapability { supported: boolean; reason: string }
export interface UpdateReceipt { version: string; sha256: string; bytes: number; verifiedCommit?: string }
export interface UpdateProgress { sha256: string; phase: 'downloading' | 'retrying' | 'verifying'; received: number; total: number; retryAttempt?: number; retryLimit?: number }
export interface AppUpdateSnapshot {
  kind?: 'update' | 'rollback';
  status: 'idle' | 'checking' | 'available' | 'current' | 'unpublished' | 'downloading' | 'ready' | 'installing' | 'error';
  release?: CodeGhostRelease;
  receipt?: UpdateReceipt;
  capability: UpdateCapability;
  progress?: UpdateProgress;
  error: string;
  message: string;
}

export interface UpdateDependencies {
  check: typeof checkForCodeGhostUpdate;
  capability: () => Promise<UpdateCapability>;
  download: (release: CodeGhostRelease) => Promise<UpdateReceipt>;
  cancel: () => Promise<void>;
  install: (sha256: string) => Promise<void>;
  prepareRollback?: (id: string) => Promise<UpdateReceipt>;
  beforeInstall?: () => Promise<void>;
  acquireInstall?: () => Promise<() => void>;
  progress: (handler: (progress: UpdateProgress) => void) => Promise<() => void>;
}

const MAX_BYTES = 80_000_000;
const failureText = (error: unknown) => error instanceof Error ? error.message : String(error || '更新操作失败，请重试');

export function createUpdateController(dependencies: UpdateDependencies) {
  let snapshot: AppUpdateSnapshot = { status: 'idle', capability: { supported: false, reason: '' }, error: '', message: '正在读取官网最新版本…' };
  let cancelRequested = false;
  const listeners = new Set<() => void>();
  const update = (change: Partial<AppUpdateSnapshot>) => {
    snapshot = { ...snapshot, ...change };
    for (const subscriber of listeners) subscriber();
  };
  const busy = () => ['checking', 'downloading', 'installing'].includes(snapshot.status);

  const check = async () => {
    if (busy() || snapshot.status === 'ready') return;
    update({ status: 'checking', kind: 'update', error: '', message: '正在连接官网检查最新版本…', receipt: undefined, release: undefined, progress: undefined });
    try {
      const [result, capability] = await Promise.all([dependencies.check(), dependencies.capability()]);
      const status = !result.config.release.published ? 'unpublished' : result.updateAvailable ? 'available' : 'current';
      update({ status, release: result.config.release, capability, message: status === 'available'
        ? '发现新版本，可以直接下载并更新。'
        : status === 'current' ? '当前已是最新版本，无需更新。' : '官网暂未开放更新下载，请稍后再试。' });
    } catch (error) {
      update({ status: 'error', error: failureText(error), message: '检查未完成，不会把网络失败显示为已是最新版本。' });
    }
  };

  const download = async () => {
    if (snapshot.status !== 'available' || !snapshot.release || !snapshot.capability.supported) return;
    const release = snapshot.release;
    cancelRequested = false;
    update({ status: 'downloading', error: '', message: '正在下载官网免安装包，完成后会校验 SHA-256。', progress: undefined });
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await dependencies.progress(progress => {
        if (cancelRequested || snapshot.status !== 'downloading' || progress.sha256 !== release.sha256
          || !['downloading', 'retrying', 'verifying'].includes(progress.phase)
          || ![progress.received, progress.total].every(value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_BYTES)
          || progress.phase === 'retrying' && (!Number.isSafeInteger(progress.retryAttempt) || !Number.isSafeInteger(progress.retryLimit)
            || progress.retryAttempt! < 1 || progress.retryLimit! > 4 || progress.retryAttempt! > progress.retryLimit!)
          || progress.total > 0 && progress.received > progress.total) return;
        update({ progress, message: progress.phase === 'retrying' ? `下载暂时中断，正在自动重连（${progress.retryAttempt}/${progress.retryLimit}），优先从已下载位置继续；你可以继续工作。`
          : progress.phase === 'verifying' ? '下载完成，正在校验文件和准备更新助手…' : '正在下载官网免安装包…' });
      });
      if (cancelRequested) return;
      const receipt = await dependencies.download(release);
      if (cancelRequested) { await dependencies.cancel(); return; }
      if (receipt.sha256 !== release.sha256 || receipt.version !== release.version
        || receipt.verifiedCommit !== release.manifestProof?.sourceCommit
        || !Number.isSafeInteger(receipt.bytes) || receipt.bytes < 2 || receipt.bytes > MAX_BYTES) {
        throw new Error('更新包校验结果异常，请重新下载');
      }
      update({ status: 'ready', receipt, message: '更新包已下载并通过校验，点击“更新并重启”即可安装。' });
    } catch (error) {
      update({ status: 'available', error: cancelRequested ? '' : failureText(error), message: cancelRequested ? '下载已取消，当前版本未改变。' : '下载或校验失败，当前版本未改变，可以重试。' });
    } finally {
      unlisten?.();
      if (cancelRequested) update({ status: 'available', progress: undefined, receipt: undefined, message: '下载已取消，当前版本未改变。' });
    }
  };

  const cancel = async () => {
    if (snapshot.status === 'ready') {
      update({ status: 'checking', error: '', message: '正在丢弃已下载更新…' });
      try {
        await dependencies.cancel();
        update({ status: 'available', receipt: undefined, progress: undefined, error: '', message: '已丢弃本次更新，当前版本未改变。' });
      } catch (error) { update({ status: 'ready', error: failureText(error) }); }
      return;
    }
    if (snapshot.status !== 'downloading') return;
    cancelRequested = true;
    update({ message: '正在取消下载…' });
    try { await dependencies.cancel(); }
    catch (error) { update({ error: failureText(error) }); }
  };

  const install = async (hasActiveTasks: boolean | (() => boolean)) => {
    if (snapshot.status !== 'ready' || !snapshot.receipt) return;
    const active = () => typeof hasActiveTasks === 'function' ? hasActiveTasks() : hasActiveTasks;
    if (active()) { update({ error: '还有任务正在运行，请等待完成或停止任务后再更新重启。' }); return; }
    const sha256 = snapshot.receipt.sha256;
    let release: (() => void) | undefined;
    update({ status: 'installing', error: '', message: '正在保存并准备更新，随后将自动重启。' });
    try {
      release = await dependencies.acquireInstall?.();
      await dependencies.beforeInstall?.();
      if (active()) throw new Error('还有任务正在运行，请等待完成或停止任务后再更新重启。');
    } catch (error) {
      release?.();
      update({ status: 'ready', error: failureText(error), message: '更新尚未开始，请保存工作并处理提示后重试。' });
      return;
    }
    try { await dependencies.install(sha256); }
    catch (error) {
      release?.();
      update(snapshot.kind === 'rollback'
        ? { status: 'available', receipt: undefined, error: failureText(error), message: '回退助手尚未就绪，当前程序继续运行；本地恢复点保留，请重新选择并准备回退，无需联网下载。' }
        : { status: 'available', receipt: undefined, error: failureText(error), message: '未能开始更新，当前程序保持运行，请重新下载后重试。' });
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (subscriber: () => void) => { listeners.add(subscriber); return () => { listeners.delete(subscriber); }; },
    check, download, cancel, install,
    prepareRollback: async (id: string) => {
      if (busy()) throw new Error('更新操作尚未结束，请先取消下载或等待完成');
      if (!dependencies.prepareRollback || !/^[a-f0-9]{64}$/.test(id)) throw new Error('本地恢复点不可用');
      const previous = snapshot;
      update({ status: 'checking', error: '', message: '正在核验并准备本地回退包，当前程序保持运行。' });
      try {
        const receipt = await dependencies.prepareRollback(id);
        if (receipt.sha256 !== id || !/^v?\d+\.\d+\.\d+(?:\.\d+)?$/.test(receipt.version)
          || !Number.isSafeInteger(receipt.bytes) || receipt.bytes < 2 || receipt.bytes > MAX_BYTES) throw new Error('本地回退包校验结果异常');
        update({ status: 'ready', kind: 'rollback', release: undefined, receipt, progress: undefined,
          capability: { supported: true, reason: '' }, error: '', message: '本地回退包已核验，点击“回退并重启”即可安装，不回退会话或项目数据。' });
      } catch (error) { update({ ...previous, error: failureText(error), message: '回退尚未开始，当前程序与数据保持。' }); throw error; }
    },
    recheck: async () => {
      if (busy()) return;
      if (snapshot.status === 'ready') {
        await cancel();
        if (snapshot.status === 'ready') return;
      }
      await check();
    },
  };
}

export const appUpdate = createUpdateController({
  check: checkForCodeGhostUpdate,
  capability: async () => isTauri() ? invoke<UpdateCapability>('codeghost_update_capability')
    : { supported: false, reason: '浏览器预览不能替换程序，请在 Windows 单文件免安装版中更新。' },
  download: release => invoke<UpdateReceipt>('download_codeghost_update', {
    input: { version: release.version, sha256: release.sha256, manifestSignature: release.manifestProof?.signature },
    currentVersion: CURRENT_VERSION,
  }),
  prepareRollback: id => invoke<UpdateReceipt>('prepare_codeghost_rollback', { id, currentVersion: CURRENT_VERSION }),
  cancel: () => invoke<void>('cancel_codeghost_update'),
  install: sha256 => invoke<void>('install_codeghost_update', { sha256 }),
  beforeInstall: prepareUpdatePersistence,
  acquireInstall: acquireUpdateIdle,
  progress: handler => listen<UpdateProgress>('codeghost://update-progress', event => handler(event.payload)),
});
