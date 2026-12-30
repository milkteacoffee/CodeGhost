import { useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import type { UserMemory } from '../api/userMemory';
import type { ProjectMemory } from '../api/projectMemory';
import { Switch } from './ui/Switch';
import { SettingsDrawer } from './SettingsDrawer';
import { SegmentedControl } from './SegmentedControl';
import { PanelState } from './PanelState';

type MemoryItem = UserMemory | ProjectMemory;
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
  return <section className="memory-scope-list" aria-label={label}>
    <div className="memory-list-heading"><p>{personal ? '在所有项目中沿用你的偏好。' : '只在当前项目中使用。'}</p>
      <button type="button" className="btn primary" disabled={!available} onClick={() => { const draft = adapter.create(); if (draft) setSelected(draft.id); }}>
        <Plus size={14} />新建记忆</button></div>
    {adapter.error && <p role="alert">{adapter.error}</p>}
    {!available ? <PanelState title="选择项目后可管理项目记忆" />
      : !adapter.items.length && (personal
        ? <PanelState title="暂无记忆" description="新建一条记忆，保留你的工作偏好。" />
        : <PanelState title="暂无手动添加的项目记忆" description="可补充项目文件里没有写明的约定。" />)}
    <div className="memory-card-list">{adapter.items.map(item => {
      const draft = adapter.drafts[item.id];
      const current = draft ?? item;
      return <article className="memory-card" key={item.id}>
        <div><strong>{current.title || '未命名记忆'}</strong><div className="memory-card-meta"><span>v{item.rev || 1}</span>
          <span className={draft ? 'memory-status-draft' : ''}>{draft ? '草稿' : current.enabled ? '已启用' : '已停用'}</span>
          {current.pinned && <span>固定规则</span>}</div>
          <p>{current.content || '补充内容后保存'}</p></div>
        <button type="button" className="btn" disabled={adapter.saving(item.id)} onClick={() => setSelected(item.id)}>查看 / 编辑</button>
      </article>;
    })}</div>
    <SettingsDrawer open={Boolean(memory)} title={`编辑${label}`} description="保存后生效，关闭后保留草稿。" busy={busy} onClose={() => setSelected(undefined)}>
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
        <footer><button type="button" className="btn danger" disabled={busy || !saved?.rev} onClick={() => {
          if (saved) void adapter.remove(saved);
        }}>删除</button><button type="submit" className="btn primary" disabled={busy || !memory.title.trim() || !memory.content.trim() || Boolean(conflict)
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
      options={[{ value: 'global', label: '全局记忆' }, { value: 'project', label: '当前项目记忆' }]} />
    <div role="region" aria-label={scope === 'global' ? '全局记忆列表' : '当前项目记忆列表'}>
      {scope === 'global' ? <MemoryScopeList key="global" adapter={personal} personal />
        : <>{projectConventions}<MemoryScopeList key={workspacePath} adapter={project} personal={false} available={Boolean(workspacePath)} />{projectFacts}</>}
    </div>
  </section>;
}
