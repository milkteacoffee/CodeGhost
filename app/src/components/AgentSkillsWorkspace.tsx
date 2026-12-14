import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAgentSettings, saveAgentSettings, newUserSkill, newMcpServer, type AgentSettings } from '../api/agentSettings';
import { listProjectSkills, type ProjectSkill } from '../api/instructions';
import { removeMcpHeaders, removeMcpOAuthCredential } from '../api/mcpSecrets';
import { disconnectMcpServer, listMcpServers } from '../api/mcp';
import { filterSkillCatalog, skillCatalogEntries, skillCatalogTogglePatch, SKILL_KIND_LABELS, type SkillCatalogFilter } from '../api/skillCatalogPresentation';
import type { SettingsTab } from '../api/settingsViewPrefs';
import type { LearnedSkillCandidate } from '../api/skillLearning';
import { I } from './Icons';
import { Switch } from './ui/Switch';
import { SkillCatalogCard } from './SkillCatalogCard';
import { SkillDocumentDetails } from './SkillDocumentDetails';
import { McpServerDetails } from './McpServerDetails';
import { SettingsWorkspaceFrame } from './SettingsWorkspaceFrame';
import { SkillLearningPanel } from './SkillLearningPanel';
import { McpAuditSettings } from './McpAuditSettings';
import { McpConnectorCatalog } from './McpConnectorCatalog';
import { installConnector } from '../api/connectorCatalog';
import { Button } from './ui/Button';
import { HelpDetails } from './HelpDetails';
import { SegmentedControl } from './SegmentedControl';
import { SettingsDisclosure } from './SettingsDisclosure';
import { ActionButton } from './ActionTooltip';
import { PanelState } from './PanelState';
import './agent-skills-workspace.css';
import './settings-architecture.css';

const FILTERS: [SkillCatalogFilter, string][] = [['all', '全部能力'], ['skills', '技能'], ['mcp', 'MCP 服务器'], ['user', '自定义技能']];

/** 技能仓库只管理已有配置；详情按选中项读取，所有连接仍由用户显式发起。 */
export function AgentSkillsWorkspace({ workspacePath, candidates = [], onClose, embedded = false, onNavigate, onSettingsChange, initialFilter = 'all', onFilterChange }: {
  workspacePath?: string; candidates?: LearnedSkillCandidate[]; onClose: () => void;
  embedded?: boolean; onNavigate?: (tab: SettingsTab) => void; onSettingsChange?: (settings: AgentSettings) => void;
  initialFilter?: SkillCatalogFilter;
  onFilterChange?: (filter: SkillCatalogFilter) => void;
}) {
  const [settings, setSettings] = useState(getAgentSettings);
  const [project, setProject] = useState<ProjectSkill[]>([]);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [connections, setConnections] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [localFilter, setLocalFilter] = useState<SkillCatalogFilter>(initialFilter);
  const filter = onFilterChange ? initialFilter : localFilter;
  const setFilter = (value: SkillCatalogFilter) => { if (onFilterChange) onFilterChange(value); else setLocalFilter(value); };
  const [showCatalog, setShowCatalog] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    const refresh = () => setSettings(getAgentSettings());
    window.addEventListener('codeghost:agent-settings', refresh);
    return () => { alive.current = false; window.removeEventListener('codeghost:agent-settings', refresh); };
  }, []);
  useEffect(() => {
    let active = true; setProject([]); setError('');
    setSelected(value => value?.startsWith('project:') ? undefined : value);
    if (workspacePath) void listProjectSkills(workspacePath).then(rows => {
      if (active) setProject(rows);
    }, () => { if (active) setError('项目技能读取失败；内置和自定义技能仍可管理。'); });
    return () => { active = false; };
  }, [workspacePath]);
  const serverIds = settings.mcpServers.map(server => server.id).join('\n');
  const refreshConnections = useCallback(async () => {
    if (!serverIds) { setConnections({}); return; }
    try {
      const rows = await listMcpServers();
      if (alive.current) {
        setConnections(Object.fromEntries(serverIds.split('\n').map(id => [id, rows.some(row => row.server_id === id && row.connected)])));
        setConnectionError('');
      }
    } catch { if (alive.current) { setConnections({}); setConnectionError('连接状态暂不可用；请在配置中重新检测。'); } }
  }, [serverIds]);
  useEffect(() => { void refreshConnections(); }, [refreshConnections]);
  const update = (patch: Partial<AgentSettings> | ((latest: AgentSettings) => Partial<AgentSettings>)) => {
    try {
      const latest = getAgentSettings();
      saveAgentSettings({ ...latest, ...(typeof patch === 'function' ? patch(latest) : patch) });
      const saved = getAgentSettings(); setSettings(saved); onSettingsChange?.(saved); setError(''); return true;
    } catch (failure) { setError(failure instanceof Error ? failure.message : '设置保存失败，原配置已保留。'); return false; }
  };
  const entries = useMemo(() => skillCatalogEntries(settings, project), [settings, project]);
  const shown = filterSkillCatalog(entries, filter, query);
  const current = shown.find(entry => entry.id === selected);
  const currentId = current?.id;
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!currentId) return;
    const frame = requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [currentId]);
  const user = settings.userSkills.find(skill => skill.id === current?.sourceId && current.kind === 'user');
  const server = settings.mcpServers.find(item => item.id === current?.sourceId && current.kind === 'mcp');
  const addSkill = () => {
    const skill = newUserSkill();
    if (update(latest => ({ userSkills: [...latest.userSkills, skill] }))) { setFilter('all'); setQuery(''); setSelected('user:' + skill.id); }
  };
  const addServer = () => {
    const server = newMcpServer();
    if (update(latest => ({ mcpServers: [...latest.mcpServers, server] }))) { setFilter('mcp'); setQuery(''); setSelected('mcp:' + server.id); }
  };
  const addConnector = (id: string) => {
    const result = installConnector(getAgentSettings().mcpServers, id, { workspacePath });
    if (!result.installed) { setError(result.reason ?? '未能添加连接器'); return; }
    if (update({ mcpServers: result.servers })) {
      const added = result.servers.find(item => !settings.mcpServers.some(existing => existing.id === item.id));
      setFilter('mcp'); setQuery(''); if (added) setSelected(`mcp:${added.id}`);
    }
  };
  const remove = async () => {
    if (!current || deleting || !window.confirm('删除“' + current.name + '”？此操作不会删除项目文件。')) return;
    setDeleting(true);
    try {
      let saved = false;
      if (server) {
        await disconnectMcpServer(server.id);
        await Promise.all([removeMcpHeaders(server.id), removeMcpOAuthCredential(server.id)]);
        saved = update(latest => ({ mcpServers: latest.mcpServers.filter(item => item.id !== server.id) }));
      } else if (user) saved = update(latest => ({ userSkills: latest.userSkills.filter(item => item.id !== user.id) }));
      if (saved && alive.current) setSelected(value => value === current.id ? undefined : value);
    } catch { if (alive.current) setError('删除未完成，配置已保留；请检查授权或服务状态。'); }
    finally { if (alive.current) setDeleting(false); }
  };
  const content = <div className="skills-workspace skills-embedded">
    <div className="skills-workspace-body">
      <section className="skills-catalog" aria-label="技能与服务列表">
        <div className="skills-catalog-tools">
          <label className="skills-search"><I name="i-search" size={16} /><input type="search" aria-label="搜索技能与服务"
            placeholder="搜索名称或描述" value={query} onChange={event => setQuery(event.target.value)} /></label>
          <SegmentedControl label="能力类型" className="skills-filters" value={filter} onChange={setFilter}
            options={FILTERS.map(([value, label]) => ({ value, label }))} />
          {filter === 'mcp' ? <>
            <Button aria-expanded={showCatalog} onClick={() => setShowCatalog(value => !value)}><I name="i-library" size={15} />{showCatalog ? '收起目录' : '浏览目录'}</Button>
            <Button variant="primary" onClick={addServer}><I name="i-plus" size={15} />添加 Server</Button>
          </> : <Button variant="primary" onClick={addSkill}><I name="i-plus" size={15} />新建技能</Button>}
        </div>
        <div id="capability-list" role="region" aria-label="能力列表">
        {filter !== 'mcp' && <SettingsDisclosure label="技能偏好" summary={settings.skillsEnabled ? '已启用' : '已停用'}>
        <div className="skills-catalog-options">
          <label>启用 Skills<Switch checked={settings.skillsEnabled} aria-label="启用 Skills" onCheckedChange={skillsEnabled => update({ skillsEnabled })} /></label>
          <label>自动发现项目 Skills<Switch checked={settings.autoDiscoverSkills} disabled={!settings.skillsEnabled} aria-label="自动发现项目 Skills" onCheckedChange={autoDiscoverSkills => update({ autoDiscoverSkills })} /></label>
        </div></SettingsDisclosure>}
        {error && <p role="alert" className="skills-error">{error}</p>}
        {connectionError && <p role="status" className="sub">{connectionError}</p>}
        {filter !== 'mcp' && !!candidates.length && <SkillLearningPanel candidates={candidates} onSaved={() => setSettings(getAgentSettings())} />}
        {filter === 'mcp' && showCatalog && <McpConnectorCatalog servers={settings.mcpServers} onAdd={addConnector} />}
        <div className="skills-card-grid">{shown.map(entry => <SkillCatalogCard key={entry.id} entry={entry} selected={selected === entry.id}
          disabled={entry.kind === 'project' || entry.kind !== 'mcp' && !settings.skillsEnabled}
          connected={entry.kind === 'mcp' ? connections[entry.sourceId] : undefined}
          onSelect={() => setSelected(entry.id)} onToggle={enabled => update(latest => skillCatalogTogglePatch(latest, entry, enabled))} />)}</div>
        {!shown.length && <PanelState title="没有匹配的技能或服务" description={filter === 'mcp' ? '可以调整关键词，浏览目录或添加 MCP 服务器。' : '可以调整关键词，或新建自定义技能。'} />}
        {filter === 'mcp' && <>
          <McpAuditSettings />
          <HelpDetails label="MCP 连接与安全规则"><p>添加预设保持停用。仅已确认连接的服务可供 Agent 使用，连接中断后不自动重放结果不确定的调用。远程地址强制HTTPS，本机可使用HTTP；SSE消息端点必须同源，请求头和OAuth令牌沿用系统凭据存储。</p></HelpDetails>
        </>}
        </div>
      </section>
      <aside ref={detailRef} className={'skills-detail' + (!current ? ' skills-detail-empty' : '')} aria-label="能力详情" key={(current?.id ?? 'empty') + (current?.kind === 'project' ? workspacePath : '')}>
        {!current ? <PanelState title="选择一项能力" description="查看完整说明与配置。连接器通过已配置的 MCP 服务接入。" /> : <>
          <div className="skills-detail-heading"><div><small>{SKILL_KIND_LABELS[current.kind]}</small><h2>{current.name}</h2></div>
            <ActionButton className="icon-btn" aria-label="关闭能力详情" onClick={() => setSelected(undefined)}><I name="i-x" size={16} /></ActionButton></div>
          <p className="skills-detail-description">{current.description}</p>
          {current.kind === 'project' && <p className="sub">项目技能随“自动发现项目 Skills”统一管理，不修改项目里的 SKILL.md。</p>}
          {server ? <McpServerDetails key={server.id} server={server} workspacePath={workspacePath} onConnectionChange={refreshConnections}
            onChange={patch => update(latest => ({ mcpServers: latest.mcpServers.map(item => item.id === server.id ? { ...item, ...patch } : item) }))} />
            : <SkillDocumentDetails name={current.sourceId} content={current.content} project={current.kind === 'project'} workspacePath={workspacePath}
              editable={user} onChange={patch => update(latest => ({ userSkills: latest.userSkills.map(item => item.id === user?.id ? { ...item, ...patch } : item) }))} />}
          {(user || server) && <button type="button" className="btn danger skill-remove" disabled={deleting} onClick={() => void remove()}>{deleting ? '删除中…' : '删除' + (server ? '服务' : '技能')}</button>}
        </>}
      </aside>
    </div>
  </div>;
  if (embedded) return content;
  return <SettingsWorkspaceFrame selected="skills" onSelect={onNavigate ?? (() => {})} onBack={onClose}>{content}</SettingsWorkspaceFrame>;
}
