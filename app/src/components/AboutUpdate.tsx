import { Button } from './ui/Button';
import { HelpDetails } from './HelpDetails';
import { useEffect, useSyncExternalStore } from 'react';
import { appUpdate } from '../api/appUpdate';
import { CURRENT_VERSION, VERSION_HISTORY, BUILD_COMMIT, BUILD_DATE, BUILD_DIRTY, RELEASE_COMMIT } from '@generated/version-history';
import { PRODUCT_SLOGAN, PRODUCT_PROMISE } from '../data/product';
import { I } from './Icons';
import { hasUpdateBlockers, openBackgroundManager } from '../api/backgroundActivity';
import { useBackgroundStatus } from './useBackgroundStatus';
import { UpdateRecoveryHelp } from './UpdateRecoveryHelp';
import { RefreshCw } from 'lucide-react';

export function AboutUpdate({ onBackground }: { onBackground?: () => void }) {
  const update = useSyncExternalStore(appUpdate.subscribe, appUpdate.getSnapshot);
  const { busy: hasActiveTasks } = useBackgroundStatus();
  const busy = ['checking', 'downloading', 'installing'].includes(update.status);
  const release = update.release;
  const rollingBack = update.kind === 'rollback';
  const targetVersion = update.receipt?.version ?? release?.version;
  const progress = update.progress;
  const percentage = progress?.total ? Math.floor(progress.received * 100 / progress.total) : undefined;

  useEffect(() => {
    if (appUpdate.getSnapshot().status === 'idle') void appUpdate.check();
  }, []);

  const latest = VERSION_HISTORY[0];
  return <section className="about-version-update settings-card" aria-label="版本与更新" aria-busy={busy}>
    <header className="about-hero">
      <div className="about-logo"><I name="i-logo" size={30} /></div>
      <div className="about-product">
        <h2>CodeGhost <span className="cg-version-badge">{CURRENT_VERSION}</span></h2>
        <p>{PRODUCT_SLOGAN}</p>
      </div>
      <Button className="about-check-update" aria-controls="about-update-details" disabled={busy || update.status === 'ready'} onClick={() => void appUpdate.check()}><RefreshCw size={14} aria-hidden="true" />{update.status === 'checking' ? '检查中…' : '检查更新'}</Button>
    </header>
    <div className="about-update about-update-inline" id="about-update-details">
      <div className="about-update-head">
        <div className="about-update-actions">
          {update.status === 'available' && release && update.capability.supported && <button className="btn primary" type="button" onClick={() => { void appUpdate.download(); onBackground?.(); }}>下载更新</button>}
          {update.status === 'downloading' && onBackground && <button className="btn primary" type="button" onClick={onBackground}>后台下载，返回对话</button>}
          {update.status === 'downloading' && <button className="btn" type="button" onClick={() => void appUpdate.cancel()}>取消下载</button>}
          {update.status === 'ready' && <button className="btn primary" type="button" disabled={hasActiveTasks} onClick={() => void appUpdate.install(hasUpdateBlockers)}>{rollingBack ? '回退并重启' : update.error.startsWith('UPDATE_STORAGE_UNSAVED:') ? '重试保存并更新' : '更新并重启'}</button>}
          {update.status === 'ready' && <button className="btn" type="button" onClick={() => void appUpdate.recheck()}>丢弃此包并重新检查</button>}
        </div>
      </div>
      <div className="about-update-status" role="status" aria-live="polite">
        {release?.published && update.status !== 'current' && <strong>可用版本 v{release.version.replace(/^v/i, '')}</strong>}
        {rollingBack && <strong>本地回退目标 v{targetVersion?.replace(/^v/i, '')}</strong>}
        <span>{update.message}</span>
      </div>
      {update.status === 'available' && !update.capability.supported && <p className="about-update-warning">{update.capability.reason}</p>}
      {update.status === 'downloading' && <div className="about-update-progress">
        <progress aria-label="更新包下载进度" max={100} value={percentage} />
        <span>{percentage === undefined ? '正在连接…' : percentage + '%'}{progress && ' · ' + (progress.received / 1048576).toFixed(1) + ' MiB'}</span>
      </div>}
      {update.receipt && <div className="about-update-checksum"><span>已校验 · {(update.receipt.bytes / 1048576).toFixed(2)} MiB · SHA-256</span><code>{update.receipt.sha256}</code></div>}
      {update.status === 'ready' && hasActiveTasks && <div className="about-update-warning"><p>有任务、后台进程或待核验状态，请先处理后更新。</p><button className="btn" type="button" onClick={openBackgroundManager}>查看并管理后台运行</button></div>}
      {update.error && <p className="about-update-error" role="alert">{update.error}</p>}
      <UpdateRecoveryHelp error={update.error} />
      <ol className="about-release-timeline" aria-label="本版本更新说明"><li>
        <p>{latest?.title ?? '持续完善 CodeGhost 核心能力'}</p>
        <small title={`构建 ${BUILD_COMMIT} · ${new Date(BUILD_DATE).toLocaleString('zh-CN', { hour12: false })}`}>{latest?.date ?? BUILD_DATE.slice(0, 10)} · Git <code>{RELEASE_COMMIT}</code>{BUILD_DIRTY ? ' · 本地改动' : ''}</small>
      </li></ol>
      <p className="about-update-note">{rollingBack ? '回退使用本机保存的恢复点，按 SHA-256 核对。'
          : update.receipt?.verifiedCommit ? <>发布清单已通过独立验签，源码提交 <code title={update.receipt.verifiedCommit}>{update.receipt.verifiedCommit.slice(0, 12)}</code>。</>
          : release?.manifestProof ? '下载时将核对发布清单签名。'
          : '当前仅核对官网 SHA-256，未验证独立发布签名。'}此研发预览包未使用 Windows 代码签名。</p>
      <HelpDetails label="产品与更新说明"><p>{PRODUCT_PROMISE} 这是持续改进的目标，不代表已在所有任务上实现最低成本。</p>
        <p className="about-update-note">下载在后台进行，关闭设置不会中断对话。更新前会自动保存并保留旧包。有运行任务或保存失败时留在当前版本。原包目录须可写，无需管理员权限。</p>
      </HelpDetails>
    </div>
  </section>;
}
