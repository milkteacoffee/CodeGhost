import { useState, type ReactNode } from 'react';
import { ArrowUpRight, Blocks, Braces, CheckCheck, FileCheck2, FolderCode, Globe2, Languages, Plus, ScanText } from 'lucide-react';
import type { UserMemory } from '../api/userMemory';
import type { ProjectMemory } from '../api/projectMemory';
import { Switch } from './ui/Switch';
import { SettingsDrawer } from './SettingsDrawer';
import { SegmentedControl } from './SegmentedControl';

type MemoryItem = UserMemory | ProjectMemory;
const preferences = [
  { icon: Languages, title: '中文回复', content: '用中文回复，保留代码和命令原文。' },
  { icon: ScanText, title: '结论优先', content: '先给结论，再列关键依据和下一步。' },
  { icon: CheckCheck, title: '交付清单', content: '交付时列出改动、验证结果和未验项。' },
];
const conventions = [
  { icon: Blocks, title: '复用公共方法', content: '先查找项目已有的工具函数，优先复用。' },
  { icon: Braces, title: '沿用命名风格', content: '新增接口与变量沿用同模块的命名规范。' },
  { icon: FileCheck2, title: '回归测试', content: '修复缺陷时补充能复现原问题的测试。' },
];
export interface MemoryScopeAdapter<T extends MemoryItem> {
  items: T[]; drafts: Record<string, T>; error: string;
  conflict: (id: string) => { message: string; latest: T | null } | undefined;
  saving: (id: string) => boolean; status: (id: string) => string;
  create: () => T | undefined; edit: (memory: T) => void; save: (id: string) => Promise<void>;
  remove: (memory: T) => Promise<void>; resolve: (id: string, keepDraft: boolean) => void;
}

function MemoryScopeList<T extends MemoryItem>({ adapter, personal, available = true }: {
  adapter: MemoryScopeAdapter<T>; personal: boolean; available?: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const saved = adapter.items.find(item => item.id === selected);
  const memory = selected ? adapter.drafts[selected] ?? saved : undefined;
  const busy = Boolean(selected && adapter.saving(selected));
  const conflict = selected ? adapter.conflict(selected) : undefined;
  const label = personal ? '全局记忆' : '项目记忆';
  const maxLength = personal ? 600 : 2000;
  const suggest = available && !adapter.error && !adapter.items.length && !Object.keys(adapter.drafts).length;
  const create = (example?: typeof preferences[number]) => {
    if (!available || memory || (example && !suggest)) return;
    const draft = adapter.create();
    if (!draft || adapter.drafts[draft.id] || adapter.items.some(item => item.id === draft.id)) return;
    if (example) adapter.edit({ ...draft, title: personal ? example.title : `开发约定 · ${example.title}`, content: example.content });
    setSelected(draft.id);
  };
  return <section className="memory-scope-list" aria-label={label}>
    {available ? <div className="memory-list-heading">
      <p>{suggest ? '选择示例生成草稿，保存后生效' : personal ? '适用于所有项目' : '仅用于当前项目'}</p>
      <button type="button" className="btn primary" onClick={() => create()}>
        <Plus size={14} aria-hidden="true" />新建记忆</button></div>
      : <p className="memory-no-project" role="status"><FolderCode size={16} aria-hidden="true" />选择项目后可管理项目记忆</p>}
    {adapter.error && <p role="alert">{adapter.error}</p>}
    {suggest && <div className="memory-templates" role="group" aria-label={personal ? '全局偏好示例' : '项目约定示例'}>
      {(personal ? preferences : conventions).map(example => <button className="memory-template" type="button" key={example.title}
        onClick={() => create(example)} aria-label={`用“${example.title}”新建草稿`}>
        <span className="memory-template-glyph" aria-hidden="true"><example.icon size={16} strokeWidth={1.8} /></span>
        <strong>{example.title}</strong><ArrowUpRight size={14} aria-hidden="true" />
        <span className="memory-template-preview">{example.content}</span>
      </button>)}
    </div>}
    {available && adapter.items.length > 0 && <div className="memory-card-list">{adapter.items.map(item => {
      const draft = adapter.drafts[item.id];
      const current = draft ?? item;
      return <article className="memory-card" key={item.id}>
        <div><strong>{current.title || '未命名记忆'}</strong><div className="memory-card-meta">{item.rev > 0 && <span>v{item.rev}</span>}
          <span className={draft ? 'memory-status-draft' : ''}>{draft ? '草稿' : current.enabled ? '已启用' : '已停用'}</span>
          {current.pinned && <span>固定规则</span>}</div>
          <p>{current.content || '补充内容后保存'}</p></div>
        <button type="button" className="btn" disabled={adapter.saving(item.id)} onClick={() => setSelected(item.id)}>{draft ? '继续编辑' : '查看 / 编辑'}</button>
      </article>;
    })}</div>}
    <SettingsDrawer open={Boolean(memory)} title={`编辑${label}`} description="保存后生效。退出设置前可继续编辑草稿。" busy={busy} onClose={() => setSelected(undefined)}>
      {memory && <form className="memory-editor-form" onSubmit={event => { event.preventDefault(); void adapter.save(memory.id); }}>
        <label>标题<input data-dialog-initial aria-label={`${personal ? '个人' : '项目'}记忆标题`} value={memory.title} maxLength={80} disabled={busy}
          onChange={event => adapter.edit({ ...memory, title: event.target.value })} /></label>
        <label>内容<textarea aria-label={`${personal ? '个人' : '项目'}记忆内容`} value={memory.content} maxLength={maxLength} rows={10} disabled={busy}
          onChange={event => adapter.edit({ ...memory, content: event.target.value })} /></label>
        <div className="memory-editor-option"><span>启用记忆</span><Switch aria-label={`启用${label}`} checked={memory.enabled} disabled={busy}
          onCheckedChange={enabled => adapter.edit({ ...memory, enabled })} /></div>
        <div className="memory-editor-option"><span>每次任务都应用</span><Switch aria-label="固定为长期规则" checked={memory.pinned === true} disabled={busy}
          onCheckedChange={pinned => adapter.edit({ ...memory, pinned })} /></div>
        {conflict && <div role="alert" className="memory-conflict"><p>{conflict.message}</p><p>最新版本：{conflict.latest?.title || '已删除'}</p>
          <button type="button" className="btn" disabled={busy} onClick={() => adapter.resolve(memory.id, false)}>重载已保存版本</button>
          <button type="button" className="btn" disabled={busy} onClick={() => adapter.resolve(memory.id, true)}>保留草稿并重试</button></div>}
        {adapter.status(memory.id) && <p role="status">{adapter.status(memory.id)}</p>}
        <footer>{saved?.rev ? <button type="button" className="btn danger" disabled={busy} onClick={() => void adapter.remove(saved)}>删除</button>
          : <button type="button" className="btn" disabled={busy} onClick={() => setSelected(undefined)}>稍后编辑</button>}
          <button type="submit" className="btn primary" disabled={busy || !memory.title.trim() || !memory.content.trim() || Boolean(conflict)
          || !adapter.drafts[memory.id]}>{busy ? '保存中…' : '保存记忆'}</button></footer>
      </form>}
    </SettingsDrawer>
  </section>;
}

/** 正常入口只展示列表；项目事实与历史检索按需展开。 */
export function MemoryWorkspaceSettings({ personal, project, workspacePath, projectConventions, projectFacts }: {
  personal: MemoryScopeAdapter<UserMemory>; project: MemoryScopeAdapter<ProjectMemory>; workspacePath: string;
  projectConventions?: ReactNode; projectFacts?: ReactNode;
}) {
  const [scope, setScope] = useState<'global' | 'project'>('global');
  return <section className="memory-workspace" aria-label="记忆管理">
    <SegmentedControl label="记忆范围" className="memory-segments" value={scope} onChange={setScope}
      options={[{ value: 'global', label: <><Globe2 size={14} aria-hidden="true" />全局记忆</> },
        { value: 'project', label: <><FolderCode size={14} aria-hidden="true" />当前项目记忆</> }]} />
    <div role="region" aria-label={scope === 'global' ? '全局记忆列表' : '当前项目记忆列表'}>
      {scope === 'global' ? <MemoryScopeList key="global" adapter={personal} personal />
        : <>{projectConventions}<MemoryScopeList key={workspacePath} adapter={project} personal={false} available={Boolean(workspacePath)} />{projectFacts}</>}
    </div>
  </section>;
}
