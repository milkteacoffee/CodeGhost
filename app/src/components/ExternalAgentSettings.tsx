import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getLoginBrowser } from '../api/browserPreference';
import { sessionLeaseKey } from '../api/workspaceAdmission';
import { subscriptionGateways, type SubscriptionGateway } from '../api/subscriptionGateways';
import { Cable, ChevronRight, ExternalLink, RefreshCw, Square, Play, Terminal } from 'lucide-react';
import { EXTERNAL_AGENTS, externalAgentRequest, externalAgentOutput, rememberedExternalRun, rememberExternalRun,
  type ExternalAgentConfig, type ExternalAgentKind, type ExternalAgentTransport, type ExternalAgentRun } from '../api/externalAgents';
import { containsPastedCredential } from '../api/pasteConfig/chatGuard';
import { ProviderBrandIcon } from './ProviderBrandIcon';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { SettingsDisclosure } from './SettingsDisclosure';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import { useAutoSave, type SaveLeaveGuard } from './useAutoSave';
import './external-agent-settings.css';
import { ExternalRunCacheObservation } from './ExternalCacheObservations';

/** 官方账号留在官方 CLI，设置页仅保存路径与模型并托管明确提交的任务。 */
export function ExternalAgentSettings({ workspacePath, sessionId, transport = externalAgentRequest, onBeforeLeave, openDocs, onGateway, gatewayBusy, configuredGateways }: {
  sessionId?: string;
  configuredGateways?: (SubscriptionGateway | undefined)[];
  onGateway?: (kind: SubscriptionGateway) => void; gatewayBusy?: boolean;
  workspacePath: string; transport?: ExternalAgentTransport; onBeforeLeave?: SaveLeaveGuard; openDocs?: (url: string) => void;
}) {
  const [kind, setKind] = useState<ExternalAgentKind>('codex');
  const [configs, setConfigs] = useState<ExternalAgentConfig[]>([]);
  const [draft, setDraft] = useState<ExternalAgentConfig>({ kind: 'codex', program: '', model: '' });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [run, setRun] = useState<ExternalAgentRun>();
  const alive = useRef(0);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  const invalidate = useCallback(() => { alive.current++; }, []);
  const acting = useRef(false);
  const saved = useRef<ExternalAgentConfig[]>([]);
  const autoSave = useAutoSave();
  const flush = autoSave.flush;
  useEffect(() => {
    onBeforeLeave?.(async () => !acting.current && flush());
    return () => onBeforeLeave?.(undefined);
  }, [onBeforeLeave, flush]);
  useEffect(() => {
    const token = ++alive.current;
    void transport({ command: 'read' }, workspacePath).then(result => {
      if (token !== alive.current) return;
      saved.current = result.configs ?? []; setConfigs(saved.current);
      setDraft(saved.current.find(item => item.kind === 'codex') ?? { kind: 'codex', program: '', model: '' });
      setRun(rememberedExternalRun(workspacePath, 'codex')); setLoaded(true);
    }).catch(reason => { if (token === alive.current) setError(String(reason)); });
    return invalidate;
  }, [transport, workspacePath, invalidate]);
  const selected = EXTERNAL_AGENTS.find(item => item.kind === kind)!;
  const running = run?.snapshot.running;

  useEffect(() => {
    if (!run?.snapshot.running) return;
    const token = alive.current, id = run.runId;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await transport({ command: 'status', runId: id }, workspacePath) as ExternalAgentRun;
        const accepted = rememberExternalRun(workspacePath, kind, result, id);
        if (disposed || token !== alive.current) return;
        setRun(accepted);
        if (accepted.snapshot.running) timer = setTimeout(poll, 800);
      } catch (reason) {
        if (!disposed && token === alive.current) setError(`输出读取未完成：${String(reason)}。可重试读取或停止；不会重复提交任务。`);
      }
    };
    timer = setTimeout(poll, 300);
    return () => { disposed = true; clearTimeout(timer); };
  }, [kind, run?.runId, run?.snapshot.running, transport, workspacePath]);

  function edit(patch: Partial<ExternalAgentConfig>) {
    const next = { ...draft, ...patch }; setDraft(next);
    autoSave.schedule(JSON.stringify(next), async () => {
      const expected = saved.current.find(item => item.kind === next.kind) ?? null;
      const result = await transport({ command: 'save', config: next, expected }, workspacePath);
      saved.current = result.configs ?? saved.current; setConfigs(saved.current);
    }, 'external:' + kind);
  }
  async function select(next: ExternalAgentKind) {
    if (acting.current || !await autoSave.flush()) return;
    alive.current++; setKind(next); setError(''); setPrompt('');
    setDraft(saved.current.find(item => item.kind === next) ?? { kind: next, program: '', model: '' });
    setRun(rememberedExternalRun(workspacePath, next));
  }
  async function act(command: 'probe' | 'start' | 'stop' | 'status') {
    if (acting.current) return;
    acting.current = true; setBusy(true); setError('');
    const token = alive.current;
    try {
      if (!await autoSave.flush()) return;
      if (command === 'start' && containsPastedCredential(prompt)) throw new Error('任务包含疑似凭据，请移除后再提交；登录请使用官方终端。');
      if (token !== alive.current) return;
      if (command === 'start' && currentSession.current !== sessionId) throw new Error('当前会话已切换，未提交 CLI 任务。请重新确认。');
      const request = command === 'start' ? { command, kind, prompt, ...(sessionId && { sessionKey: sessionLeaseKey(sessionId) }) } as const
        : command === 'probe' ? { command, kind } as const : { command, runId: run!.runId } as const;
      const result = await transport(request, workspacePath) as ExternalAgentRun;
      const accepted = rememberExternalRun(workspacePath, kind, result, command === 'status' || command === 'stop' ? run!.runId : undefined);
      if (token === alive.current) setRun(accepted);
    } catch (reason) {
      if (token === alive.current) setError(String(reason));
    } finally { acting.current = false; if (token === alive.current) setBusy(false); }
  }
  return <div className="mm-workspace external-agent-settings">
    <nav className="mm-provider-list" aria-label="官方 CLI 列表">
      {onGateway && <><div className="external-agent-group">主对话 · 兼容网关</div>
        {subscriptionGateways.map(item => <button key={item.id} type="button" aria-label={item.name + ' 订阅网关'}
          title={configuredGateways?.includes(item.id) ? '编辑现有连接' : '需要服务提供的 API 地址和密钥'}
          disabled={busy || gatewayBusy} onClick={() => onGateway(item.id)}>
          <Cable size={16}/><span>{item.name}</span><ChevronRight size={13} aria-hidden="true"/>
        </button>)}</>}
      <div className="external-agent-group">官方 CLI · 独立任务</div>
      {EXTERNAL_AGENTS.filter(item => item.kind !== 'zcode' || onGateway).map(item =>
      <button type="button" key={item.kind} aria-label={item.name} aria-current={kind === item.kind ? 'page' : undefined} disabled={!loaded || busy}
        onClick={() => void select(item.kind)}><ProviderBrandIcon providerId={item.providerId} name={item.name} /><span>{item.name}</span>
        <i className="mm-provider-dot" data-status="unverified" title={configs.some(config => config.kind === item.kind) ? '已保存配置，账号由官方 CLI 判断' : '尚未配置'} /></button>)}</nav>
    <div className="mm-provider-content"><section className="mm-setup-section">
      <header className="external-agent-heading"><Terminal size={16} /><h3>{selected.name}</h3><AutoSaveIndicator status={autoSave.status} error={autoSave.error} /></header>
      <p className="muted">{selected.access}</p>
      <label>程序位置<Input aria-label="官方 CLI 程序位置" placeholder="留空从 PATH 查找，或填写绝对路径" value={draft.program}
        disabled={!loaded || busy || running} onChange={event => edit({ program: event.target.value })} /></label>
      {kind !== 'zcode' && <label>模型 ID<Input aria-label="CLI 模型 ID" placeholder="留空使用官方 CLI 默认模型" value={draft.model}
        disabled={!loaded || busy || running} onChange={event => edit({ model: event.target.value })} /></label>}
      <div className="external-agent-actions"><Button disabled={!loaded || busy || running || !workspacePath} onClick={() => void act('probe')}><RefreshCw size={13} />检查版本</Button>
        <a href={selected.docs} target="_blank" rel="noreferrer" onClick={event => {
          event.preventDefault();
          if (openDocs) openDocs(selected.docs);
          else void invoke('open_external_https_url', { browser: getLoginBrowser(), url: selected.docs }).catch(reason => setError(String(reason)));
        }}><ExternalLink size={13} />官方安装与登录</a>
        {autoSave.status === 'error' && <Button onClick={() => void autoSave.retry()}>重试保存</Button>}</div>
      <SettingsDisclosure label="登录与费用说明"><p>请在系统终端运行 <code>{selected.login}</code> 完成官方登录。CodeGhost 不导入登录令牌，也不把订阅转换成 API Key。</p>
        <p>CLI 使用自己的账号、模型与工具审批。订阅是否覆盖本次调用由供应商决定，剩余额度与费用未知，不会自动转用 CodeGhost API 连接。</p>
        <p>百炼、智谱、MiniMax 等 Coding Plan 使用供应商指定的 Key、地址与模型，在 API 渠道配置；普通聊天订阅不自动获得 API 权益。</p></SettingsDisclosure>
    </section>
    <section className="mm-setup-section"><h3>交由官方 CLI 执行</h3>
      <p className="muted">{workspacePath ? `当前项目：${workspacePath}` : '请先选择项目目录。'} · 最长 10 分钟</p>
      {!selected.executable && <p role="status">此 CLI 的自动执行授权仍在适配，可先在官方终端操作。</p>}
      <textarea aria-label="CLI 任务" placeholder="描述要交给此 CLI 的任务…" rows={4} maxLength={16000} value={prompt}
        disabled={!selected.executable || busy || running} onChange={event => setPrompt(event.target.value)} />
      <div className="external-agent-actions"><Button variant="primary" disabled={!loaded || busy || running || !workspacePath || !prompt.trim() || !selected.executable}
        onClick={() => void act('start')}><Play size={13} />执行任务</Button>
        {run && <Button disabled={busy} onClick={() => void act('status')}><RefreshCw size={13} />读取输出</Button>}
        {running && <Button disabled={busy} onClick={() => void act('stop')}><Square size={13} />停止任务</Button>}</div>
      {run && <><p role="status">{run.timedOut ? '已超时，进程已停止' : run.snapshot.running ? run.probe ? '正在检查版本' : 'CLI 正在执行'
        : run.snapshot.exit_code === 0 ? run.probe ? '版本检查已结束' : 'CLI 已退出 · 项目结果待验证' : `CLI 已退出 · 退出码 ${run.snapshot.exit_code ?? '未知'}`}</p>
        <pre className="external-agent-output" aria-label="CLI 输出" tabIndex={0}>{externalAgentOutput(run) || '等待 CLI 输出…'}</pre>{kind !== 'zcode' && kind !== 'copilot' && <ExternalRunCacheObservation kind={kind} run={run}/>}</>}
      <SettingsDisclosure label="执行边界"><p>需在安全与权限中允许本机访问。外部 CLI 使用自己的工具循环和审批；CodeGhost 的逐项工具审批、Token 预算不覆盖该进程。</p>
        <p>不自动安装、登录或跳过审批。CLI 可能根据本地配置调用服务或修改文件；执行期间独占当前项目写入。关闭设置仍继续运行，可返回此页停止；重启宿主后不恢复控制。</p>
        <p>退出码只代表 CLI 进程结果，需继续检查项目变更与运行测试。仅展示最近 16000 字符，输出可能被截断。</p></SettingsDisclosure>
    </section>
    {error && <p role="alert">{error}</p>}{!loaded && !error && <p role="status">正在读取 CLI 配置…</p>}
    </div>
  </div>;
}
