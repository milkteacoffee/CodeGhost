import { useEffect, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { clearMcpAuditEntries, createMcpAuditExport, exportMcpAudit, listMcpAuditEntries } from '../api/mcpAudit';
import { SettingsDisclosure } from './SettingsDisclosure';
import { HelpDetails } from './HelpDetails';
import { Button } from './ui/Button';

/** 审计展示与导出共用现有摘要存储，不读取工具参数或结果正文。 */
export function McpAuditSettings() {
  const [entries, setEntries] = useState(listMcpAuditEntries);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const refresh = () => setEntries(listMcpAuditEntries());
  useEffect(() => {
    const listener = () => setEntries(listMcpAuditEntries());
    window.addEventListener('codeghost:mcp-audit', listener);
    return () => window.removeEventListener('codeghost:mcp-audit', listener);
  }, []);
  const exportEntries = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const target = await save({ title: '导出 CodeGhost MCP 调用审计',
        defaultPath: `CodeGhost-MCP调用审计-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON 审计文件', extensions: ['json'] }] });
      if (!target) return;
      await exportMcpAudit(target, createMcpAuditExport(entries));
      setMessage('审计已导出，不包含参数、返回内容、请求头或密钥。');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'MCP 审计导出失败'); }
    finally { setBusy(false); }
  };
  const matching = entries.filter(entry => `${entry.serverName} ${entry.toolName} ${entry.detail}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <SettingsDisclosure label="调用审计" icon="i-eye" summary={`${entries.length} 条记录`} className="mcp-audit-settings">
    <div className="settings-card-actions">
      <Button disabled={!entries.length || busy} onClick={() => void exportEntries()}>{busy ? '导出中…' : '导出 MCP 审计'}</Button>
      <Button onClick={refresh}>刷新审计</Button>
      <Button className="danger" disabled={!entries.length || busy} onClick={() => {
        clearMcpAuditEntries(); refresh(); setMessage('已清空本机调用摘要，服务配置未改变。');
      }}>清空审计</Button>
    </div>
    <input className="mcp-audit-search" aria-label="搜索 MCP 调用审计" value={query} placeholder="搜索 Server、工具或结果" onChange={event => setQuery(event.target.value)} />
    <div className="mcp-audit-list">{matching.slice(0, 30).map(entry => <div className="mcp-audit-item" key={entry.id}>
      <span className={`mcp-audit-outcome ${entry.outcome}`}>{entry.outcome === 'succeeded' ? '成功' : entry.outcome === 'recovered' ? '已恢复' : '失败'}</span>
      <div><strong>{entry.serverName} / {entry.toolName}</strong><small>{entry.detail} · {entry.durationMs} ms · {new Date(entry.timestamp).toLocaleString('zh-CN', { hour12: false })}</small></div>
    </div>)}</div>
    {!matching.length && <p className="sub">{entries.length ? '没有匹配的调用记录' : '暂无 MCP 调用记录'}</p>}
    {matching.length > 30 && <p className="sub">另有 {matching.length - 30} 条，导出可查看完整保留记录。</p>}
    <HelpDetails label="审计隐私说明"><p>最近100条调用摘要仅记录服务、工具、耗时和结果，不保存参数、返回内容、请求头或密钥。导出到本机，不会自动上传。</p></HelpDetails>
    {message && <p role="status" className="sub">{message}</p>}{error && <p role="alert">{error}</p>}
  </SettingsDisclosure>;
}
