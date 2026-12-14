import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { KNOWLEDGE_CATEGORIES, listKnowledge, readKnowledge, saveKnowledge, searchKnowledge,
  type KnowledgeCategory, type KnowledgeDraft, type KnowledgePage, type KnowledgeSearch } from '../api/knowledge';
import { extractKnowledgeCandidates, type KnowledgeCandidates } from '../api/knowledgeCandidates';
import { editKnowledgeDraft, emptyKnowledgeEditor, knowledgeSaveCompleted, openKnowledgeEditor, rebaseKnowledgeDraft,
  rememberKnowledgeDraft, restoreKnowledgeDraft, type KnowledgeEditorState } from '../api/knowledgeEditor';
import type { MemorySourceMessage } from '../api/autoMemory';
import './knowledge-settings.css';
import { Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';

function KnowledgeAction({ label, description = '操作前请核对当前知识与草稿。', ...props }: ComponentProps<'button'> & { label?: string; description?: string }) {
  const actionLabel = label ?? (typeof props.children === 'string' ? props.children : '打开知识文档');
  return <Tooltip label={actionLabel} description={description} placement="top"><button {...props} /></Tooltip>;
}

type OpenAction = { path: string } | { draft: KnowledgeDraft };
const emptyDraft: KnowledgeDraft = { title: '', category: 'decision', content: '' };

export function KnowledgeSettings({ workspacePath, messages }: { workspacePath: string; messages: MemorySourceMessage[] }) {
  const [editor, setEditor] = useState(() => restoreKnowledgeDraft(workspacePath));
  const [page, setPage] = useState<KnowledgePage>();
  const [matches, setMatches] = useState<KnowledgeSearch>();
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<KnowledgeCandidates>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<OpenAction>();
  const alive = useRef(true);

  const update = (next: KnowledgeEditorState) => { rememberKnowledgeDraft(workspacePath, next); setEditor(next); };
  const refresh = async (offset = 0) => {
    const result = await listKnowledge(workspacePath, offset);
    if (alive.current) setPage(result);
  };
  useEffect(() => {
    alive.current = true;
    if (workspacePath) void refresh().catch(error => { if (alive.current) setError(String(error)); });
    return () => { alive.current = false; };
  }, [workspacePath]);

  const open = async (action: OpenAction, discard = false) => {
    if (editor.dirty && !discard) { setPending(action); return; }
    setPending(undefined);
    setBusy(true); setError(''); setNotice('');
    try {
      const next = 'path' in action ? openKnowledgeEditor(await readKnowledge(workspacePath, action.path)) : emptyKnowledgeEditor(action.draft);
      if (alive.current) update(next);
    } catch (error) { if (alive.current) setError(String(error)); }
    finally { if (alive.current) setBusy(false); }
  };
  const search = async () => {
    setBusy(true); setError('');
    try {
      const result = await searchKnowledge(workspacePath, query, 10);
      if (alive.current) setMatches(result);
    } catch (error) { if (alive.current) setError(String(error)); }
    finally { if (alive.current) setBusy(false); }
  };
  const save = async () => {
    const snapshot = editor;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await saveKnowledge(workspacePath, snapshot.draft, snapshot.base);
      const next = knowledgeSaveCompleted(snapshot, result);
      if (restoreKnowledgeDraft(workspacePath) === snapshot) rememberKnowledgeDraft(workspacePath, next);
      if (!alive.current) return;
      setEditor(next);
      if (result.status === 'saved') {
        setNotice('已保存为项目内Markdown。只有主动检索时才会送入模型上下文。');
        setMatches(undefined);
        await refresh().catch(error => { if (alive.current) setError('知识已保存，但列表刷新失败：' + String(error)); });
      }
    } catch (error) {
      const next = { ...snapshot, error: String(error) };
      if (restoreKnowledgeDraft(workspacePath) === snapshot) rememberKnowledgeDraft(workspacePath, next);
      if (alive.current) setEditor(next);
    } finally { if (alive.current) setBusy(false); }
  };

  if (!workspacePath) return <section className="knowledge-settings"><h3>项目知识库</h3><div className="settings-empty">先在主界面选择项目文件夹，再保存可共享的长期知识。</div></section>;
  const items = matches?.items ?? page?.items ?? [];
  const skipped = matches?.skipped ?? page?.skipped ?? [];
  return <section className="knowledge-settings" aria-labelledby="knowledge-heading">
    <div className="settings-section-head">
      <div><h3 id="knowledge-heading">项目知识库</h3><p>保存项目约定，支持 Git 共享和外部编辑。</p></div>
      <KnowledgeAction className="btn" type="button" disabled={busy} onClick={() => void open({ draft: { ...emptyDraft } })}>新建知识</KnowledgeAction>
    </div>
    <div className="knowledge-location"><code>.codeghost/knowledge/*.md</code><span>仅本机存储 · 按需检索 · 每次写入均需确认</span></div>
    <form className="knowledge-search" onSubmit={event => { event.preventDefault(); void search(); }}>
      <input aria-label="搜索项目知识" placeholder="用关键词查找架构、经验或约定…" value={query} maxLength={512} disabled={busy} onChange={event => setQuery(event.target.value)} />
      <KnowledgeAction className="btn" type="submit" disabled={busy || !query.trim()}>检索</KnowledgeAction>
      <KnowledgeAction className="btn" type="button" disabled={busy} onClick={() => { setMatches(undefined); void refresh().catch(error => setError(String(error))); }}>刷新列表</KnowledgeAction>
    </form>
    {error && <div className="knowledge-alert" role="alert">{error}。未取得完整结果，请勿把空列表视为没有知识。</div>}
    {matches && <p className="knowledge-meta" role="status">命中{matches.total}份，展示{matches.returned}份，省略{matches.omitted}份；Git忽略{matches.ignored}份，未索引词项{matches.omittedTerms}个。未展示不代表不存在。</p>}
    {!matches && page && <p className="knowledge-meta">共{page.total}份，本页{page.returned}份，其他页{page.omitted}份。</p>}
    {skipped.length > 0 && <details className="knowledge-alert"><summary>{skipped.length}份知识无法读取，未进入本次列表或检索</summary>{skipped.map(item => <p key={item.path}><code>{item.path}</code>：{item.error}</p>)}</details>}
    <div className="knowledge-list" aria-label="知识文档列表">
      {items.map(item => <KnowledgeAction label={item.title} description="打开完整Markdown；有未保存草稿时会先确认是否切换。" className={'knowledge-list-item' + (editor.base?.path === item.path ? ' selected' : '')} type="button" key={item.path} disabled={busy} onClick={() => void open({ path: item.path })}>
        <span className="knowledge-kind">{KNOWLEDGE_CATEGORIES[item.category]}</span><strong>{item.title}</strong><code>{item.path}</code>
      </KnowledgeAction>)}
      {!items.length && !error && <div className="settings-empty">{matches ? '当前关键词没有匹配；可以换词或查看完整列表。' : '尚无项目知识。适合保存架构决策、踩坑经验、领域概念和长期约定。'}</div>}
    </div>
    {!matches && page && page.total > 50 && <div className="knowledge-actions"><KnowledgeAction className="btn" type="button" disabled={busy || !page.offset} onClick={() => void refresh(Math.max(0, page.offset - 50)).catch(error => setError(String(error)))}>上一页</KnowledgeAction><KnowledgeAction className="btn" type="button" disabled={busy || page.nextOffset === null} onClick={() => void refresh(page.nextOffset ?? 0).catch(error => setError(String(error)))}>下一页</KnowledgeAction></div>}
    {pending && <div className="knowledge-alert" role="alert"><p>当前草稿尚未保存。切换文档会放弃这份草稿。</p><div className="knowledge-actions"><KnowledgeAction className="btn" type="button" onClick={() => setPending(undefined)}>继续编辑草稿</KnowledgeAction><KnowledgeAction className="btn" type="button" onClick={() => void open(pending, true)}>放弃草稿并切换</KnowledgeAction></div></div>}
    <div className="knowledge-editor" aria-label="知识编辑器">
      <div className="knowledge-editor-heading"><h4>{editor.base ? '编辑知识' : '新建知识草稿'}</h4><span>{editor.dirty ? '未保存草稿' : '已读取 / 未改动'}</span></div>
      {editor.base && <code className="knowledge-file">{editor.base.path}</code>}
      {editor.base?.metadataInferred && <p className="knowledge-meta">这是外部编辑的Markdown，分类默认为领域概念；首次保存会补齐元信息并保留编辑器中的正文。</p>}
      <div className="knowledge-fields">
        <label>标题<input aria-label="知识标题" value={editor.draft.title} maxLength={100} disabled={busy} placeholder="例如：为什么验证层与界面分离" onChange={event => update(editKnowledgeDraft(editor, { title: event.target.value }))} /></label>
        <label>分类<BoundedSelect aria-label="知识分类" value={editor.draft.category} disabled={busy}
          onChange={event => update(editKnowledgeDraft(editor, { category: event.target.value as KnowledgeCategory }))}>
          {Object.entries(KNOWLEDGE_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </BoundedSelect></label>
      </div>
      <label className="knowledge-body">Markdown正文<textarea aria-label="知识正文" value={editor.draft.content} disabled={busy} spellCheck={false} placeholder="写下长期有效的结论、理由与适用边界。不要保存密钥、临时日志或未经确认的猜测。" onChange={event => update(editKnowledgeDraft(editor, { content: event.target.value }))} /></label>
      {editor.conflict && <div className="knowledge-conflict" role="alert">
        <h4>检测到编辑冲突，尚未覆盖文件</h4><p>{editor.conflict.error}。你的草稿保留在上方，请先比较最新版本。</p>
        {editor.conflict.latest ? <><div className="knowledge-latest"><strong>最新保存版本 · {editor.conflict.latest.title} · {KNOWLEDGE_CATEGORIES[editor.conflict.latest.category]}</strong><pre aria-label="知识最新版本">{editor.conflict.latest.content}</pre></div><div className="knowledge-actions">
          <KnowledgeAction className="btn" type="button" disabled={busy} description="以最新版本为基准保留草稿，未修改的字段采用最新值；仍需手动合并正文并再次保存。" onClick={() => { update(rebaseKnowledgeDraft(editor)); setNotice('已切换到最新版本作为保存基准，未写入。请参考下方基准手动合并正文，再确认保存。'); }}>保留草稿，手动合并</KnowledgeAction>
          <KnowledgeAction className="btn" type="button" disabled={busy} onClick={() => update(openKnowledgeEditor(editor.conflict!.latest!))}>使用最新版本（放弃草稿）</KnowledgeAction>
        </div></> : <div className="knowledge-actions"><KnowledgeAction className="btn" type="button" onClick={() => update(emptyKnowledgeEditor(editor.draft))}>转为新建草稿，再确认保存</KnowledgeAction></div>}
      </div>}
      {editor.base && <details className="knowledge-baseline"><summary>查看本次编辑的保存基准</summary><pre>{editor.base.content}</pre></details>}
      {editor.error && <div className="knowledge-alert" role="alert">{editor.error}。草稿仍保留，未自动重试。</div>}
      <div className="knowledge-actions"><KnowledgeAction className="btn primary" type="button" disabled={busy || !editor.dirty || Boolean(editor.conflict) || !editor.draft.title.trim() || !editor.draft.content.trim()} description="仅保存当前知识；保存前核对文件身份、修改时间与内容指纹，冲突不覆盖。" onClick={() => void save()}>{busy ? '处理中…' : '确认保存知识'}</KnowledgeAction><small>关闭设置或切换页面保留未保存草稿；退出应用前请保存。不会静默写入。</small></div>
      {notice && <p className="knowledge-meta" role="status">{notice}</p>}
    </div>
    <div className="knowledge-candidates">
      <div className="settings-section-head"><div><h4>从会话提取候选</h4><p>只识别用户明确给出的长期结论，不把模型推测或一次性过程当作事实。</p></div><KnowledgeAction className="btn" type="button" disabled={busy} description="离线提取用户明确的长期结论，不调用模型也不写入文件。" onClick={() => setCandidates(extractKnowledgeCandidates(messages))}>提取知识候选</KnowledgeAction></div>
      {candidates && <p className="knowledge-meta" role="status">扫描最近{candidates.scannedMessages}条消息，未扫描{candidates.omittedMessages}条；候选{candidates.total}条，展示{candidates.items.length}条，省略{candidates.omitted}条；跳过敏感、过长或未确认表述{candidates.skipped}条。提取不写入。</p>}
      {candidates?.items.map(candidate => <div className="knowledge-candidate" key={candidate.id}><div><span className="knowledge-kind">{KNOWLEDGE_CATEGORIES[candidate.category]}</span><strong>{candidate.title}</strong><p>{candidate.reason}</p></div><KnowledgeAction className="btn" type="button" disabled={busy} onClick={() => void open({ draft: { title: candidate.title, category: candidate.category, content: candidate.content } })}>检查并编辑候选</KnowledgeAction></div>)}
      {candidates && !candidates.items.length && <div className="settings-empty">没有可确认的长期知识。仍可手动新建，不会额外调用模型。</div>}
    </div>
  </section>;
}
