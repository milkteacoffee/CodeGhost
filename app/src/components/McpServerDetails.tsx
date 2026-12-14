import { useEffect, useState } from 'react';
import type { McpServerConfig } from '../api/agentSettings';
import { connectMcpServer, disconnectMcpServer, listMcpServers } from '../api/mcp';
import { loadMcpHeaders, saveMcpHeaders, removeMcpOAuthCredential } from '../api/mcpSecrets';
import { authorizeMcpOAuth } from '../api/mcpOAuth';
import { BoundedSelect } from './BoundedSelect';
import { Switch } from './ui/Switch';
import { codeModeTrustIdentity } from '../api/mcpCodeMode';
import { McpRecoverySettings } from './McpRecoverySettings';
import { ShellRecoverySettings } from './ShellRecoverySettings';

/** 配置仍使用现有连接、凭据与授权通道；打开详情不会连接或启动服务。 */
type McpServerDetailsProps = { server: McpServerConfig; onChange: (patch: Partial<McpServerConfig>) => void; onConnectionChange?: () => void; workspacePath?: string };

export function McpServerDetails(props: McpServerDetailsProps) {
  return <McpServerDetailsBody key={props.server.id} {...props} />;
}

function McpServerDetailsBody({ server, onChange, onConnectionChange, workspacePath }: McpServerDetailsProps) {
  const [headers, setHeaders] = useState('');
  const [status, setStatus] = useState('尚未连接');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void loadMcpHeaders(server.id).then(value => { if (active) setHeaders(value); }, () => { if (active) setStatus('请求头读取失败，请在帮助与诊断中检查'); });
    void listMcpServers().then(rows => { if (active) { const found = rows.find(row => row.server_id === server.id); setConnected(found?.connected === true); if (found?.connected) setStatus(`已连接 · ${found.tools.length} 个工具`); } }, () => { if (active) setStatus('连接状态暂不可用'); });
    return () => { active = false; };
  }, [server.id]);
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    try { setStatus(await action()); } catch { setStatus('操作未完成，请检查服务配置、授权或诊断日志。'); }
    finally { setBusy(false); onConnectionChange?.(); }
  };
  const text = (label: string, field: 'name' | 'endpoint' | 'args' | 'oauthClientId' | 'oauthScopes') => <label>{label}<input aria-label={label} value={server[field]} onChange={e => onChange({ [field]: e.target.value })} /></label>;
  return <div className="skill-detail-form">
    {text('MCP 名称', 'name')}
    <label>传输方式<BoundedSelect aria-label="MCP 传输方式" value={server.transport} onChange={e => onChange({ transport: e.target.value as McpServerConfig['transport'] })}><option value="stdio">stdio · 本地程序</option><option value="http">Streamable HTTP</option><option value="sse">SSE · 兼容</option></BoundedSelect></label>
    {text(server.transport === 'stdio' ? '启动程序' : '服务 URL', 'endpoint')}
    {server.transport === 'stdio' ? <>{text('启动参数', 'args')}<label>环境变量<textarea aria-label="MCP 环境变量" rows={4} value={server.env} onChange={e => onChange({ env: e.target.value })} /></label></> : <>
      <label>鉴权方式<BoundedSelect aria-label="MCP 鉴权方式" value={server.authMode} onChange={e => onChange({ authMode: e.target.value as McpServerConfig['authMode'] })}><option value="headers">请求头</option><option value="oauth">OAuth 2.1</option></BoundedSelect></label>
      {server.authMode === 'oauth' ? <>{text('OAuth Client ID', 'oauthClientId')}{text('OAuth Scopes', 'oauthScopes')}
        <div className="skill-detail-actions"><button className="btn" disabled={busy || !server.endpoint.trim()} onClick={() => void run(async () => { const oauthClientId = await authorizeMcpOAuth(server); onChange({ oauthClientId }); return '授权流程已完成'; })}>浏览器授权</button><button className="btn danger" disabled={busy} onClick={() => void run(async () => { await removeMcpOAuthCredential(server.id); setConnected(false); return '已清除本机授权'; })}>清除授权</button></div>
      </> : <><label>请求头<textarea aria-label="MCP 请求头" value={headers} rows={4} onChange={e => setHeaders(e.target.value)} /></label><button className="btn" disabled={busy} onClick={() => void run(async () => { await saveMcpHeaders(server.id, headers); return '请求头已保存到系统凭据'; })}>保存请求头</button></>}
    </>}
    <label className="skill-detail-toggle">启用服务<Switch aria-label="启用 MCP 服务" checked={server.enabled} onCheckedChange={enabled => onChange({ enabled })} /></label>
    {server.transport==='http'&&<>
      <label className="skill-detail-toggle">无状态 HTTP · 2026-07-28<Switch aria-label="MCP无状态模式" checked={server.stateless===true} onCheckedChange={stateless=>onChange({stateless})} /></label>
      {server.stateless&&<label className="skill-detail-toggle">Tasks扩展 · 实验<Switch aria-label="MCP任务扩展" checked={server.experimentalTasks===true} onCheckedChange={experimentalTasks=>onChange({experimentalTasks})} /></label>}
      <p className="sub">无状态模式先发现服务能力，每次请求声明版本，不发送会话ID。任务按服务声明启用，最多等待60秒；额外交互停止，不自动授权。旧服务使用兼容模式。</p>
    </>}
    <label className="skill-detail-toggle">自动连接<Switch aria-label="MCP 自动连接" checked={server.autoConnect} onCheckedChange={autoConnect => onChange({ autoConnect })} /></label>
    <details><summary>只读工具批量调用</summary>
      <label>已确认只读的工具名<textarea aria-label="Code Mode 可信只读工具" rows={3} value={(server.codeModeReadOnlyTools || []).join('\n')}
        onChange={e => onChange({ codeModeReadOnlyTools: [...new Set(e.target.value.split(/\r?\n/).map(name => name.trim()).filter(Boolean))].slice(0, 64), codeModeTrustDigest: codeModeTrustIdentity(server) })} /></label>
      {!!server.codeModeReadOnlyTools?.length && server.codeModeTrustDigest !== codeModeTrustIdentity(server) && <p className="sub">连接配置已变化，请重新核对并编辑名单后启用批量调用。</p>}
      <p className="sub">每行一个准确工具名。只填写你已确认无写入副作用的工具；默认不信任服务端自报的只读标记。批量调用仍逐项核对本轮发现、权限、预算和取消。</p>
    </details>
    <McpRecoverySettings key={'recovery:' + server.id} server={server} onChange={onChange} />
    <ShellRecoverySettings key={'shell-recovery:' + server.id} server={server} onChange={onChange} />
    <p className="sub">启用后仍需连接成功才能使用。打开本页不会自动启动程序；现有审批、工具范围和凭据隔离继续生效。</p>
    <button className="btn primary" disabled={busy || !connected && (!server.enabled || !server.endpoint.trim())} onClick={() => void run(async () => {
      if (connected) { await disconnectMcpServer(server.id); setConnected(false); return '已断开'; }
      const capabilities = await connectMcpServer({ ...server, headers: '' }, workspacePath); setConnected(true);
      return `已连接 · ${capabilities.tools.length} 个工具`;
    })}>{busy ? '处理中…' : connected ? '断开连接' : '连接测试'}</button>
    <p role="status" className="sub">{status}</p>
  </div>;
}
