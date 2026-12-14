import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getLoginBrowser } from '../api/browserPreference';
import { HelpDetails } from './HelpDetails';

/** 保存失败不能靠丢弃数据绕过；旧版无法修复自身时提供独立的手动升级路径。 */
export function UpdateRecoveryHelp({ error }: { error: string }) {
  const [openError, setOpenError] = useState('');
  if (!error.startsWith('UPDATE_STORAGE_UNSAVED:')) return null;
  const openGuide = async () => {
    try {
      await invoke('open_external_https_url', { browser: getLoginBrowser(), url: 'https://modelghost.cn/codeghost-docs.html#update-recovery' });
      setOpenError('');
    } catch { setOpenError('未能打开浏览器，请访问 modelghost.cn 的使用文档，查看“更新受阻恢复”。'); }
  };
  return <HelpDetails label="更新受阻恢复">
    <p>更新包已下载并校验，当前等待保存完成。重复下载不能修复保存问题；可以先重试保存。</p>
    <p>如果旧版持续无法保存，请先将未发送输入、重要对话和未保存的设置另存备份，确认任务结束后正常退出，再启动官网新版免安装包。保留应用数据目录，无需卸载或清空历史。</p>
    <p>新版不能在旧进程中直接生效。若正常退出仍被阻止，或重要内容无法备份，请保留旧窗口并联系支持。</p>
    <button type="button" className="btn" onClick={() => void openGuide()}>查看手动更新说明</button>
    {openError && <p role="alert">{openError}</p>}
  </HelpDetails>;
}
