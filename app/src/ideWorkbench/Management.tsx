import { Button } from '../components/ui/Button';
import { ActionButton } from '../components/ActionTooltip';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, RefreshCw, ArrowLeft } from 'lucide-react';
import { request } from './protocol';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import type { KnowledgeDocument } from '../api/knowledge';
import { PanelState, WIP } from './PanelState';
import { SegmentedControl } from '../components/SegmentedControl';
import { SettingsDisclosure } from '../components/SettingsDisclosure';
import { Switch } from '../components/ui/Switch';
import { UsageSummaryMetrics } from '../components/UsageSummaryMetrics';
import { UsageActivityTrend } from '../components/UsageActivityTrend';
import { UsageProviderTrend } from '../components/UsageProviderTrend';
import type { UsageLedger } from '../api/usageLedger';
import { I } from '../components/Icons';
import { skillCatalogVisual } from '../api/skillCatalogPresentation';
import { CircleHelp } from 'lucide-react';
import { Tooltip } from '../components/Tooltip';
import { UsageDashboard } from '../components/UsageDashboard';
import type { UsageDashboardData } from '../api/usageDashboard';
import { BoundedSelect } from '../components/BoundedSelect';

interface Entry { id: string; name?: string; title?: string; description?: string; instructions?: string;
  enabled?: boolean; content?: string; rev?: number; transport?: string; endpoint?: string; args?: string;
  autoConnect?: boolean; providerId?: string; model?: string; subagentEnabled?: boolean; scope?: string; [key: string]: unknown }
interface Catalog { revision: string; userSkills: Entry[]; agents: Entry[]; mcpServers: Entry[];
  builtinSkills: Array<{ name: string; description: string; enabled: boolean }>;
  skills: Array<{ name: string; description: string; kind: string }> }
interface Memory { user: Entry[]; project: Entry[] }
interface Usage { total: { requests: number; failures: number; inputTokens: number; outputTokens: number;
  cost: number; usdCost?: number; unpricedRequests: number }; rows: Array<{ key: string; requests: number; inputTokens: number; outputTokens: number }> }
interface UsageResponse { summary: Usage; today?: { day: string; total: Usage['total'] }; trendLedger?: UsageLedger; trendLimited?: boolean; dashboard?: UsageDashboardData }

export function workspaceRequest<T>(payload: Record<string, unknown>) {
  return request<T>('inspect', { operation: 'workspace', payload });
}

/** 插件仅投影共享核心的记录与配置，所有写入继续经过核心修订/CAS。 */
export function Management({ category }: { category: string }) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [memory, setMemory] = useState<Memory>();
  const [usage, setUsage] = useState<Usage>();
  const [dashboard, setDashboard] = useState<UsageDashboardData>();
  const [days, setDays] = useState(7);
  const [today, setToday] = useState<UsageResponse['today']>();
  const [trendLedger, setTrendLedger] = useState<UsageLedger>();
  const [trendLimited, setTrendLimited] = useState(false);
  const [usageNow, setUsageNow] = useState(0);
  const [knowledge, setKnowledge] = useState<Array<{ path: string; title: string; category: string }>>([]);
  const [document, setDocument] = useState<KnowledgeDocument>();
  const [knowledgeEditor, setKnowledgeEditor] = useState<{ title: string; category: string; content: string }>();
  const [editor, setEditor] = useState<Entry>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  async function run(action: () => Promise<void>) {
    setBusy(true); setNotice(''); setFailed(false);
    try { await action(); } catch (error) { setFailed(true); setNotice(error instanceof Error ? error.message : '操作未完成'); }
    finally { setBusy(false); setLoaded(true); }
  }
  async function load() {
    if (['技能', 'MCP', '子 Agent'].includes(category)) setCatalog(await workspaceRequest<Catalog>({ action: 'catalog' }));
    if (category === '记忆') setMemory(await workspaceRequest<Memory>({ action: 'memory' }));
    if (category === '用量') {
      const result = await workspaceRequest<UsageResponse>({ action: 'usage', days });
      setUsage(result.summary); setToday(result.today); setTrendLedger(result.trendLedger); setTrendLimited(Boolean(result.trendLimited));
      setDashboard(result.dashboard);
      setUsageNow(Date.now());
    }
    if (category === '知识库') setKnowledge((await workspaceRequest<{ page: { items: typeof knowledge } }>({ action: 'knowledge', query })).page.items);
  }
  useEffect(() => { setEditor(undefined); setDocument(undefined); setKnowledgeEditor(undefined); setQuery(''); setFilter('all'); void run(load); }, [category, days]);
  const kind = category === '技能' ? 'Skill' : category === '子 Agent' ? 'Agent' : 'Mcp';
  async function save() {
    if (!editor) return;
    if (category === '记忆') {
      setMemory(await workspaceRequest<Memory>({ action: 'saveMemory', scope: editor.scope ?? 'project', item: editor }));
    } else setCatalog(await workspaceRequest<Catalog>({ action: 'save' + kind, revision: catalog?.revision, item: editor }));
    setEditor(undefined); setNotice('已保存');
  }
  async function remove(item: Entry) {
    if (category === '记忆') setMemory(await workspaceRequest<Memory>({ action: 'deleteMemory', scope: item.scope, item }));
    else setCatalog(await workspaceRequest<Catalog>({ action: 'delete' + kind, revision: catalog?.revision, item }));
  }
  const entries = category === '技能' ? catalog?.userSkills : category === '子 Agent' ? catalog?.agents
    : category === 'MCP' ? catalog?.mcpServers : memory ? [...memory.project.map(item => ({ ...item, scope: 'project' })),
      ...memory.user.map(item => ({ ...item, scope: 'user' }))] : [];
  if (!['技能', 'MCP', '子 Agent', '记忆', '用量', '知识库'].includes(category)) return <WIP />;
  const matches = (item: Pick<Entry, 'name' | 'title' | 'description'>) => `${item.name ?? item.title ?? ''} ${item.description ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const shown = entries?.filter(item => matches(item) && (category !== '记忆' || filter === 'all' || item.scope === filter)
    && (category !== '技能' || filter !== 'builtin'));
  return <section className={'ide-management' + (category === '用量' ? ' usage-overview' : '')} aria-label={category}>
    {category === '用量' && dashboard && <UsageDashboard data={dashboard} controls={<>
      <BoundedSelect aria-label="统计范围" value={days} disabled={busy} onChange={event => setDays(Number(event.target.value))}>{[7,30,60].map(value => <option key={value} value={value}>近 {value} 天</option>)}</BoundedSelect>
      <ActionButton aria-label="刷新用量" disabled={busy} onClick={() => void run(load)}><RefreshCw size={14} /></ActionButton>
    </>} />}
    {category === '用量' && usage && !dashboard && <UsageSummaryMetrics total={today?.total ?? usage.total} day={today?.day} />}
    {category !== '用量' && <div className="settings-title"><h2>{category}</h2><div className="compact-actions">
      <ActionButton aria-label="刷新列表" disabled={busy} onClick={() => void run(load)}><RefreshCw size={14} /></ActionButton>
      {['技能', 'MCP', '子 Agent', '记忆'].includes(category) && <Button disabled={busy} onClick={() => setEditor({ id: '', name: '', title: '',
        instructions: '', content: '', enabled: true, transport: 'stdio', endpoint: '', args: '', scope: 'project' })}><Plus size={14} />添加</Button>}
    </div></div>}
    {!editor && ['技能', 'MCP', '子 Agent', '记忆'].includes(category) && <div className="ide-management-toolbar">
      <input type="search" aria-label={`搜索${category}`} placeholder="搜索名称或描述" value={query} onChange={event => setQuery(event.target.value)} />
      {category === '技能' && <SegmentedControl label="能力类型" value={filter} onChange={setFilter}
        options={[{ value: 'all', label: '全部' }, { value: 'builtin', label: '内置' }, { value: 'user', label: '自定义' }]} />}
      {category === '记忆' && <SegmentedControl label="记忆范围" value={filter} onChange={setFilter}
        options={[{ value: 'all', label: '全部' }, { value: 'user', label: '全局记忆' }, { value: 'project', label: '当前项目记忆' }]} />}
    </div>}
    {(busy || !loaded) && <PanelState kind="loading" title="正在读取…" />}
    {failed && <PanelState kind="error" title="未能完成操作" description={notice} onRetry={() => void run(load)} />}
    {!failed && notice && <p role="status" className="ide-notice">{notice}</p>}
    {!editor && shown?.map(item => <article className="provider-card" key={String(item.scope ?? '') + item.id}>
      <div><span className={'skills-card-icon ' + skillCatalogVisual({ kind: category === 'MCP' ? 'mcp' : 'user', name: item.name || item.title || '', description: item.description || '' }).tone}>
        <I name={skillCatalogVisual({ kind: category === 'MCP' ? 'mcp' : 'user', name: item.name || item.title || '', description: item.description || '' }).icon} size={16} /></span>
        <strong>{item.name || item.title}</strong><small className={item.enabled ? 'capability' : 'muted'}>{item.enabled ? '已启用' : '已停用'}</small>
        <ActionButton aria-label={'编辑 ' + (item.name || item.title)} disabled={busy} onClick={() => setEditor(structuredClone(item))}><Pencil size={14} /></ActionButton>
        <ActionButton aria-label={'删除 ' + (item.name || item.title)} disabled={busy} onClick={() => void run(() => remove(item))}><Trash2 size={14} /></ActionButton></div>
      <p className="muted">{item.description || item.endpoint || item.content?.slice(0, 160)}{item.scope && <small> · {item.scope === 'project' ? '当前项目' : '个人'}</small>}</p>
    </article>)}
    {loaded && !busy && !failed && !editor && shown?.length === 0 && filter !== 'builtin' && ['技能', 'MCP', '子 Agent', '记忆'].includes(category)
      && <PanelState title={query ? '没有匹配的内容' : `暂无自定义${category}`} description="可以调整搜索条件，或添加新内容。" />}
    {category === '技能' && catalog && !editor && filter !== 'user' && <SettingsDisclosure label={`内置技能 · ${catalog.builtinSkills.length}`} icon="i-blocks" open={filter === 'builtin' ? true : undefined}>
      {catalog.builtinSkills.filter(matches).map(skill => <label className="horizontal" key={skill.name}><span>{skill.name}<small className="muted"> · {skill.description}</small></span>
        <Switch aria-label={'启用 ' + skill.name} checked={skill.enabled} disabled={busy} onCheckedChange={enabled => void run(async () => {
          setCatalog(await workspaceRequest<Catalog>({ action: 'toggleBuiltinSkill', name: skill.name, enabled, revision: catalog.revision }));
        })} /></label>)}</SettingsDisclosure>}
    {editor && <form onSubmit={event => { event.preventDefault(); void run(save); }}>
      <Button type="button" onClick={() => setEditor(undefined)}><ArrowLeft size={14} />返回列表</Button>
      <label>名称<input required value={editor.name || editor.title || ''} maxLength={80} onChange={event => setEditor({ ...editor, name: event.target.value, title: event.target.value })} /></label>
      <label className="horizontal">启用<Switch aria-label="启用当前配置" checked={editor.enabled !== false} onCheckedChange={enabled => setEditor({ ...editor, enabled })} /></label>
      {category === 'MCP' ? <><label>连接方式<select value={editor.transport} onChange={event => setEditor({ ...editor, transport: event.target.value })}>
        <option value="stdio">本地命令</option><option value="http">HTTP</option><option value="sse">SSE</option></select></label>
        <label>{editor.transport === 'stdio' ? '启动命令' : '服务地址'}<input required value={editor.endpoint ?? ''} onChange={event => setEditor({ ...editor, endpoint: event.target.value })} /></label>
        {editor.transport === 'stdio' && <label>参数<input value={editor.args ?? ''} onChange={event => setEditor({ ...editor, args: event.target.value })} /></label>}
        <label className="horizontal">任务开始时连接<input type="checkbox" checked={Boolean(editor.autoConnect)} onChange={event => setEditor({ ...editor, autoConnect: event.target.checked })} /></label>
      </> : category === '记忆' ? <><label>生效范围<select disabled={Boolean(editor.id)} value={editor.scope} onChange={event => setEditor({ ...editor, scope: event.target.value })}>
        <option value="project">当前项目</option><option value="user">个人</option></select></label>
        <label>内容<textarea required rows={6} maxLength={editor.scope === 'user' ? 600 : 2000} value={editor.content} onChange={event => setEditor({ ...editor, content: event.target.value })} /></label></>
        : <><label>简述<input value={editor.description ?? ''} onChange={event => setEditor({ ...editor, description: event.target.value })} /></label>
          <label>指令<textarea required rows={8} maxLength={16000} value={editor.instructions ?? ''} onChange={event => setEditor({ ...editor, instructions: event.target.value })} /></label>
          {category === '子 Agent' && <><label>供应商 ID<input value={editor.providerId ?? ''} onChange={event => setEditor({ ...editor, providerId: event.target.value })} /></label>
            <label>模型<input value={editor.model ?? ''} onChange={event => setEditor({ ...editor, model: event.target.value })} /></label>
            <label className="horizontal">允许子任务调用<input type="checkbox" checked={Boolean(editor.subagentEnabled)} onChange={event => setEditor({ ...editor, subagentEnabled: event.target.checked })} /></label></>}
        </>}
      <div className="settings-footer"><Button type="button" onClick={() => setEditor(undefined)}>取消</Button><Button variant="primary" type="submit" disabled={busy}>保存</Button></div>
    </form>}
    {category === '用量' && usage && <SettingsDisclosure label="用量明细与供应商趋势" icon="i-chart"><div className="settings-title"><p className="muted">最近 {days} 天</p>
      <ActionButton aria-label="刷新用量明细" disabled={busy} onClick={() => void run(load)}><RefreshCw size={14} /></ActionButton>
      <Tooltip label="用量统计说明" description="本地记录，仅供参考。实际费用以供应商账单为准，未定价请求不代表免费。"><button type="button" className="usage-help" aria-label="用量统计说明"><CircleHelp size={16} /></button></Tooltip></div>
      {!today && <p className="muted">旧版程序提供近7天汇总；更新 CodeGhost 后可查看今日数据。</p>}
      {trendLimited && <p className="muted">供应商明细较多，当前显示每日总量；完整供应商趋势可在桌面用量中查看。</p>}
      {trendLedger ? <UsageProviderTrend ledger={trendLedger} days={days} now={usageNow} /> : <UsageActivityTrend rows={usage.rows} />}
      {!!usage.total.unpricedRequests && <p className="muted">{usage.total.unpricedRequests} 次请求尚无价格记录</p>}
      <SettingsDisclosure label="用量明细" icon="i-doc">{usage.rows.map(row => <div className="ide-data-row" key={row.key}><span>{row.key}</span><small>{row.requests} 次 · {(row.inputTokens + row.outputTokens).toLocaleString()} Tokens</small></div>)}</SettingsDisclosure></SettingsDisclosure>}
    {category === '知识库' && <><div className="compact-actions"><Button disabled={busy} onClick={() => { setDocument(undefined); setKnowledgeEditor({ title: '', category: 'convention', content: '' }); }}><Plus size={13} />新建文档</Button></div><form className="field-action" onSubmit={event => { event.preventDefault(); void run(load); }}>
      <input aria-label="搜索知识" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索项目知识" /><Button type="submit" disabled={busy}>搜索</Button></form>
      {knowledge.map(item => <button type="button" className="ide-data-row" key={item.path} onClick={() => void run(async () => {
        setDocument((await workspaceRequest<{ document: KnowledgeDocument }>({ action: 'knowledgeRead', path: item.path })).document); setKnowledgeEditor(undefined);
      })}>{item.title}<small>{item.category}</small></button>)}
      {document && !knowledgeEditor && <article className="provider-card"><div className="settings-title"><h3>{document.title}</h3><ActionButton aria-label="编辑知识文档" onClick={() => setKnowledgeEditor({ title: document.title, category: document.category, content: document.content })}><Pencil size={13} /></ActionButton></div><ResponseMarkdown text={document.content} /></article>}
      {knowledgeEditor && <form onSubmit={event => { event.preventDefault(); void run(async () => {
        const result = await workspaceRequest<{ result: { status: string; document?: KnowledgeDocument } }>({ action: 'knowledgeSave', request: document
          ? { operation: 'update', path: document.path, expected: document.revision, draft: knowledgeEditor }
          : { operation: 'create', draft: knowledgeEditor } });
        if (result.result.status !== 'saved' || !result.result.document) throw new Error('文档已变化，请刷新后重试');
        setDocument(result.result.document); setKnowledgeEditor(undefined); await load();
      }); }}><label>标题<input required maxLength={100} value={knowledgeEditor.title} onChange={event => setKnowledgeEditor({ ...knowledgeEditor, title: event.target.value })} /></label>
        <label>分类<select value={knowledgeEditor.category} onChange={event => setKnowledgeEditor({ ...knowledgeEditor, category: event.target.value })}><option value="convention">项目约定</option><option value="decision">架构决策</option><option value="pitfall">踩坑经验</option><option value="concept">领域概念</option></select></label>
        <label>内容<textarea required rows={12} value={knowledgeEditor.content} maxLength={32000} onChange={event => setKnowledgeEditor({ ...knowledgeEditor, content: event.target.value })} /></label>
        <div className="settings-footer"><Button type="button" onClick={() => setKnowledgeEditor(undefined)}>取消</Button><Button variant="primary" type="submit" disabled={busy}>保存文档</Button></div></form>}
      {loaded && !busy && !failed && !knowledge.length && !knowledgeEditor && <PanelState title="暂无项目知识" description="可以新建文档，记录项目约定。" />}</>}
  </section>;
}
