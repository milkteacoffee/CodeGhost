import { useEffect, useState, useSyncExternalStore } from 'react';
import { LifeBuoy } from 'lucide-react';
import { save } from '@tauri-apps/plugin-dialog';
import { appUpdate } from '../api/appUpdate';
import { createRestorePoint, exportRestorePoint, readRecoveryStatus, type RecoveryStatus, type RestorePoint } from '../api/appRecovery';
import { retryPersistentKv } from '../api/persistentKv';
import { resetRecoveryUi, uiRecoveryStatus, undoRecoveryUi } from '../api/recoverySettings';
import { hasUpdateBlockers } from '../api/backgroundActivity';
import { useAppDispatch, type AppState } from '../store/store';
import { useBackgroundStatus } from './useBackgroundStatus';
import { DiagnosticsSection } from './DiagnosticsSection';
import { HelpDetails } from './HelpDetails';
import { SettingsDisclosure } from './SettingsDisclosure';
import { SettingRow } from './SettingRow';

/** 恢复动作分级、显式确认；只处理界面和已验证程序，不提供清空用户数据的捷径。 */
export function RecoverySettings() {
  const dispatch = useAppDispatch(), update = useSyncExternalStore(appUpdate.subscribe, appUpdate.getSnapshot);
  const { busy: tasksBusy } = useBackgroundStatus();
  const [catalog, setCatalog] = useState<RecoveryStatus>();
  const [canUndo, setCanUndo] = useState(false), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'reset' | 'undo' | RestorePoint | null>(null);
  const updateBusy = ['checking', 'downloading', 'installing'].includes(update.status);
  const disabled = busy || updateBusy || tasksBusy;
  const refresh = async () => {
    const [next, ui] = await Promise.all([readRecoveryStatus(), uiRecoveryStatus()]);
    setCatalog(next); setCanUndo(ui.available);
  };
  useEffect(() => { let active = true; Promise.all([readRecoveryStatus(), uiRecoveryStatus()]).then(([next, ui]) => {
    if (active) { setCatalog(next); setCanUndo(ui.available); }
  }).catch(() => { if (active) setError('恢复状态读取失败，请刷新；不会把读取失败当作没有备份。'); });
  return () => { active = false; }; }, []);
  const run = async (action: () => Promise<void>, done: string) => {
    if (disabled) return;
    setBusy(true); setError(''); setMessage('');
    try { await action(); await refresh(); setMessage(done); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const apply = () => {
    const selected = confirm; setConfirm(null);
    if (!selected) return;
    void run(async () => {
      if (selected === 'reset' || selected === 'undo') {
        const patch = await (selected === 'reset' ? resetRecoveryUi() : undoRecoveryUi());
        dispatch({ type: 'SET', payload: patch as Partial<AppState> });
      } else { await appUpdate.prepareRollback(selected.sha256); }
    }, typeof selected === 'string' ? '界面设置已处理，会话、模型和项目均保留。' : '本地回退包已准备，确认保存并重启后才生效。');
  };
  return <DiagnosticsSection title="恢复与回退" icon={LifeBuoy} actions={<>
    <button className="btn" type="button" disabled={busy} onClick={() => void run(refresh, '恢复状态已刷新。')}>刷新恢复状态</button>
    <button className="btn primary" type="button" disabled={disabled || !catalog?.supported} onClick={() => void run(createRestorePoint, '当前版本恢复点已创建并校验。')}>创建恢复点</button>
  </>}>
    <p className="text-sm text-muted">先恢复保存或更新状态。界面重置可撤销；版本回退只替换程序，不清空会话、模型或项目。</p>
    <SettingsDisclosure label="保存、更新与界面修复" icon="i-gear">
    <SettingRow title="保存与更新" description="重试保存，或丢弃本次更新包后重新检查。">
      <button className="btn" type="button" disabled={disabled} onClick={() => void run(retryPersistentKv, '保存重试完成，原待保存内容已处理。')}>修复并重试保存</button>
      <button className="btn" type="button" disabled={disabled} onClick={() => void run(async () => { await appUpdate.recheck(); if (appUpdate.getSnapshot().error) throw new Error(appUpdate.getSnapshot().error); }, '已重置本次更新并重新检查，不影响会话和待保存内容。')}>重置更新并检查</button>
      {update.status === 'downloading' && <button className="btn" type="button" disabled={busy} onClick={() => void appUpdate.cancel()}>取消更新下载</button>}
    </SettingRow>
    <SettingRow title="界面设置" description="只恢复界面字段，可撤销；模型与历史保留。">
      <button className="btn danger" type="button" disabled={disabled || canUndo} onClick={() => setConfirm('reset')}>恢复默认界面</button>
      <button className="btn" type="button" disabled={disabled || !canUndo} onClick={() => setConfirm('undo')}>撤销界面重置</button>
    </SettingRow>
    <HelpDetails label="重置范围与数据保护"><p>只恢复主题、配色、字号和侧栏展开状态这六项界面字段。先保存可撤销恢复点，保存失败或设置冲突时停止；不修改模型、密钥、Skills、权限、预算或历史。重置更新只丢弃本次更新包；下载中请先取消下载。</p><p>保存检查持续受阻时，可将已有恢复包另存为新EXE，备份重要内容并正常退出后手动启动，无需重新联网下载。不覆盖当前程序，不承诺恢复未保存的内存内容。</p></HelpDetails>
    </SettingsDisclosure>
    <h4 className="settings-card-subtitle">本地版本恢复点</h4>
    {catalog && !catalog.supported && <p className="text-sm text-muted">{catalog.reason}</p>}
    {catalog?.supported && <p className="text-xs text-muted">新版应用内更新前自动备份当前程序，优先保留最近 {catalog.retention} 个完整恢复点。仅本机保存，不包含会话或配置；旧版没有创建的恢复点不能凭空恢复。</p>}
    {catalog?.supported && !catalog.points.length && <p className="text-sm text-muted">暂无本地恢复点。可以先创建当前版本恢复点，供以后回退。</p>}
    {!!catalog?.unavailable && <p className="text-sm text-[var(--warning)]">{catalog.unavailable} 个恢复点损坏或不可读，已禁止使用。</p>}
    {catalog?.points.map(point => <div key={point.sha256} data-restore-point={point.sha256} className="setting-card-row recovery-point-row">
      <div className="min-w-0"><strong className="text-sm">v{point.version.replace(/^v/i, '')}{point.sha256 === catalog.currentSha256 ? ' · 当前运行包' : ''}</strong><p className="text-xs text-muted">{(point.bytes / 1048576).toFixed(2)} MiB · {new Date(point.createdAt).toLocaleString('zh-CN')}</p><code className="text-xs text-muted" title={point.sha256}>SHA-256 {point.sha256.slice(0, 16)}…</code></div>
      <div className="setting-card-actions"><button className="btn" type="button" disabled={disabled} onClick={() => void run(async () => { const filePath = await save({ defaultPath: `CodeGhost-v${point.version.replace(/^v/i, '')}-recovery.exe`, filters: [{ name: 'CodeGhost 恢复包', extensions: ['exe'] }] }); if (!filePath) throw new Error('已取消另存，原恢复点未改变'); await exportRestorePoint(point.sha256, filePath); }, '已另存并核验恢复包。请备份工作，正常退出旧版后手动启动。')}>另存</button><button className="btn danger" type="button" disabled={disabled || point.sha256 === catalog.currentSha256} onClick={() => setConfirm(point)}>回退</button></div>
    </div>)}
    {confirm && <div className="rounded-lg bg-[var(--surface-2)] p-3 text-sm" role="group" aria-label="确认恢复操作"><strong>{typeof confirm === 'string' ? confirm === 'reset' ? '确认恢复默认界面？' : '确认撤销界面重置？' : `确认准备回退至 v${confirm.version.replace(/^v/i, '')}？`}</strong><p className="mt-2 text-muted">{typeof confirm === 'string' ? '先保存可撤销恢复点，只改变六项界面字段。已有新修改时不会强行覆盖。' : '仅回退程序，不回退数据格式；旧版未必兼容新数据。请先备份重要会话和项目。会保留当前程序恢复点，准备完成不会自动退出。'}</p><div className="mt-3 flex justify-end gap-2"><button className="btn ghost" type="button" onClick={() => setConfirm(null)}>取消恢复</button><button className="btn primary" type="button" disabled={disabled} onClick={apply}>确认恢复操作</button></div></div>}
    {update.kind === 'rollback' && update.status === 'ready' && <div className="rounded-lg bg-[var(--surface-2)] p-3 text-sm"><p>已校验本地回退包 v{update.receipt?.version.replace(/^v/i, '')}，保存成功后才会重启。</p><button className="btn primary mt-2" type="button" disabled={disabled} onClick={() => void run(async () => { await appUpdate.install(hasUpdateBlockers); if (appUpdate.getSnapshot().error) throw new Error(appUpdate.getSnapshot().error); }, '已确认保存并开始回退。')}>确认保存并回退重启</button></div>}
    {update.error && <p role="alert" className="text-sm text-[var(--warning)]">{update.error}</p>}
    {message && <p role="status" className="text-sm text-[var(--success)]">{message}</p>}
    {error && <p role="alert" className="text-sm text-[var(--red)]">{error}</p>}
    {tasksBusy && <p className="text-xs text-muted">任务或后台进程运行中，恢复操作暂不可用。</p>}
  </DiagnosticsSection>;
}
