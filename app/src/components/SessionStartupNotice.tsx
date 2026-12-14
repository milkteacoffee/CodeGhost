import { SESSION_STARTUP_MESSAGES, type SessionStartupFailure } from '../api/sessionStartup';

export function SessionStartupNotice({ reason, retry }: { reason?: SessionStartupFailure; retry: () => void }) {
  return <main className="session-startup" aria-label="CodeGhost 会话恢复">
    <section className="session-startup-card">
      <img src="/icon-codeghost.svg" width="48" height="48" alt="" />
      <h1>CodeGhost</h1>
      <div role={reason ? 'alert' : 'status'}>
        <h2>{reason ? '暂未打开工作台' : '正在读取历史会话…'}</h2>
        <p>{reason ? SESSION_STARTUP_MESSAGES[reason] : '读取完成后进入工作台，不会自动执行上次任务。'}</p>
      </div>
      {reason && <><p>为保护已有对话，读取成功前不会创建或保存新会话。</p>
        <button type="button" className="btn primary" onClick={retry}>重试读取</button></>}
    </section>
  </main>;
}
