import React from 'react';
import { createRoot } from 'react-dom/client';
import { FeedbackSettings } from '../components/FeedbackSettings';
import { SettingsNavigation } from '../components/SettingsNavigation';
import { IconSprite } from '../components/Icons';
import '../design.css';
import '../components/settings-shell.css';

const callbacks = new Map<number, (...args: unknown[]) => unknown>();
let callbackId = 0;
let attempts = 0;
const invoke = async (command: string, args: any = {}) => {
  if (command === 'get_account_status') return { loggedIn: true, email: 'feedback-fixture@example.test' };
  if (command.startsWith('plugin:event|')) return 1;
  if (command === 'plugin:dialog|open') return ['C:\\fixture\\问题截图.png', 'C:\\fixture\\复现视频.mp4'];
  if (command === 'submit_feedback') {
    attempts += 1;
    const progress = { payload: { requestId: args.input.requestId, message: '正在上传附件 1/2…' } };
    for (const callback of callbacks.values()) callback(progress);
    await new Promise(resolve => setTimeout(resolve, 600));
    if (attempts === 1) throw new Error('合成上传中断，内容已保留，请重试');
    return { id: 'fixture-feedback-receipt-20261102' };
  }
  throw new Error('浏览器夹具拒绝未声明调用：' + command);
};
Object.assign(window, {
  __TAURI__: { core: { invoke } },
  __TAURI_INTERNALS__: { invoke, transformCallback: (callback: (...args: unknown[]) => unknown) => {
    const id = ++callbackId;
    callbacks.set(id, callback);
    return id;
  }, unregisterCallback: (id: number) => callbacks.delete(id) },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
});

const root = document.createElement('div');
root.id = 'app';
root.dataset.theme = 'dark';
document.body.appendChild(root);
createRoot(root).render(<><IconSprite /><div className="modal-mask"><div className="modal modal-settings" role="dialog" aria-modal="true" aria-label="设置">
  <div className="modal-head"><span className="modal-title">设置 · 合成数据浏览器验证</span></div>
  <div className="settings-layout"><SettingsNavigation selected="feedback" advanced={false} onSelect={() => {}} onToggleAdvanced={() => {}} />
    <main className="settings-content"><div className="settings-page-heading"><h2>意见反馈</h2><p>报告功能问题或分享新想法，可附上图片和视频。</p></div>
      <FeedbackSettings appVersion="v0.0.0.317 (fixture)" /></main></div>
</div></div></>);
