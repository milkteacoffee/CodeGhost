import { useEffect, useRef, useState } from 'react';
import { Download, Upload, Plus, RefreshCw, Trash2, Check } from 'lucide-react';
import { workProfileCommand, type WorkProfileCommand, type WorkProfileSnapshot, type WorkProfileTransport } from '../api/workProfileCommands';
import { MAX_PROFILE_ARCHIVE_BYTES } from '../api/workProfileData';
import { isTauri } from '../api/keyring';
import './data-sync-settings.css';

async function saveArchive(content: string): Promise<boolean> {
  if (isTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({ defaultPath: 'CodeGhost-profiles.json', filters: [{ name: 'CodeGhost画像', extensions: ['json'] }] });
    if (!path) { return false; }
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('export_work_profiles', { path, content });
    return true;
  }
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = 'CodeGhost-profiles.json';
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); return true;
}

/** 本机画像页复用双端合同；导入仅追加，预览确认后才保存，不自动激活或执行。 */
export function DataSyncSettings({ transport = workProfileCommand, onChanged, readFile, saveFile = saveArchive }: {
  transport?: WorkProfileTransport; onChanged?: (route: { providerId: string; model: string }) => void;
  readFile?: () => Promise<string | undefined>; saveFile?: (content: string) => Promise<boolean>;
}) {
  const [snapshot, setSnapshot] = useState<WorkProfileSnapshot>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false), [name, setName] = useState('');
  const [content, setContent] = useState(''), [preview, setPreview] = useState<WorkProfileSnapshot['preview']>();
  const [confirmed, setConfirmed] = useState(false), [deleting, setDeleting] = useState('');
  const file = useRef<HTMLInputElement>(null), active = useRef(true), pending = useRef(false);
  useEffect(() => { active.current = true;
    void transport({ command: 'read' }).then(value => { if (active.current) { setSnapshot(value); } })
      .catch(() => { if (active.current) { setError('读取本机画像失败，请刷新重试。'); } });
    return () => { active.current = false; }; }, [transport]);
  async function run(input: WorkProfileCommand) {
    if (pending.current) { return; }
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await transport(input);
      if (!active.current) { return; }
      setSnapshot(result);
      if (input.command === 'export' && result.content) {
        if (await saveFile(result.content)) { setNotice('画像配置已导出。'); }
      } else if (input.command === 'preview') { setContent(input.content); setPreview(result.preview); setConfirmed(false); }
      else if (input.command === 'import') { setPreview(undefined); setContent(''); setNotice('已添加本机画像，请选择需要使用的画像。'); }
      else if (input.command === 'create') { setCreating(false); setName(''); }
      else if (input.command === 'delete') { setDeleting(''); }
      else if (input.command === 'activate') { onChanged?.(result.current); setNotice('画像已切换，下一轮任务使用新配置。'); }
    } catch (cause) { if (active.current) { setError(cause instanceof Error ? cause.message : '操作未完成，原配置已保留。'); } }
    finally { pending.current = false; if (active.current) { setBusy(false); } }
  }
  const chooseFile = async () => {
    if (!readFile) { file.current?.click(); return; }
    try { const value = await readFile(); if (value !== undefined) { await run({ command: 'preview', content: value }); } }
    catch { setError('画像文件读取失败，请检查文件格式与大小。'); }
  };
  return <div className="data-sync-settings" aria-label="数据同步设置">
    <div className="data-sync-actions"><button type="button" disabled={busy || !snapshot} onClick={() => void run({ command: 'export' })}><Download size={14} />导出配置</button>
      <button type="button" disabled={busy} onClick={() => void chooseFile()}><Upload size={14} />导入配置</button>
      <button type="button" disabled={busy} onClick={() => void run({ command: 'read' })}><RefreshCw size={14} />刷新</button></div>
    <input ref={file} className="sr-only" type="file" accept=".json,application/json" aria-label="导入画像文件" onChange={event => {
      const selected = event.target.files?.[0]; event.target.value = '';
      if (!selected) { return; }
      if (selected.size > MAX_PROFILE_ARCHIVE_BYTES) { setError('画像文件不能超过2MB'); return; }
      void selected.text().then(value => run({ command: 'preview', content: value })).catch(() => setError('文件读取失败'));
    }} />
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <section className="personalization-card"><header><div><h2>本机 Agent 画像</h2><p>为不同工作保存选模、个性化、Skills 与个人记忆。项目记忆仍属于当前工作区。</p></div>
      <button type="button" disabled={busy || !snapshot} onClick={() => setCreating(true)}><Plus size={14} />新建画像</button></header>
      {creating && <form className="profile-create" onSubmit={event => { event.preventDefault(); if (snapshot) { void run({ command: 'create', name, revision: snapshot.revision }); } }}>
        <label>画像名称<input autoFocus aria-label="画像名称" value={name} maxLength={60} placeholder="如：架构师-Agent" onChange={event => setName(event.target.value)} /></label>
        <button type="submit" disabled={busy || !name.trim()}>保存当前配置</button><button type="button" disabled={busy} onClick={() => setCreating(false)}>取消</button></form>}
      {snapshot ? <div className="profile-list">
        <div className="profile-row"><button type="button" disabled={busy} aria-pressed={snapshot.activeId === null}
          onClick={() => void run({ command: 'activate', id: null, revision: snapshot.revision })}><strong>默认画像</strong><span>原有本机配置</span>{snapshot.activeId === null && <Check size={14} />}</button></div>
        {snapshot.profiles.map(profile => <div key={profile.id} className="profile-row">
          <button type="button" disabled={busy} aria-pressed={profile.id === snapshot.activeId}
            onClick={() => void run({ command: 'activate', id: profile.id, revision: snapshot.revision })}><strong>{profile.name}</strong>
            <span>{profile.model || '尚未选模'} · {profile.skills} 项技能 · {profile.memories} 条个人记忆</span>{profile.id === snapshot.activeId && <Check size={14} />}</button>
          <button type="button" aria-label={'删除画像 ' + profile.name} disabled={busy || profile.id === snapshot.activeId} onClick={() => setDeleting(profile.id)}><Trash2 size={14} /></button>
          {deleting === profile.id && <div className="profile-delete">确认删除此画像？<button type="button" disabled={busy}
            onClick={() => void run({ command: 'delete', id: profile.id, revision: snapshot.revision })}>确认删除</button><button type="button" onClick={() => setDeleting('')}>取消</button></div>}
        </div>)}
      </div> : <p role="status">正在读取本机画像…</p>}
    </section>
    {preview && <section className="personalization-card"><h2>导入预览</h2><p>将追加以下画像。模型连接需在本机配置，导入不会激活画像。</p>
      {preview.map((item, index) => <p key={index}>{item.name} · {item.model || '未选模型'} · {item.skills} 项技能 · {item.memories} 条记忆</p>)}
      <label className="profile-confirm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我已检查来源与提示词，确认导入本机</label>
      <button type="button" disabled={busy || !confirmed || !snapshot} onClick={() => snapshot && void run({ command: 'import', content, revision: snapshot.revision })}>确认导入</button>
      <button type="button" disabled={busy} onClick={() => { setPreview(undefined); setContent(''); }}>取消</button></section>}
    <p className="data-sync-note">配置保存在本机。导出包含提示词、Skills 和个人记忆，请妥善保存；API Key、系统权限、会话与项目文件不包含在画像中。远端同步稍后接入。</p>
  </div>;
}
