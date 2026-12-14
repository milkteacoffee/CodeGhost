import { useEffect, useRef, useState } from 'react';
import type { SessionProjectOption } from '../api/sessionProjects';
import { workspacePathKey } from '../api/workspacePreferences';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { useDialogFocus } from './useDialogFocus';
import './session-project-picker.css';

export function SessionProjectPicker({ projects, onBrowse, onConfirm, onDismiss }: {
  projects: readonly SessionProjectOption[];
  onBrowse: () => Promise<string | null>;
  onConfirm: (path: string) => Promise<boolean>;
  onDismiss: () => void;
}) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const dismiss = () => { if (!pending.current) onDismiss(); };
  const dialog = useDialogFocus<HTMLDivElement>(true, dismiss);
  const perform = async (browse: boolean) => {
    if (pending.current || (!browse && !selected)) return;
    pending.current = true;
    setBusy(true); setError('');
    try {
      if (browse) {
        const path = await onBrowse();
        if (active.current && path) setSelected(path);
      } else {
        const applied = await onConfirm(selected);
        if (active.current) {
          if (applied) onDismiss();
          else setError('未更改项目，请确认目录可用且当前会话已停止运行。');
        }
      }
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : '选择项目失败，请重试。');
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  const known = projects.some(project => workspacePathKey(project.path) === workspacePathKey(selected));
  return <div className="modal-mask" onClick={dismiss}>
    <div ref={dialog} className="modal session-project-picker" role="dialog" aria-modal="true" aria-labelledby="session-project-title" tabIndex={-1} onClick={event => event.stopPropagation()}>
      <div className="modal-head"><span className="modal-title" id="session-project-title">选择归属项目</span><div className="flex-sp" /><Tooltip label="关闭项目选择"><button className="icon-btn" type="button" aria-label="关闭项目选择" disabled={busy} onClick={dismiss}><I name="i-x" size={16} /></button></Tooltip></div>
      <div className="modal-body">
        <p className="session-project-note">保留对话记录，仅更改后续任务的工作目录。</p>
        <div className="session-project-options" aria-label="可选项目">
          {projects.map(project => <label className="session-project-option" key={workspacePathKey(project.path)} data-selected={workspacePathKey(selected) === workspacePathKey(project.path)}>
            <input type="radio" name="session-project" value={project.path} checked={workspacePathKey(selected) === workspacePathKey(project.path)} disabled={busy} onChange={() => setSelected(project.path)} />
            <I name="i-folder" size={18} /><span><strong>{project.name}</strong><small>{project.path}</small></span>
          </label>)}
        </div>
        {!projects.length && <div className="settings-empty">还没有项目，请选择项目文件夹。</div>}
        {selected && !known && <div className="session-project-selected"><I name="i-folder" size={16} /><span>{selected}</span></div>}
        <button type="button" className="btn" disabled={busy} onClick={() => void perform(true)}><I name="i-folder" size={14} />选择其他文件夹…</button>
        {error && <p className="session-project-error" role="alert">{error}</p>}
      </div>
      <div className="modal-foot"><button type="button" className="btn" disabled={busy} onClick={dismiss}>取消</button><button type="button" className="btn btn-primary" disabled={busy || !selected} onClick={() => void perform(false)}>{busy ? '处理中…' : '归入所选项目'}</button></div>
    </div>
  </div>;
}
