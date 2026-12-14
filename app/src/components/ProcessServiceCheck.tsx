import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { checkProcessService, detectProcessService, type ProcessServiceResult } from '../api/processService';
import { liveProcessState, liveProcessRevision, readLiveProcess, subscribeLiveProcesses } from '../api/processes';
import { getLoginBrowser } from '../api/browserPreference';
import './process-service.css';
import { HelpDetails } from './HelpDetails';

export function ProcessServiceCheck({ handle, workspace }: { handle: string; workspace: string }) {
  useSyncExternalStore(subscribeLiveProcesses, liveProcessRevision, liveProcessRevision);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'address' | 'check' | 'open' | ''>('address');
  const [result, setResult] = useState<ProcessServiceResult>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const generation = useRef(0);
  const edited = useRef(false);
  const acting = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const live = liveProcessState(handle, workspace);

  useEffect(() => {
    const token = ++generation.current;
    void detectProcessService(handle, workspace).then(address => {
      if (token !== generation.current || edited.current) return;
      setUrl(address);
      setNotice(address ? '已从当前进程日志识别本机地址，尚未检测。可修改为具体接口路径。' : '日志中未发现本机地址，请填写服务实际监听地址或接口路径。');
    }).catch(() => {
      if (token === generation.current) setError('无法读取当前进程日志，请到“查看输出”检查后填写地址。');
    }).finally(() => {
      if (token === generation.current) setBusy('');
    });
    return () => { generation.current++; controller.current?.abort(); };
  }, [handle, workspace]);

  const cancel = () => {
    generation.current++;
    controller.current?.abort();
    acting.current = false;
    setBusy('');
    setResult(undefined);
    setError('');
  };
  const change = (value: string) => {
    cancel();
    edited.current = true;
    setUrl(value);
    setNotice('地址已修改，需重新检测；不会自动发送请求。');
  };
  const check = async () => {
    if (acting.current || live !== 'running') return;
    acting.current = true;
    const token = ++generation.current;
    const current = new AbortController();
    controller.current = current;
    setBusy('check'); setError(''); setNotice(''); setResult(undefined);
    try {
      const checked = await checkProcessService(handle, workspace, url, current.signal);
      if (token !== generation.current) return;
      setResult(checked);
      if (!checked.ready) setError(checked.error);
    } catch (failure) {
      if (token === generation.current) setError(String(failure instanceof Error ? failure.message : failure));
    } finally {
      if (token === generation.current) { acting.current = false; setBusy(''); }
    }
  };
  const open = async () => {
    if (acting.current || !result?.ready || live !== 'running') return;
    acting.current = true;
    const token = ++generation.current;
    setBusy('open'); setError('');
    try {
      const { snapshot } = await readLiveProcess(handle, workspace);
      if (token !== generation.current) return;
      if (!snapshot.running) throw new Error('进程已退出，不打开失效预览。');
      await invoke('open_local_preview_url', { url: result.url, browser: getLoginBrowser() });
      if (token === generation.current) setNotice('已请求在浏览器打开；功能是否正确仍需实际自测。');
    } catch (failure) {
      if (token === generation.current) setError(String(failure instanceof Error ? failure.message : failure));
    } finally {
      if (token === generation.current) { acting.current = false; setBusy(''); }
    }
  };

  return <section className="process-service" aria-label="本机服务验证">
    <h4>本机服务验证</h4>
    <p>仅检测本机地址 · 最长 5 秒</p>
    <label>检测地址<input aria-label="服务检测地址" value={url} maxLength={8192} placeholder="http://127.0.0.1:3000/health" spellCheck={false} onChange={event => change(event.target.value)} /></label>
    <div className="process-service-actions"><button type="button" className="btn" disabled={Boolean(busy) || live !== 'running' || !url} onClick={() => void check()}>{busy === 'check' ? '正在检测…' : result || error ? '重新检测' : '检测服务'}</button>
      {busy === 'check' && <button type="button" className="btn" onClick={() => { cancel(); setNotice('检测已取消，后台服务继续运行。'); }}>取消检测</button>}
      <button type="button" className="btn" disabled={Boolean(busy) || live !== 'running' || !result?.ready} onClick={() => void open()}>{busy === 'open' ? '正在打开…' : '打开预览'}</button></div>
    <div role="status">{live === 'exited' ? '进程已退出，检测结果不再代表可用；可查看日志和退出码。' : live !== 'running' ? '当前进程控制权不可用，请重新查看后台管理。' : busy === 'address' ? '正在读取当前进程日志…' : notice}</div>
    {error && <p role="alert">{error}</p>}
    {result && <div className="process-service-result" data-ready={result.ready}>
      <strong>{result.ready ? 'HTTP 检测通过' : 'HTTP 检测未通过'}</strong>
      <span>{result.http_status === null ? '未收到 HTTP 响应' : 'HTTP ' + result.http_status} · {result.elapsed_ms} 毫秒 · {new Date(result.checkedAt).toLocaleTimeString()}</span>
      {result.body_preview && <pre aria-label="服务响应摘要">{result.body_preview}</pre>}
      {result.body_truncated && <p>响应仅保留前 8192 字节，省略内容不能视为已验证。</p>}
    </div>}
    <HelpDetails label="检测方式与范围"><p>进程启动 ≠ 服务就绪。一次 GET 最长 5 秒，无代理、不跟随重定向；只检测本机回环地址。</p><p>HTTP 2xx 仅证明此时地址可响应，不证明端口归属或业务功能正确。Agent 还需执行项目测试/断言；收起面板不会停止服务。</p></HelpDetails>
  </section>;
}
