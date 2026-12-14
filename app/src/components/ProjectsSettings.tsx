import { useState, type ReactNode } from 'react';
import { Folder, Monitor, Search, Copy } from 'lucide-react';
import { filterProjectOverview, type ProjectOverviewRow, type ProjectSort } from '../api/projectOverview';
import { BoundedSelect } from './BoundedSelect';
import { Tooltip } from './Tooltip';
import { Button } from './ui/Button';
import './projects-settings.css';
import './usage-dashboard.css';
import { GitRemoteControls, type GitRemoteTransport } from './GitRemoteControls';

/** 项目目录由宿主提供；复制与选择不改变磁盘、归属或历史记录。 */
export function ProjectsSettings({ rows, controls, onOpenSession, workspacePath, gitTransport }: { rows: readonly ProjectOverviewRow[]; controls?: ReactNode; onOpenSession?: (id: string) => void; workspacePath?: string; gitTransport?: GitRemoteTransport }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'sessions' | 'recent'>('all');
  const [sort, setSort] = useState<ProjectSort>('activity');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState('');
  const shown = filterProjectOverview(rows, query, filter, sort);
  const visibleSelected = shown.filter(row => selected.has(row.key));
  const allSelected = shown.length > 0 && visibleSelected.length === shown.length;
  const toggle = (keys: string[], checked: boolean) => setSelected(current => {
    const next = new Set(current); for (const key of keys) { if (checked) { next.add(key); } else { next.delete(key); } } return next;
  });
  async function copy(paths: string[]) {
    try { await navigator.clipboard.writeText(paths.join('\n')); setNotice(`已复制 ${paths.length} 个项目路径`); }
    catch { setNotice('复制失败，请检查剪贴板权限，或选中表格中的路径复制。'); }
  }
  return <section className="settings-console-card projects-settings" aria-label="项目管理">
    <div className="projects-toolbar"><label className="projects-search"><Search size={16} /><span className="sr-only">搜索项目</span><input type="search" aria-label="搜索项目" placeholder="搜索项目名称或路径" value={query} maxLength={200} onChange={event => setQuery(event.target.value)} /></label>
      <BoundedSelect aria-label="项目筛选" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option value="all">全部项目</option><option value="sessions">有会话的项目</option><option value="recent">最近目录</option></BoundedSelect>
      <BoundedSelect aria-label="项目排序" value={sort} onChange={event => setSort(event.target.value as ProjectSort)}><option value="activity">最近活动</option><option value="name">项目名称</option><option value="sessions">会话最多</option></BoundedSelect>{controls}
    </div>
    <div className="projects-selection"><span>共 {shown.length} 个项目{visibleSelected.length ? ` · 已选 ${visibleSelected.length} 项` : ''}</span><Button disabled={!visibleSelected.length} onClick={() => void copy(visibleSelected.map(row => row.path))}><Copy size={14} />复制路径</Button></div>
    <div className="settings-console-table-scroll" role="region" aria-label="项目列表" tabIndex={0}><table className="settings-console-table projects-table"><colgroup><col className="project-col-name" /><col className="project-col-device" /><col className="project-col-count" /><col className="project-col-activity" /></colgroup>
      <thead><tr><th scope="col"><label><input type="checkbox" aria-label="选择当前列表全部项目" checked={allSelected} ref={element => { if (element) { element.indeterminate = visibleSelected.length > 0 && !allSelected; } }} onChange={event => toggle(shown.map(row => row.key), event.target.checked)} />项目</label></th><th scope="col">设备</th><th scope="col">会话</th><th scope="col">最近活动</th></tr></thead>
      <tbody>{shown.map(row => <tr key={row.key} aria-selected={selected.has(row.key)}><td><div className="project-name-cell"><input type="checkbox" aria-label={`选择项目 ${row.name}`} checked={selected.has(row.key)} onChange={event => toggle([row.key], event.target.checked)} /><Folder size={16} /><div><strong>{row.name}</strong><Tooltip label={row.path}><span className="project-path">{row.path}</span></Tooltip></div></div></td>
        <td><span className="project-device"><Monitor size={14} />此电脑</span></td><td>{onOpenSession && row.latestSessionId ? <Tooltip label="打开最近会话" description="只打开已有会话，不发送请求。"><button type="button" className="project-session-link" onClick={() => onOpenSession(row.latestSessionId!)}>{row.sessions}</button></Tooltip> : row.sessions}</td>
        <td><Tooltip label={row.updatedAt ? new Date(row.updatedAt).toLocaleString('zh-CN') : '目录尚无项目会话时间记录'}><span>{row.updatedAt ? new Date(row.updatedAt).toLocaleDateString('zh-CN') : '暂无记录'}</span></Tooltip></td></tr>)}</tbody>
    </table>{!shown.length && <p className="settings-console-empty">{rows.length ? '没有匹配的项目，请调整筛选条件。' : '暂无项目；选择本地项目后将在这里显示。'}</p>}</div>
    <p className="usage-chart-note">来自双端共享的最近目录与未归档项目会话。普通对话不计入项目会话数；列表操作不会删除项目文件或历史记录。</p>
    <details><summary>远程代码</summary><GitRemoteControls workspacePath={workspacePath} transport={gitTransport} canCancel={!gitTransport} /></details>
    {notice && <p role="status" className="usage-chart-note">{notice}</p>}
  </section>;
}
