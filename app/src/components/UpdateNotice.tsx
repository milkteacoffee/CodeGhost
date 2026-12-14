import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { appUpdate } from '../api/appUpdate';
import { hasUpdateBlockers, openBackgroundManager } from '../api/backgroundActivity';
import { useBackgroundStatus } from './useBackgroundStatus';
import { useBoundedMenu } from './useBoundedMenu';
import { UpdateRecoveryHelp } from './UpdateRecoveryHelp';
import './update-notice.css';

export function UpdateNotice() {
  const update = useSyncExternalStore(appUpdate.subscribe, appUpdate.getSnapshot);
  const { busy } = useBackgroundStatus();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useBoundedMenu(panel, { anchorRef: anchor, align: 'end', onDismiss: close });
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !panel.current?.contains(event.target) && !anchor.current?.contains(event.target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [open]);
  if (!['downloading', 'ready', 'installing'].includes(update.status) && !update.error) return null;
  const progress = update.progress;
  const rollingBack = update.kind === 'rollback';
  const percentage = progress?.total ? Math.floor(progress.received * 100 / progress.total) : undefined;
  const label = update.status === 'downloading' ? progress?.phase === 'verifying' ? '正在校验更新' : `更新${percentage === undefined ? '中' : ` ${percentage}%`}`
    : update.status === 'ready' ? rollingBack ? '回退已就绪' : '更新已就绪' : update.status === 'installing' ? '正在重启更新' : '更新未完成';
  const install = () => {
    void appUpdate.install(hasUpdateBlockers);
  };
  return <div className="update-notice">
    <button ref={anchor} type="button" className="update-notice-trigger" aria-label="查看后台更新" aria-expanded={open} onClick={() => { if (open) close(); else setOpen(true); }}>
      <span className={`update-notice-dot ${update.status}`} aria-hidden="true" /><span role="status" aria-live="polite">{label}</span>
    </button>
    {open && <div ref={panel} className="update-notice-panel" role="region" aria-label="后台更新详情" onKeyDown={event => { if (event.key === 'Escape') { close(); anchor.current?.focus(); } }}>
      <header><strong>{rollingBack ? '本地版本回退' : '官网更新'} {update.receipt?.version ?? update.release?.version}</strong><button type="button" aria-label="最小化更新" onClick={close}>收起</button></header>
      <p>{update.message}</p>
      {update.status === 'downloading' && <><progress aria-label="后台更新下载进度" max={100} value={percentage} /><p>可继续对话和工作，下载完成不会自动重启。</p><button type="button" onClick={() => void appUpdate.cancel()}>取消下载</button></>}
      {update.status === 'ready' && <>
        {busy && <div className="update-notice-warning"><p>有任务、后台进程或待核验状态，请先查看并处理。</p><button type="button" onClick={() => { close(); openBackgroundManager(); }}>查看并管理后台运行</button></div>}
        <div className="update-notice-actions"><button type="button" onClick={close}>稍后更新</button><button type="button" className="btn primary" disabled={busy} onClick={install}>{rollingBack ? '回退并重启' : update.error.startsWith('UPDATE_STORAGE_UNSAVED:') ? '重试保存并更新' : '更新并重启'}</button></div>
      </>}
      {update.error && <p role="alert" className="update-notice-warning">{update.error}</p>}
      <UpdateRecoveryHelp error={update.error} />
      {update.status === 'ready' && <button type="button" onClick={() => void appUpdate.recheck()}>丢弃此包并重新检查</button>}
      {update.status === 'available' && update.error && update.capability?.supported && update.kind !== 'rollback' && <button type="button" className="btn primary" onClick={() => void appUpdate.download()}>重试下载</button>}
      {update.status === 'error' && <button type="button" className="btn" onClick={() => void appUpdate.check()}>重新检查更新</button>}
    </div>}
  </div>;
}
