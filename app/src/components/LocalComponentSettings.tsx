import { useEffect, useState } from 'react';
import { HelpDetails } from './HelpDetails';
import { SettingsDisclosure } from './SettingsDisclosure';
import { Tooltip } from './Tooltip';
import { I } from './Icons';
import { getAgentSettings, isAutomaticallyManagedLanguageServer, saveAgentSettings } from '../api/agentSettings';
import { automaticLanguageServers, localComponentStatus, type LocalComponent } from '../api/localComponentConfiguration';
import { ensureLocalComponents, type LocalComponentState } from '../api/localComponents';
import { disconnectLanguageServers } from '../api/lsp';
import { COMPONENT_GROUPS, componentStatusBadge, localComponentGroup } from '../api/localComponentPresentation';
import './interaction-polish.css';
import { ShellBackendSettings } from './ShellBackendSettings';

export function useLocalComponents(workspacePath: string) {
  const [state, setState] = useState<LocalComponentState | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(true);
  const [settings, setSettings] = useState(getAgentSettings);
  useEffect(() => {
    const update = () => setSettings(getAgentSettings());
    window.addEventListener('codeghost:agent-settings', update);
    return () => window.removeEventListener('codeghost:agent-settings', update);
  }, []);
  useEffect(() => {
    let active = true;
    setState(null); setBusy(true);
    void ensureLocalComponents(workspacePath, revision > 0).then(next => {
      if (active) { setState(next); setSettings(getAgentSettings()); setBusy(false); }
    });
    return () => { active = false; };
  }, [workspacePath, revision, settings.autoDetectLocalComponents]);
  return { state, settings, busy, refresh: () => setRevision(value => value + 1) };
}

export function LocalComponentReport({ state, compact = false, collapsed = false }: { state: LocalComponentState | null; compact?: boolean; collapsed?: boolean }) {
  const settings = getAgentSettings();
  if (!state) return <p role="status">正在识别并接入本机组件…</p>;
  if (state.status === 'disabled') return <p>本机组件自动识别已关闭；手动配置仍保留。</p>;
  if (state.status === 'error') return <p role="alert">本机组件识别失败：{state.error}。未将发现结果当作已配置。</p>;
  const components = state.report?.components ?? [];
  const warnings = state.report?.warnings ?? [];
  const found = components.filter(component => component.command);
  const missing = components.filter(component => !component.command);
  const enabled = automaticLanguageServers(settings);
  const list = <>
    <HelpDetails label="识别说明"><p>文件存在仅代表已发现；版本、SDK 和语义能力在实际使用时验证。不会安装、联网下载或执行项目脚本。</p></HelpDetails>
    <ComponentList components={found} />
    {!compact && missing.length > 0 && <SettingsDisclosure label={<>未发现的可选组件（{missing.length}）</>}><ComponentList components={missing} /></SettingsDisclosure>}
    {compact && missing.length > 0 && <p>另 {missing.length} 项未发现；设置 → 开发者设置 → 代码智能可查看完整清单。</p>}
  </>;
  return <div className="local-component-report">
    <p>本机已发现 {found.length} 项 · 已自动配置 {enabled.length} 个语言服务器</p>
    {collapsed ? <SettingsDisclosure label="组件清单" icon="i-toolbox" summary={found.length + ' 项已发现'}>{list}</SettingsDisclosure> : list}
    {!!warnings.length && <p className="language-support-warning" role="status">{warnings[0]}</p>}
    {warnings.length > 1 && <SettingsDisclosure label="识别范围与忽略项" icon="i-info" summary={'另 ' + (warnings.length - 1) + ' 项说明'}>
      {warnings.slice(1).map((warning, position) => <p className="sub" key={position}>{warning}</p>)}
    </SettingsDisclosure>}
  </div>;
}

function ComponentList({ components }: { components: LocalComponent[] }) {
  const settings = getAgentSettings();
  if (!components.length) return null;
  return <>{COMPONENT_GROUPS.map(group => {
    const items = components.filter(component => localComponentGroup(component) === group.id);
    if (!items.length) return null;
    return <SettingsDisclosure className="local-component-group" key={group.id} label={<><span>{group.label}</span><small>{items.length} 项</small></>} icon="i-chev-r">

      <ul className="local-component-list">{items.map(component => {
        const status = localComponentStatus(component, settings);
        const badge = componentStatusBadge(status);
        return <li key={component.id}><SettingsDisclosure label={<>
          <strong>{component.name}</strong><span title={status} className={'component-status' + (badge.available ? ' available' : '')}>{badge.label}</span>
          <I name="i-chev-d" size={11} /></>} icon="i-toolbox">
          <small className="component-status-detail">{status}</small>
          {component.command && <code>{component.command}{component.args.length ? ' ' + component.args.join(' ') : ''}</code>}
          {component.source === 'bundled' && <small>来源：随包运行工具</small>}
        </SettingsDisclosure></li>;
      })}</ul>
    </SettingsDisclosure>;
  })}</>;
}

export function LocalComponentSettings({ workspacePath }: { workspacePath: string }) {
  const { state, settings, busy, refresh } = useLocalComponents(workspacePath);
  const [controlError, setControlError] = useState('');
  const enabled = settings.autoDetectLocalComponents !== false;
  const toggle = () => {
    setControlError('');
    saveAgentSettings({ ...getAgentSettings(), autoDetectLocalComponents: !enabled,
      languageServers: getAgentSettings().languageServers.map(server => !enabled || !isAutomaticallyManagedLanguageServer(server)
        ? server : { ...server, autoDetected: { ...server.autoDetected!, available: false } }) });
    if (enabled) void disconnectLanguageServers().catch(error => setControlError('自动路由已关闭，但停止现有语言服务器失败：' + String(error)));
  };
  const restore = () => { saveAgentSettings({ ...getAgentSettings(), ignoredLocalComponents: [] }); refresh(); };
  return <section className="settings-group" aria-label="本机组件自动配置">
    <SettingsDisclosure label="本机组件" icon="i-toolbox" summary={busy ? '识别中' : !enabled ? '自动配置已关闭' : state?.status === 'error' ? '识别失败' : `${state?.report?.components.filter(item => item.command).length ?? 0} 项已发现`}
      actions={<Tooltip label="重新识别本机组件" description="检查已安装组件，不安装或下载工具链。"><button type="button" className="btn" aria-label="重新识别本机组件" disabled={busy || !enabled} onClick={refresh}>{busy ? '正在识别…' : '重新识别'}</button></Tooltip>}>
    <Tooltip label="自动配置范围" description="仅检查系统 PATH 与标准目录；不扫描磁盘、读取密钥或添加 MCP。手动配置、停用和删除优先。"><label className="settings-inline-control"><input type="checkbox" checked={enabled} onChange={toggle} /> 自动配置已发现组件</label></Tooltip>
    {(settings.ignoredLocalComponents?.length ?? 0) > 0 && <button type="button" className="btn" onClick={restore}>恢复已忽略的自动配置（{settings.ignoredLocalComponents!.length}）</button>}
    <LocalComponentReport state={state} collapsed />
    <ShellBackendSettings />
    </SettingsDisclosure>
    {state?.status === 'error' && <p role="alert">本机组件识别失败，展开“本机组件”查看详情或重新识别。</p>}
    {controlError && <p role="alert">{controlError}</p>}
  </section>;
}
