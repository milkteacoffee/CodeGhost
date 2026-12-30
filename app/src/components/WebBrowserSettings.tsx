import { PanelsTopLeft } from 'lucide-react';
import { SettingLabel } from './SettingLabel';
import { useId } from 'react';
import { createPortal } from 'react-dom';
import { WEB_BROWSER_LABELS } from '../api/webBrowser';
import { useWebBrowser, type WebBrowserController } from './useWebBrowser';
import { useDialogFocus } from './useDialogFocus';
import './web-browser-settings.css';
import { HelpDetails } from './HelpDetails';
import { SettingTip } from './Tooltip';
import { I } from './Icons';

export function WebBrowserDialog({ controller }: { controller: WebBrowserController }) {
  const { dialog } = controller;
  const titleId = useId();
  const descriptionId = useId();
  const ref = useDialogFocus<HTMLDivElement>(Boolean(dialog), controller.cancel);
  if (!dialog) return null;
  const pending = dialog.status !== 'ready';
  return createPortal(<div className="modal-mask web-browser-backdrop" onClick={controller.cancel}>
    <div ref={ref} className="modal web-browser-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}
      aria-describedby={descriptionId} tabIndex={-1} onClick={event => event.stopPropagation()}>
      <h2 id={titleId}>确认网页浏览器配置</h2>
      <p id={descriptionId}>自动识别本机已安装的 Edge 和 Chrome。只有点击确认才保存到平台；不安装软件、不修改系统默认浏览器，也不影响账户登录。</p>
      <p className="web-browser-safety">在外部浏览器中打开网页会运行其中的脚本，也可能联网。请只打开你信任的成果；对话内的安全预览仍然保留。</p>
      {dialog.status === 'detecting' && <p role="status">正在识别本机浏览器…</p>}
      {dialog.status !== 'detecting' && <fieldset disabled={pending}>
        <legend>选择网页浏览器</legend>
        {(['edge', 'chrome'] as const).map(id => {
          const browser = dialog.installed.find(item => item.id === id);
          return <label className={'web-browser-option ' + (browser ? '' : 'unavailable')} key={id}>
            <input type="radio" name={titleId} value={id} checked={dialog.selected.browser === id} disabled={!browser}
              onChange={() => browser && controller.select({ browser: id, path: browser.path })} />
            <span><strong>{WEB_BROWSER_LABELS[id]}</strong><small>{browser ? '已检测到 · ' + ({ system: '系统安装目录', user: '用户安装目录', registry: '应用注册信息' }[browser.source]) : '未检测到 · 不自动安装'}</small>
              {browser && <code title={browser.path}>{browser.path}</code>}</span>
          </label>;
        })}
        <label className="web-browser-option"><input type="radio" name={titleId} value="default" checked={dialog.selected.browser === 'default'}
          onChange={() => controller.select({ browser: 'default' })} /><span><strong>系统默认浏览器</strong><small>由 Windows 决定使用哪个浏览器；平台不修改系统设置</small></span></label>
      </fieldset>}
      <HelpDetails label="浏览器识别范围"><p>只检查标准安装目录及浏览器注册信息，不读取浏览记录或个人资料；自定义便携目录未注册时可能无法识别。</p></HelpDetails>
      {dialog.error && <p role="alert" className="web-browser-error">{dialog.error}</p>}
      <div className="web-browser-actions">
        <button type="button" className="btn" disabled={pending} onClick={() => void controller.refresh()}>重新识别浏览器</button>
        <button type="button" className="btn" data-dialog-initial disabled={dialog.status === 'saving'} onClick={controller.cancel}>取消</button>
        <button type="button" className="btn primary" disabled={pending} onClick={() => void controller.confirm()}>
          {dialog.status === 'saving' ? '正在保存或打开…' : dialog.openAfterConfirm ? '确认配置并打开' : '确认配置'}
        </button>
      </div>
    </div>
  </div>, document.getElementById('app') ?? document.body);
}

export function WebBrowserSettings() {
  const controller = useWebBrowser();
  return <div className="set-row web-browser-setting" role="group" aria-label="成果网页浏览器">
    <div className="grow"><SettingTip label="成果网页浏览器" description="用于打开生成的网页，需你确认后保存，不影响账户登录或系统默认浏览器。"><SettingLabel icon={PanelsTopLeft}>成果网页浏览器</SettingLabel></SettingTip><div className="hint">{controller.choice ? WEB_BROWSER_LABELS[controller.choice.browser] : '未配置'}</div>
      {controller.notice && <div role="status" className="hint">{controller.notice}</div>}</div>
    <button type="button" className="btn" disabled={controller.busy} onClick={() => void controller.configure()}><I name="i-globe" size={14} />配置浏览器</button>
    <WebBrowserDialog controller={controller} />
  </div>;
}
