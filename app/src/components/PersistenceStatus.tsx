import { useEffect, useState } from 'react';
import { persistenceIssues, persistentStorage, retryPersistentKv, subscribePersistence } from '../api/persistentKv';
import { save } from '@tauri-apps/plugin-dialog';
import { exportSessionMarkdown } from '../api/sessionExport';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

export function PersistenceStatus() {
  const [issues, setIssues] = useState(persistenceIssues);
  const [retrying, setRetrying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  useEffect(() => {
    const update = () => setIssues(persistenceIssues());
    const unsubscribe = subscribePersistence(update);
    update();
    return unsubscribe;
  }, []);
  if (!issues.length) return null;
  return <div className="persistence-status" role="alert">
    <div className="persistence-summary"><I name="i-info" size={15} /><span>{issues[0].message}{issues.length > 1 ? `（另有 ${issues.length - 1} 项）` : ''}</span></div>
    <div className="persistence-actions"><Tooltip label="重试保存" description="先读取并核对历史版本，只合并互不冲突的会话。权限、空间等问题需先处理原因。"><button type="button" aria-label="重试保存" disabled={retrying || !issues.some(issue => issue.retryable !== false)} onClick={async () => {
      setRetrying(true);
      try { await retryPersistentKv(); } catch { /* Persistent status retains the error. */ }
      finally { setRetrying(false); }
    }}><I name="i-refresh" size={14} />{retrying ? '正在核对…' : '重试保存'}</button></Tooltip>
    {issues.some(issue => issue.key === 'codeghost.sessions') && <button type="button" disabled={exporting} onClick={async () => {
      setExporting(true); setExportStatus('');
      try {
        const raw = persistentStorage.getItem('codeghost.sessions');
        if (!raw) throw new Error('没有可导出的待保存快照');
        if (new TextEncoder().encode(raw).length > 8 * 1024 * 1024 - 1024) {
          setExportStatus('当前快照超过单文件 8 MiB 导出上限。请从会话菜单逐个导出，并保留当前程序与原数据目录。');
          return;
        }
        const path = await save({ title: '导出当前会话恢复副本', defaultPath: 'CodeGhost-待保存恢复副本.md', filters: [{ name: '恢复副本', extensions: ['md'] }] });
        if (!path) return;
        await exportSessionMarkdown(path, '# CodeGhost 待保存恢复副本\n\n这是尚未落盘的内存快照，不含系统凭据。分页历史仍引用原数据目录，请保留原数据；此文件不是完整可迁移会话。\n\n```json\n' + raw + '\n```\n');
        setExportStatus('恢复副本已导出；待保存内容仍保留。');
      } catch { setExportStatus('恢复副本导出未完成，当前内容仍保留，请检查目标位置。'); }
      finally { setExporting(false); }
    }}>{exporting ? '导出中…' : '导出恢复副本'}</button>}
    </div>
    {exportStatus && <small role="status">{exportStatus}</small>}
  </div>;
}
