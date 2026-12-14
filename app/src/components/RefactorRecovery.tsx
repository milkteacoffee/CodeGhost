import { useCallback, useEffect, useRef, useState } from 'react';
import { listRefactorRecoveries, refactorOperation, type BatchReport, type Isolation, type RecoveryList } from '../api/refactor';
import { workspaceAdmission } from '../api/workspaceAdmission';
import './refactor-recovery.css';
import { Tooltip } from './Tooltip';

export function RefactorRecovery({ workspacePath, onChanged }: { workspacePath: string; onChanged: () => Promise<void> }) {
  const [records, setRecords] = useState<RecoveryList>({ batches: [], isolations: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const scope = useRef({ path: workspacePath, active: true, pending: false });
  if (scope.current.path !== workspacePath) {
    scope.current.active = false;
    scope.current = { path: workspacePath, active: true, pending: false };
  }
  const refresh = useCallback(async () => {
    if (!workspacePath) return;
    const current = scope.current;
    const result = await listRefactorRecoveries(workspacePath);
    if (current.active) setRecords(result);
  }, [workspacePath]);
  useEffect(() => {
    let active = true;
    const current = scope.current;
    current.active = true;
    setRecords({ batches: [], isolations: [] }); setError(''); setBusy(false);
    if (workspacePath) void listRefactorRecoveries(workspacePath).then(result => {
      if (active) setRecords(result);
    }).catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; current.active = false; };
  }, [workspacePath]);
  const recover = async (record: Isolation | BatchReport, isolation: boolean) => {
    const description = isolation ? '清理此登记的遗留Worktree？不会回带其中代码。'
      : '回退这一批文件改动？与前像/后像不符的第三方改动不会被覆盖，冲突将保留供处理。';
    const current = scope.current;
    if (current.pending || !window.confirm(`${description}\n${record.id}`)) return;
    current.pending = true;
    setBusy(true); setError('');
    let lease;
    try {
      lease = workspaceAdmission.acquire(workspacePath, false);
      await lease.bindNative();
      const result = await refactorOperation<BatchReport>({ operation: isolation ? 'cleanup_isolation' : 'rollback_batch',
        id: record.id, confirmed: true, ...(isolation ? { expected_identity: (record as Isolation).pathIdentity } : {}) }, { workspacePath });
      if (current.active) {
        if (result.status === 'recovery_required') setError(result.error || '存在并发冲突，批次尚未完整回退');
        await refresh();
        if (current.active) await onChanged();
      }
    } catch (reason) { if (current.active) setError(String(reason)); }
    finally { lease?.release(); current.pending = false; if (current.active) setBusy(false); }
  };
  if (!workspacePath) return null;
  const batches = records.batches.filter(batch => batch.status !== 'rolled_back');
  return <details className="refactor-recovery">
    <summary>批次与隔离恢复（{batches.length + records.isolations.length}）</summary>
    <p>仅展示本地记录，不恢复任务控制权、不自动清理。运行中的项目文件夹不能回退。</p>
    <Tooltip label="刷新恢复记录" description="仅重新读取当前项目文件夹的本地批次和隔离记录，不会自动恢复或清理。"><button type="button" disabled={busy} onClick={() => void refresh().catch(reason => setError(String(reason)))}>刷新记录</button></Tooltip>
    {error && <p role="alert">{error}</p>}
    {records.isolations.map(record => <div key={record.id}>
      <span>{record.taskId} · {record.status}</span>
      <Tooltip label="清理登记隔离" description="二次确认后核对目录身份，仅删除此登记Worktree，不合并候选。"><button type="button" disabled={busy} onClick={() => void recover(record, true)}>确认清理隔离</button></Tooltip>
    </div>)}
    {batches.map(record => <div key={record.id}>
      <span>{record.label} · {record.status === 'committed' ? '已应用' : record.status === 'rolled_back' ? '已回退' : record.status === 'recovery_required' ? '需要处理' : record.status} · {record.changed.length} 个文件</span>
      <Tooltip label="回退此批次" description="二次确认后只还原本批原字节；第三方前像冲突保留，不覆盖无关改动。"><button type="button" disabled={busy} onClick={() => void recover(record, false)}>确认回退本批</button></Tooltip>
    </div>)}
  </details>;
}
