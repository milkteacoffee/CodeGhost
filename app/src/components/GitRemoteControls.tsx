import { useEffect, useRef, useState } from 'react';
import { Download, GitBranch } from 'lucide-react';
import { gitRemoteOperation, type GitRemoteRequest } from '../api/git';
import './git-remote.css';

export type GitRemoteTransport = (command: 'git_clone' | 'git_pull', request: GitRemoteRequest, signal?: AbortSignal) => Promise<string>;

/** 手动 Git 下载与 Agent 复用原生入口，目录切换时不回写旧结果。 */
export function GitRemoteControls({ workspacePath, transport = gitRemoteOperation, onChanged, onBusyChanged, disabled = false, canCancel = true }: {
  workspacePath?: string; transport?: GitRemoteTransport; onChanged?: () => void; onBusyChanged?: (busy: boolean) => void; disabled?: boolean; canCancel?: boolean;
}) {
  const [clone, setClone] = useState(false), [url, setUrl] = useState(''), [path, setPath] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const operation = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const context = useRef({ path: workspacePath });
  if (context.current.path !== workspacePath) { context.current = { path: workspacePath }; }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setMessage(''); setError(''); return () => operation.current?.abort(); }, [workspacePath]);
  const run = async (kind: 'git_clone' | 'git_pull') => {
    if (!workspacePath || operation.current || disabled) { return; }
    const scope = context.current, controller = new AbortController(); operation.current = controller;
    setBusy(true); onBusyChanged?.(true); setError(''); setMessage('');
    try {
      const result = await transport(kind, { repoPath: kind === 'git_clone' ? path.trim() : workspacePath,
        ...(kind === 'git_clone' ? { url: url.trim() } : {}), workspacePath, timeoutSecs: 120 }, controller.signal);
      if (mounted.current && context.current === scope) { setMessage(result); onChanged?.(); }
    } catch (failure) {
      if (mounted.current && context.current === scope) { setError(failure instanceof Error ? failure.message : '下载代码失败'); }
    } finally {
      if (operation.current === controller) { operation.current = undefined; }
      if (mounted.current) { setBusy(false); }
      onBusyChanged?.(false);
    }
  };
  return <section className="git-remote-controls" aria-label="远程代码">
    <div className="git-remote-actions"><button type="button" disabled={disabled || busy || !workspacePath} onClick={() => void run('git_pull')}><Download size={14} />拉取最新代码</button>
      <button type="button" disabled={disabled || busy || !workspacePath} aria-expanded={clone} onClick={() => setClone(value => !value)}><GitBranch size={14} />克隆远程仓库…</button></div>
    {!workspacePath && <p>请先选择本机项目目录，克隆到其中的全新子目录。</p>}
    {clone && <form onSubmit={event => { event.preventDefault(); void run('git_clone'); }}>
      <label>仓库地址<input aria-label="仓库地址" value={url} onChange={event => setUrl(event.target.value)} disabled={busy} placeholder="https://… 或 git@host:owner/repo.git" spellCheck={false} /></label>
      <label>全新目录<input aria-label="全新克隆目录" value={path} onChange={event => setPath(event.target.value)} disabled={busy} placeholder="例如：my-project（相对当前项目）" spellCheck={false} /></label>
      <p>沿用本机 Git／SSH 认证；目标目录须不存在，完成后可从项目选择中打开。</p>
      <button type="submit" disabled={disabled || busy || !url.trim() || !path.trim()}>开始克隆</button>
    </form>}
    {busy && <div role="status">正在下载代码…{canCancel && <button type="button" onClick={() => operation.current?.abort()}>停止</button>}</div>}
    {error && <p role="alert">{error}</p>}
    {message && <details open><summary>Git 操作已完成</summary><pre>{message}</pre></details>}
  </section>;
}
