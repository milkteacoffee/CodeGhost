import { useEffect, useRef, useState } from 'react';
import type { Session } from '../data/types';
import type { FactVersion, HistoryHit, HistorySearchResult } from '../api/historyTypes';
import { readHistorySource, searchHistory, type HistoryText } from '../api/historyStore';
import { confirmProjectFact, factVersions, listProjectFacts, type FactDraft, type FactPage } from '../api/projectFacts';
import { SettingsDrawer } from './SettingsDrawer';
import { SettingsDisclosure } from './SettingsDisclosure';
import { CollapsibleDetails } from './CollapsibleDetails';
import './knowledge-settings.css';
import { availableFactChecks, factBinding, factExport } from '../api/projectFactChecks';

const freshDraft = (): FactDraft => ({ id: `fact-${crypto.randomUUID()}`, title: '', content: '', reason: '', expectedVersion: 0,
  state: 'active', source: { kind: 'user', ref: 'desktop-confirmation' } });
const states = { candidate: '待确认候选', active: '已确认', retired: '已停用', deleted: '已删除（保留版本记录）' };

export function ProjectHistorySettings({ workspacePath, session }: { workspacePath: string; session?: Session }) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'session' | 'project'>('session');
  const [results, setResults] = useState<HistorySearchResult>();
  const [source, setSource] = useState<HistoryText>();
  const [facts, setFacts] = useState<FactPage>();
  const [draft, setDraft] = useState<FactDraft>(freshDraft);
  const checks = availableFactChecks(session?.lastVerification, workspacePath);
  const bound = factBinding(draft.source);
  const evidence = checks.find(check => check.identity === bound?.identity);
  const paths = [...new Set([...(evidence?.paths ?? []), ...(bound?.paths ?? [])])];
  const [editorOpen, setEditorOpen] = useState(false);
  const [versions, setVersions] = useState<{ id: string; items: FactVersion[]; nextBeforeVersion?: number | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (cause) { if (active.current) setError(String(cause)); }
    finally { if (active.current) setBusy(false); }
  };
  const refresh = async (offset = 0, snapshot?: string) => {
    const page = await listProjectFacts(workspacePath, offset, snapshot);
    if (active.current) setFacts(page);
  };
  const search = async (cursor?: string) => {
    if (!session) return;
    const page = await searchHistory(workspacePath, session.id, query, { scope, cursor });
    if (active.current) { setResults(page); setSource(undefined); }
  };
  const read = async (hit: Pick<HistoryHit, 'sourceId'>, offset = 0) => {
    const page = await readHistorySource(workspacePath, session?.id || '', hit.sourceId, offset);
    if (active.current) setSource(page);
  };
  const openVersions = async (id: string, before?: number | null) => {
    const page = await factVersions(workspacePath, id, before ?? undefined);
    if (active.current) setVersions({ id, ...page });
  };
  const edit = (version: FactVersion, latest = version.version) => {
    setEditorOpen(true);
    setDraft({ id: version.id, title: version.title, content: version.content, reason: '', expectedVersion: latest,
      state: 'active', source: { kind: 'user', ref: `desktop-review:${version.id}:v${version.version}`, check: factBinding(version.source) } });
    setNotice('');
  };
  const commit = async (state: FactVersion['state']) => {
    const record = await confirmProjectFact(workspacePath, { ...draft, state, reason: draft.reason.trim() || '用户确认更新' });
    if (!active.current) return;
    setDraft({ ...draft, expectedVersion: record.version, state });
    setNotice(`已保存 v${record.version} · ${states[state]}`);
    await refresh();
    await openVersions(record.id);
  };
  useEffect(() => { if (workspacePath) void run(() => refresh()); }, [workspacePath]);

  return <section className="knowledge-settings project-history-settings" aria-label="完整历史与项目事实版本库">
    <SettingsDisclosure label="查找历史原文" icon="i-search">
    <form className="knowledge-search" onSubmit={event => { event.preventDefault(); void run(() => search()); }}>
      <input aria-label="历史关键词" maxLength={512} value={query} disabled={busy} onChange={event => { setQuery(event.target.value); setResults(undefined); }} />
      <select aria-label="历史检索范围" value={scope} disabled={busy} onChange={event => { setScope(event.target.value as typeof scope); setResults(undefined); }}>
        <option value="session">当前会话</option><option value="project" disabled={!workspacePath}>当前项目所有会话</option>
      </select>
      <button type="submit" className="btn" disabled={busy || !session || !query.trim()}>检索原文</button>
    </form>
    {results && <p>{results.items.length}条结果{results.nextCursor ? '，还有后续结果。' : '，已到本次检索末尾。'}</p>}
    {results?.items.map(hit => <div className="knowledge-candidate" key={hit.sourceId}>
      <div><strong>{hit.kind} · 第{hit.position + 1}条 · {hit.createdAt || '时间未记录'}</strong><p>{hit.excerpt}</p><small>{hit.sourceId}</small></div>
      <button className="btn" type="button" disabled={busy} onClick={() => void run(() => read(hit))}>展开原文</button>
    </div>)}
    {results?.nextCursor && <button className="btn" type="button" disabled={busy} onClick={() => void run(() => search(results.nextCursor))}>下一页结果</button>}
    {source && <div className="knowledge-alert"><p>{source.trust} · 当前{source.offset}–{source.offset + [...source.content].length} / 共{source.totalChars}字符</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 360, overflowY: 'auto' }}>{source.content}</pre>
      {source.nextOffset != null && <button className="btn" type="button" disabled={busy} onClick={() => void run(() => read(source, source.nextOffset!))}>继续读取原文</button>}
    </div>}
    </SettingsDisclosure>
    <h3>项目事实版本库</h3>
    <p>审核后生效，历史版本保留。</p>
    {!workspacePath ? <p>选择项目文件夹后可查看和确认项目事实。</p> : <>
      <div className="knowledge-actions"><button className="btn" type="button" disabled={busy} onClick={() => void run(() => refresh())}>读取 / 刷新事实</button>
        <button className="btn" type="button" disabled={busy} onClick={() => { setDraft(freshDraft()); setVersions(undefined); setEditorOpen(true); }}>新建项目事实</button></div>
      {facts?.items.map(item => <div className="knowledge-candidate" key={item.id}><div><strong>{item.latest.title}</strong>
        <p>最新v{item.latest.version}：{states[item.latest.state]} · 生效版本：{item.active ? `v${item.active.version}` : '无'}</p></div>
        <button className="btn" type="button" disabled={busy} onClick={() => { edit(item.latest); void run(() => openVersions(item.id)); }}>查看 / 审核版本</button></div>)}
      {facts?.nextOffset != null && <button className="btn" type="button" disabled={busy} onClick={() => void run(() => refresh(facts.nextOffset!, facts.snapshot))}>下一页事实</button>}
      <SettingsDrawer open={editorOpen} title="项目事实" description="审核或更新内容，保存为新版本。" busy={busy} onClose={() => setEditorOpen(false)}>
      <div className="memory-editor-form">
        <label>标题<input aria-label="事实标题" value={draft.title} maxLength={100} disabled={busy} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label className="knowledge-body">待确认正文<textarea aria-label="事实正文" value={draft.content} maxLength={4000} disabled={busy} onChange={event => setDraft({ ...draft, content: event.target.value })} /></label>
        <label>变更说明（可选）<input aria-label="事实变更原因" value={draft.reason} maxLength={500} disabled={busy} onChange={event => setDraft({ ...draft, reason: event.target.value })} /></label>
        <label>约定变化时复验<select aria-label="关联项目检查" disabled={busy} value={bound?.identity ?? ''}
          onChange={event => setDraft({ ...draft, source: { ...draft.source, check: checks.find(c => c.identity === event.target.value) } })}>
          <option value="">全部项目检查</option>
          {bound && !checks.some(c => c.identity === bound.identity) && <option value={bound.identity}>{bound.label}（历史关联）</option>}
          {checks.map(c => <option key={c.identity} value={c.identity}>{c.label} · {c.paths.join('、')}</option>)}
        </select></label>
        {bound && paths.length > 1 && <fieldset><legend>适用路径（至少保留一项）</legend>
          {paths.map(path => <label key={path}><input type="checkbox" checked={bound.paths.includes(path)}
            disabled={busy || (bound.paths.includes(path) ? bound.paths.length === 1 : bound.paths.length >= 12)}
            onChange={event => {
              const selected = event.target.checked;
              const next = paths.filter(p => p === path ? selected : bound.paths.includes(p));
              setDraft({ ...draft, source: { ...draft.source, check: { ...bound, paths:next } } });
            }} />{path}</label>)}
        </fieldset>}
        <small>{bound ? '关联路径来自检查记录：' + bound.paths.join('、') : '可选本会话最近一次平台验证中通过的检查。'} 代码、环境改变或缺少证据时仍需完整复验。</small>
        <div className="knowledge-actions">{(['active', 'retired', 'deleted'] as const).map(state => <button className="btn" key={state} type="button"
          disabled={busy || !draft.id.trim() || !draft.title.trim() || !draft.content.trim() || state !== 'active' && !draft.expectedVersion}
          onClick={() => void run(() => commit(state))}>{state === 'active' ? '确认此版本生效' : state === 'retired' ? '确认停用' : '确认删除（保留历史）'}</button>)}</div>
      </div>
      {versions?.items.map(version => <CollapsibleDetails className="knowledge-alert" summary={`v${version.version} · ${states[version.state]}`} key={version.version}>
        <p>{version.createdAt} · {version.reason} · 来源：{version.source.kind} / {version.source.ref}</p><p style={{ whiteSpace: 'pre-wrap' }}>{version.content}</p>
        <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
          await navigator.clipboard.writeText(factExport(version)); setNotice('已复制此版本的 JSON，不含执行授权。');
        })}>复制版本 JSON</button>
        <button className="btn" type="button" disabled={busy} onClick={() => edit(version, facts?.items.find(item => item.id === version.id)?.latest.version ?? draft.expectedVersion)}>用此版本建立草稿（待确认）</button>
      </CollapsibleDetails>)}
      {versions?.nextBeforeVersion != null && <button className="btn" type="button" disabled={busy} onClick={() => void run(() => openVersions(versions.id, versions.nextBeforeVersion))}>更早版本</button>}
      {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}；草稿已保留。</p>}
      </SettingsDrawer>
    </>}
    {!editorOpen && error && <p role="alert">{error}；草稿已保留。</p>}
  </section>;
}
