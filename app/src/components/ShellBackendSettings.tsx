import { useEffect, useState } from 'react';
import { shellBackend, containerPending, type ContainerProposal, type ShellBackend, type ShellBackendStatus } from '../api/shellBackend';
import { SettingsDisclosure } from './SettingsDisclosure';
import { HelpDetails } from './HelpDetails';
import './shell-backend-settings.css';

export function ShellBackendSettings() {
  const [state, setState] = useState<ShellBackendStatus>();
  const [form, setForm] = useState<ContainerProposal>({ engine: 'docker', executable: '', endpoint: 'npipe:////./pipe/docker_engine', image: '', uid: 65534, gid: 65534 });
  const [prepared, setPrepared] = useState<ShellBackend>();
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [trusted, setTrusted] = useState(false);
  const refresh = async () => { const next = await shellBackend.status(); setState(next); return next; };
  useEffect(() => { let active = true;
    void shellBackend.status().then(next => { if (active) { setState(next); if (next.config.backend === 'container') {
      const { engine, executable, endpoint, image, uid, gid } = next.config; setForm({ engine, executable, endpoint, image, uid, gid });
    } } })
      .catch(() => { if (active) setNotice('当前宿主未提供原生Shell设置，或配置读取失败；原记录保留。'); });
    return () => { active = false; };
  }, []);
  const perform = async (action: () => Promise<void>) => {
    if (busy) return; setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const change = (patch: Partial<ContainerProposal>) => { setForm(current => ({ ...current, ...patch })); setPrepared(undefined); };
  const pending = state?.runs.filter(containerPending) ?? [];
  const retained = state?.runs.filter(run => !run.cleanupComplete) ?? [];
  return <SettingsDisclosure className="shell-backend-settings" label="Shell执行环境" summary={state?.config.backend === 'container' ? '本地容器' : state ? '本地Shell' : '未读取'}>
    <p className="hint">普通Shell使用本机环境。可选容器使用你已安装并启动的Docker Desktop或Podman，不需要云服务器；不会安装服务或下载镜像。</p>
    {state?.config.backend === 'container' && <p>本地 Linux 容器禁止直接联网，不继承宿主环境。项目目录可写，目录内的密钥文件仍可能被读取。环境不可用时拒绝执行。</p>}
    <button type="button" className="btn" disabled={busy || !state || !!pending.length || state.config.backend === 'local'} onClick={() => void perform(async () => {
      if (!window.confirm('切换为本机Shell？后续命令使用原本机权限设置，容器隔离只适用于容器后端。')) return;
      await shellBackend.save({ backend: 'local' }); await refresh(); setPrepared(undefined); setNotice('已切换为本机Shell。');
    })}>使用本机Shell</button>
    <SettingsDisclosure label="配置本地容器（可选）" summary="需要已就绪的本机环境">
      <div className="shell-backend-form">
      <label>引擎<select aria-label="容器引擎" disabled={busy} value={form.engine} onChange={event => change({ engine: event.target.value as ContainerProposal['engine'] })}>
        <option value="docker">Docker兼容客户端</option><option value="podman">Podman（本机Unix Socket）</option></select></label>
      <label>客户端绝对路径<input aria-label="容器引擎绝对路径" disabled={busy} value={form.executable} maxLength={2048} onChange={event => change({ executable: event.target.value })} /></label>
      <label>本机连接<input aria-label="本机容器连接" disabled={busy} value={form.endpoint} maxLength={2048} onChange={event => change({ endpoint: event.target.value })} /></label>
      <label>已准备的Linux镜像ID<input aria-label="容器镜像ID" disabled={busy} value={form.image} placeholder="sha256:完整64位摘要" maxLength={71} onChange={event => change({ image: event.target.value })} /></label>
      <div className="shell-backend-identity"><label>命令UID<input aria-label="容器命令UID" type="number" min={1000} max={65534} disabled={busy} value={form.uid} onChange={event => change({ uid: Number(event.target.value) })} /></label>
        <label>命令GID<input aria-label="容器命令GID" type="number" min={1000} max={65534} disabled={busy} value={form.gid} onChange={event => change({ gid: Number(event.target.value) })} /></label></div>
      </div>
      <HelpDetails label="镜像与本机连接要求"><p>镜像须受信、只包含PATH等标准环境、没有额外挂载卷，并提供GNU /usr/bin/timeout和util-linux /usr/bin/setpriv。Linux项目权限需允许所选UID/GID写入；缺少依赖会真实失败，不自动修补镜像。</p>
        <p>Windows使用Docker兼容的本机命名管道，Podman可通过其Docker兼容接口连接。Linux或macOS使用本机unix://Socket；不接受TCP、SSH或云端Context。固定网络关闭、根文件系统只读、项目挂载到/workspace、512MiB内存、2CPU、128进程与最长600秒；放手去做和许愿模式不放宽这些容器限制。</p>
        <p>容器可读写所选项目，包括项目内已有的敏感文件；不会挂载其他宿主目录。系统网络白名单、凭据代理和全部工具的统一隔离仍待实现，容器设置不覆盖PTY、Git或其他本机工具。</p></HelpDetails>
      <label className="shell-backend-consent"><input type="checkbox" checked={trusted} disabled={busy} onChange={event => { setTrusted(event.target.checked); setPrepared(undefined); }} />我信任此本机引擎与镜像，确认允许容器命令修改当前项目</label>
      <button type="button" className="btn" disabled={busy || !trusted || !state || !!pending.length} onClick={() => void perform(async () => {
        const next = await shellBackend.prepare(form); setPrepared(next); setNotice('本机连接与镜像已核对，尚未启用或执行项目命令。');
      })}>检查本机引擎与镜像</button>
      {prepared?.backend === 'container' && <div role="status"><p>引擎SHA-256：<code style={{ overflowWrap: 'anywhere' }}>{prepared.sha256}</code></p>
        <button type="button" className="btn" disabled={busy || !trusted} onClick={() => void perform(async () => {
          await shellBackend.save(prepared); await refresh(); setPrepared(undefined); setNotice('已启用本地容器Shell；后续命令使用已确认的固定限制。');
        })}>确认并启用本地容器</button></div>}
    </SettingsDisclosure>
    {retained.length > 0 && <div role="status"><p>{pending.length ? `${pending.length}个容器仍在途或待核对；新命令暂时阻止。` : '有已停止容器尚待清理。'}</p>
      <button type="button" className="btn" disabled={busy} onClick={() => void perform(async () => { await shellBackend.reconcile(); await refresh(); })}>核对本机状态</button>
      <button type="button" className="btn" disabled={busy || !pending.some(run => !run.startConflict)} onClick={() => void perform(async () => {
        if (!window.confirm('停止CodeGhost记录的在途容器并核对退出状态？不会停止其他容器或重放命令。')) return;
        await shellBackend.reconcile(true); await refresh();
      })}>停止已记录容器</button>
      {retained.map(run => run.startConflict ? <div key={run.name}>
        <p className="hint">启动记录冲突，结果未知。不会自动停止或删除此容器。</p>
        <p className="hint" style={{ overflowWrap: 'anywhere' }}>{run.name} · {run.containerId}</p>
        <button type="button" className="btn" disabled={busy || !run.containerId} onClick={() => void perform(async () => {
          if (!run.containerId || !window.confirm('已在本机引擎核对该容器和外部改动？仅当原 ID 和名称均不存在时解除占用。原任务结果仍为未知，不会重放。')) return;
          await shellBackend.releaseConflict(run.name, run.containerId);
          await refresh();
          setNotice('已解除占用。原任务结果仍为未知。');
        })}>核对并解除占用</button>
      </div> : <p className="hint" key={run.name}>{run.name} · {run.state} · {run.exitCode === null ? '退出码未知／未启动' : `退出码${run.exitCode}`}</p>)}
    </div>}
    {notice && <p role="status" className="hint">{notice}</p>}
  </SettingsDisclosure>;
}
