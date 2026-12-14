import { useEffect, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { FileDown, RefreshCw, ScanLine } from 'lucide-react';
import { configureModelTrace, exportModelTrace, getModelTraceStatus, modelTraceHealth, subscribeModelTrace, type ModelTraceMode, type ModelTraceStatus } from '../api/modelTrace';
import { Select } from './ui/Select';
import { DiagnosticsSection } from './DiagnosticsSection';
import { HelpDetails } from './HelpDetails';
import { Tooltip } from './Tooltip';
import './execution-log.css';

export function ModelTraceSettings({ productVersion }: { productVersion: string }) {
  const [status, setStatus] = useState<ModelTraceStatus>();
  const [mode, setMode] = useState<ModelTraceMode>('off');
  const [retentionDays, setRetentionDays] = useState(30);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void getModelTraceStatus().then(value => { if (active) { setStatus(value); setMode(value.mode); setRetentionDays(value.retentionDays); } })
      .catch(() => { if (active) setError('无法读取模型 Trace 状态，请重试；不会因此自动开启采集。'); });
    return () => { active = false; };
  }, []);
  const refresh = async () => {
    setBusy(true); setError('');
    try {
      const value = await getModelTraceStatus();
      setStatus(value); setMode(value.mode); setRetentionDays(value.retentionDays); setAcknowledged(false);
    } catch { setError('无法读取模型 Trace 状态，请检查本机存储后重试。'); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const value = await configureModelTrace({ mode, retentionDays }, acknowledged);
      setStatus(value); setAcknowledged(false);
      setMessage(value.mode === 'off' ? '已停止新增采集，旧记录按保留策略保留。' : '已保存，仅采集后续请求，不会回补此前对话。');
    } catch { setError('Trace 配置未确认保存，请刷新检查目录权限或重试。'); }
    finally { setBusy(false); }
  };
  const exportZip = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const path = await save({ title: '导出模型请求 Trace（可能含敏感业务正文）', defaultPath: 'CodeGhost-模型Trace-' + Date.now() + '.zip', filters: [{ name: 'Trace ZIP', extensions: ['zip'] }] });
      if (!path) return;
      const receipt = await exportModelTrace(path, productVersion);
      setMessage('已导出 ' + receipt.events + ' 条事件。请检查正文后手动交给获授权人员，不会自动上传。');
      setStatus(await getModelTraceStatus());
    } catch { setError('Trace 导出未完成，请检查目录权限、已有同名文件或损坏记录；不会静默跳过异常记录。'); }
    finally { setBusy(false); }
  };
  const changed = status && (status.mode !== mode || status.retentionDays !== retentionDays);
  return <DiagnosticsSection title="模型请求 Trace" icon={ScanLine} actions={<>
    <Tooltip label="刷新 Trace 状态"><button className="btn ghost" type="button" aria-label="刷新 Trace 状态" disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} strokeWidth={1.5} /></button></Tooltip>
    <button className="btn" type="button" disabled={busy || !status} onClick={() => void exportZip()}><FileDown size={16} strokeWidth={1.5} />导出 Trace ZIP</button>
  </>}>
    <div className="trace-settings-fields grid grid-cols-2 gap-4">
      <label className="flex flex-col gap-2 text-sm">采集范围<Select aria-label="Trace采集范围" value={mode} disabled={busy} onChange={event => { setMode(event.target.value as ModelTraceMode); setAcknowledged(false); }}>
        <option value="off">关闭（默认）</option><option value="metadata">仅请求元数据</option><option value="content">元数据 + 脱敏请求正文</option>
      </Select></label>
      <label className="flex flex-col gap-2 text-sm">本地保留期<Select aria-label="Trace保留期" value={retentionDays} disabled={busy} onChange={event => setRetentionDays(Number(event.target.value))}>
        <option value="7">7天</option><option value="30">30天</option><option value="90">90天</option>
      </Select></label>
    </div>
    {changed && mode === 'content' && <div className="rounded-xl bg-amber-500/5 p-4 text-sm text-muted">
      <p>正文可能包含提示词、源码和工具结果。仅在已告知使用者、获得必要授权后开启；脱敏不能保证移除全部商业或个人信息。</p>
      <label className="mt-3 flex items-start gap-2"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} disabled={busy} />我已确认采集范围与必要授权，理解正文包含敏感业务信息。</label>
    </div>}
    {status && <p className="sub" role="status">{status.mode === 'off' ? '采集已关闭' : status.mode === 'content' ? '正在采集：含脱敏请求正文' : '正在采集：仅元数据'} · {status.fileCount} 条事件 · {(status.totalBytes / 1024 / 1024).toFixed(1)} MiB</p>}
    <HelpDetails label="采集边界、隐私与企业管控">
      <p>覆盖本平台全部已连接模型的后续请求，不区分公司或个人接入点。记录供应商/模型、协议、会话与请求编号、源站、时间、HTTP状态、供应商请求ID及聊天Token结果；应用层重试与切换逐次记录，不等于底层网络抓包。元数据不包含用途正文，不能单独判断是否在做无关开发。</p>
      <p>正文只在明确启用后记录，移除认证头、已知凭据、原生思考回放和内联媒体。单请求正文超4 MiB、二进制或非JSON仅标记省略；不保存响应正文。仅覆盖平台统一模型传输通道，不回补历史、不监控其他软件，不调用模型评判用途。</p>
      <p>最多保留128 MiB或4000条事件，先淘汰最旧记录；关闭不删除既有正文。保存位置：{status?.directory ?? '本机应用数据目录/model-trace'}。导出含JSONL和清单，仅代表保留范围，不是完整账单。</p>
      <p>媒体生成只记录请求与传输状态，不据此判定生成或业务任务成功；未保存计数仅反映当前桌面窗口运行期，不包含其他进程或历史故障，不能用零缺失计数证明审计完整。</p>
      <p>本地文件可被本机用户修改或删除，不具备防篡改或强制管理员策略。要防止公司额度被绕过使用，需另接企业模型网关、员工认证与不可篡改服务端留存；本功能不冒充这类能力。</p>
    </HelpDetails>
    {changed && <div className="flex items-center justify-end"><button className="btn primary" type="button" disabled={busy || mode === 'content' && !acknowledged} onClick={() => void apply()}>{busy ? '处理中…' : '保存 Trace 设置'}</button></div>}
    {error && <p className="execution-log-error" role="alert">{error}</p>}{message && <p className="execution-log-message" role="status">{message}</p>}
  </DiagnosticsSection>;
}

export function ModelTraceNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [health, setHealth] = useState(modelTraceHealth);
  useEffect(() => {
    const unsubscribe = subscribeModelTrace(() => setHealth(modelTraceHealth()));
    void getModelTraceStatus().catch(() => {});
    return unsubscribe;
  }, []);
  if (health.mode === 'off' && !health.error) return null;
  return <div className="flex shrink-0 items-center justify-center gap-2 bg-amber-500/5 px-3 py-1 text-xs text-muted" role="status">
    <ScanLine size={13} strokeWidth={1.5} /><span>{health.error ? '模型Trace存在未保存记录' : health.mode === 'content' ? '模型Trace采集中 · 含脱敏请求正文' : '模型Trace采集中 · 仅元数据'}</span>
    <Tooltip label="查看模型 Trace 设置" description={health.error ?? '本地采集已启用，不会自动上传；点击查看采集范围与导出。'}><button className="btn ghost" type="button" onClick={onOpenSettings}>查看</button></Tooltip>
  </div>;
}
