import { HelpDetails } from './HelpDetails';
import { ReuseStudy } from './ReuseStudy';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { BoundedSelect } from './BoundedSelect';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { Input, Textarea } from './ui/Input';
import { Button } from './ui/Button';
import { getAccountStatus, onAccountCallback, openAccountLogin, type AccountProfile } from '../api/account';
import { getLoginBrowser } from '../api/browserPreference';
import { editFeedback, feedbackError, getFeedbackState, resetFeedback, sendFeedback, subscribeFeedback, validateFeedback } from '../api/feedback';
import './feedback-settings.css';

export function FeedbackSettings({ appVersion }: { appVersion: string }) {
  const { draft, busy, error, message, receipt } = useSyncExternalStore(subscribeFeedback, getFeedbackState, getFeedbackState);
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [accountError, setAccountError] = useState('');
  const [checking, setChecking] = useState(true);
  const refreshAccount = async () => {
    setChecking(true);
    setAccountError('');
    try { setAccount(await getAccountStatus()); }
    catch (failure) { setAccountError(String(failure)); }
    finally { setChecking(false); }
  };
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    getAccountStatus().then(profile => { if (active) setAccount(profile); })
      .catch(failure => { if (active) setAccountError(String(failure)); })
      .finally(() => { if (active) setChecking(false); });
    onAccountCallback(result => { if (active && result.profile) setAccount(result.profile); })
      .then(stop => { if (active) unlisten = stop; else stop(); }).catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, []);

  const addAttachments = async () => {
    try {
      const selected = await open({ multiple: true, directory: false, title: '选择反馈图片或视频',
        filters: [{ name: '图片与视频', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'mp4', 'mov', 'webm'] }] });
      const paths = selected ? (Array.isArray(selected) ? selected : [selected]) : [];
      const combined = [...new Set([...draft.attachments, ...paths])];
      if (combined.length > 5) return feedbackError('最多添加 5 个附件，请减少选择后重试');
      editFeedback({ attachments: combined });
    } catch (failure) { feedbackError(String(failure)); }
  };

  const submitHint = checking ? '正在检查登录状态…' : !account?.loggedIn ? '先登录官网账号，再提交反馈' : validateFeedback(draft);

  return <section className="feedback-settings set-sec" aria-label="意见反馈">
    <div className="feedback-account" data-signed-in={Boolean(account?.loggedIn)}>
      <I name="i-user" size={20} />
      <div><strong>{checking ? '正在检查登录状态…' : account?.loggedIn ? (account.email || account.name || '官网账号') : '登录后可提交反馈'}</strong><small>仅官网管理员可见</small></div>
      {!checking && !account?.loggedIn && <Button variant="ghost" className="btn" disabled={busy} onClick={() => void openAccountLogin(getLoginBrowser()).catch(failure => feedbackError(String(failure)))}>登录账号</Button>}
      <Tooltip label="刷新登录状态"><button className="icon-btn" type="button" aria-label="刷新登录状态" disabled={checking || busy} onClick={() => void refreshAccount()}><I name="i-refresh" size={15} /></button></Tooltip>
    </div>
    {accountError && <p className="feedback-error" role="alert">{accountError}</p>}
    {receipt ? <div className="feedback-success" role="status">
      <h3>已收到你的反馈</h3><p>{message}</p><p>反馈编号：<code>{receipt}</code></p>
      <button className="btn" type="button" onClick={resetFeedback}>再写一条</button>
    </div> : <form onSubmit={event => { event.preventDefault(); void sendFeedback(appVersion); }}>
      <fieldset disabled={busy}>
        <div className="feedback-fields-top">
          <label className="feedback-field">反馈类型<BoundedSelect aria-label="反馈类型" disabled={busy} value={draft.kind} onChange={event => editFeedback({ kind: event.target.value as 'bug' | 'idea' })}>
            <option value="bug">功能问题</option><option value="idea">新想法</option>
          </BoundedSelect></label>
          <label className="feedback-field">标题<Input value={draft.title} maxLength={120} required minLength={2} placeholder="一句话描述问题或想法" onChange={event => editFeedback({ title: event.target.value })} /></label>
        </div>
        <label className="feedback-field">详细描述<Textarea value={draft.content} maxLength={10000} minLength={10} required rows={5}
          placeholder={draft.kind === 'bug' ? '请写下操作步骤、预期和实际结果（至少10字）' : '这项功能能帮你解决什么问题？（至少10字）'} onChange={event => editFeedback({ content: event.target.value })} /></label>
        <div className="feedback-attachment-actions">
          <Button variant="ghost" className="btn feedback-attach" type="button" disabled={draft.attachments.length >= 5} onClick={() => void addAttachments()}><I name="i-clip" size={15} />添加图片或视频<span className="feedback-count">{draft.attachments.length}/5</span></Button>
          <Tooltip label="附件要求" description="最多5个。图片≤10MiB、视频≤50MiB、总计≤100MiB。支持PNG、JPEG、GIF、WebP、MP4、MOV、WebM。满5个后请先移除附件。"><span tabIndex={0} aria-label="附件要求" className="settings-category-help"><I name="i-info" size={15} /></span></Tooltip>
        </div>
        {draft.attachments.length > 0 && <ul className="feedback-files">{draft.attachments.map(path => <li key={path}>
          <I name="i-clip" size={14} /><span>{path.split(/[\\/]/).pop()}</span><Tooltip label="移除附件"><button className="icon-btn" type="button" aria-label={'移除 ' + path.split(/[\\/]/).pop()} onClick={() => editFeedback({ attachments: draft.attachments.filter(item => item !== path) })}><I name="i-x" size={14} /></button></Tooltip>
        </li>)}</ul>}
        <HelpDetails label="联系方式（选填）"><label className="feedback-field"><span>联系方式</span><Input value={draft.contact} maxLength={255} placeholder="邮箱、QQ 或其他联系方式" onChange={event => editFeedback({ contact: event.target.value })} /></label></HelpDetails>
        <HelpDetails label="提交内容与隐私"><p className="feedback-help">发送你填写的内容、所选附件、客户端版本 {appVersion}、操作系统和官网账号。不自动上传日志、项目代码或模型配置；请遮挡附件中的隐私信息。</p></HelpDetails>
        <label className="feedback-consent">
          <input type="checkbox" checked={draft.consent} onChange={event => editFeedback({ consent: event.target.checked })} />
          <span className="feedback-consent-check" aria-hidden="true"><I name="i-check" size={12} /></span>
          <span>我已检查隐私，同意发送反馈、附件及版本/账号信息。</span>
        </label>
      </fieldset>
      {error && <p className="feedback-error" role="alert">{error}</p>}
      {message && <p className="feedback-help" role="status" aria-live="polite">{message}</p>}
      <div className="feedback-actions"><button className="btn btn-primary" type="submit" aria-describedby="feedback-submit-hint" disabled={busy || Boolean(submitHint)}><I name="i-send" size={15} />{busy ? '提交中…' : error ? '重试提交' : '提交反馈'}</button>
        <span id="feedback-submit-hint" className={account?.loggedIn ? "feedback-next-step" : "sr-only"}>{!busy && submitHint}</span>
      </div>
    </form>}
    <ReuseStudy />
  </section>;
}
