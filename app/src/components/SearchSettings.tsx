import { SettingsDisclosure } from './SettingsDisclosure';
import { Switch } from './ui/Switch';
import { useEffect, useState } from 'react';
import { HelpDetails } from './HelpDetails';
import type { AgentSettings } from '../api/agentSettings';
import { fetchOfficialSearchStatus, type OfficialSearchStatus } from '../api/officialSearch';
import { SEARCH_PROVIDER_PRESETS } from '../api/webSearch';
import './search-settings.css';

interface SearchSettingsProps {
  settings: AgentSettings;
  onChange: (patch: Partial<AgentSettings>) => void;
}

export function SearchSettings({ settings, onChange }: SearchSettingsProps) {
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState<OfficialSearchStatus | null>(null);
  const [request, setRequest] = useState<AbortController | null>(null);
  useEffect(() => () => request?.abort(), [request]);
  const preset = SEARCH_PROVIDER_PRESETS.find(item => item.id === settings.webSearchProvider)
    ?? SEARCH_PROVIDER_PRESETS[0];
  const official = preset.id === 'official';
  const scope = status?.curated ? '自建编程资料库仅检索已收录的公开资料。'
    : status ? '官网未确认搜索范围，查询可能转交外部搜索服务。'
    : '自建编程资料库仅覆盖已收录内容，当前范围待检测。';
  const check = async () => {
    const controller = new AbortController();
    setRequest(controller);
    setChecking(true);
    setStatus(null);
    try {
      const result = await fetchOfficialSearchStatus(controller.signal);
      if (!controller.signal.aborted) setStatus(result);
    } catch (error) {
      if (!controller.signal.aborted) setStatus({ ready: false, curated: false,
        message: error instanceof Error ? error.message : '官网服务检测失败' });
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  };
  return <div className="set-sec agent-settings-pane search-settings">
    <div className="settings-section-head">
      <div><h3>联网搜索</h3><div className="sub">Agent 按需查找公开资料，搜索摘要仅供参考。</div></div>
      <Switch
        aria-label="开启联网搜索" checked={settings.webSearchEnabled}
        onCheckedChange={() => onChange({ webSearchEnabled: !settings.webSearchEnabled })} />
    </div>
    <div className="search-official-card">
      <div className="settings-section-head">
        <div><strong>官方搜索</strong><div className="sub">{scope}无需密钥。</div></div>
        {official ? <span className="search-hint">{settings.webSearchEnabled ? '已选择' : '已关闭'}</span> : <button className="btn" type="button"
          onClick={() => onChange({ webSearchProvider: 'official' })}>使用官方搜索</button>}
      </div>
      <p className="search-hint">仅向官网发送关键词和结果条数，不上传项目文件或模型密钥。</p>
      <HelpDetails label="搜索隐私与服务说明">
        <p>搜索请求不附带对话记录或登录令牌。请避免在关键词中包含敏感信息。</p>
        {!status && <p>旧版服务可能将查询转交外部搜索服务。</p>}
        <p>检测只查询服务状态，不发起搜索。{status?.curated
          ? '实际搜索受请求频率限制。' : '实际搜索可能受共享额度和请求频率限制。'}</p>
      </HelpDetails>
      <div className="search-service-status"><span role="status" aria-live="polite" className={status?.ready === false ? 'search-error' : undefined}>
        {checking ? '正在检测官网服务…' : status?.message ?? '官网服务待检测'}</span>
        <button className="btn primary" type="button" disabled={checking} onClick={() => void check()}>
          {checking ? '检测中…' : '检测官网服务'}</button></div>

    </div>
    <SettingsDisclosure className="search-advanced" label="自定义搜索供应商（高级）" summary={official ? '未启用' : preset.label}>

      <div className="search-provider-grid">
        {SEARCH_PROVIDER_PRESETS.filter(item => item.id !== 'official').map(item => <button key={item.id}
          type="button" aria-label={'选择 ' + item.label} aria-pressed={preset.id === item.id}
          className={'search-provider-card ' + (preset.id === item.id ? 'current' : '')}
          onClick={() => onChange({ webSearchProvider: item.id,
            webSearchEndpoint: official ? settings.webSearchEndpoint : '' })}>
          <span className="search-provider-name">{item.label}</span><span className="search-provider-note">{item.note}</span>
          <span className="search-provider-need">{item.needsKey ? '需要 API Key' : '需自建支持 JSON 的实例'}</span>
        </button>)}
      </div>
      {!official && <div className="search-config">
        <label className="search-field"><span className="lbl">{preset.needsKey ? 'API Key' : '访问令牌（可选）'}</span>
          <input type="password" aria-label="搜索 API Key" autoComplete="off" value={settings.webSearchApiKey}
            onChange={event => onChange({ webSearchApiKey: event.target.value })} /></label>
        <label className="search-field"><span className="lbl">服务地址（留空使用供应商默认地址）</span>
          <input aria-label="搜索服务地址" value={settings.webSearchEndpoint}
            placeholder={preset.endpoint || '填写你自己的 HTTPS 搜索地址'}
            onChange={event => onChange({ webSearchEndpoint: event.target.value })} /></label>
        <div className="search-hint">自定义请求直接连接所选供应商，不经过官网网关。密钥沿用本机配置存储；
          自建 SearXNG 须开启 JSON，不自动使用公共实例。
          {preset.consoleUrl && <> · <a href={preset.consoleUrl} target="_blank" rel="noreferrer">供应商文档与密钥</a></>}</div>
      </div>}
    </SettingsDisclosure>
  </div>;
}
