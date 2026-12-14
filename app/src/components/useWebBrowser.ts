import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { webBrowserService, webBrowserAvailable, WebBrowserError, type InstalledWebBrowser, type WebBrowserChoice, type WebBrowserTarget } from '../api/webBrowser';
import { subscribePersistence } from '../api/persistentKv';

export interface WebBrowserDialogState {
  status: 'detecting' | 'ready' | 'saving';
  installed: InstalledWebBrowser[];
  selected: WebBrowserChoice;
  openAfterConfirm: boolean;
  error: string;
}

export function useWebBrowser(target?: WebBrowserTarget, disabled = false, workspacePath?: string) {
  const [choice, setChoice] = useState(webBrowserService.read);
  const [dialog, setDialog] = useState<WebBrowserDialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const serial = useRef(0);
  const locked = useRef(false);
  const identity = JSON.stringify([target, disabled, workspacePath]);
  const identityRef = useRef(identity);
  useLayoutEffect(() => { identityRef.current = identity; }, [identity]);
  useEffect(() => {
    const refresh = () => setChoice(webBrowserService.read());
    const unsubscribe = subscribePersistence(refresh);
    window.addEventListener('codeghost:web-browser', refresh);
    return () => { unsubscribe(); window.removeEventListener('codeghost:web-browser', refresh); };
  }, []);
  useEffect(() => {
    const invalidate = () => { serial.current++; };
    invalidate(); locked.current = false; setBusy(false); setDialog(null); setNotice('');
    return invalidate;
  }, [identity]);
  const current = (request: number, captured: string) => request === serial.current && identityRef.current === captured && !disabled;
  const detect = async (openAfterConfirm: boolean, error = '') => {
    if (disabled || locked.current) return;
    const request = ++serial.current;
    const captured = identity;
    locked.current = true; setNotice('');
    setDialog({ status: 'detecting', installed: [], selected: { browser: 'default' }, openAfterConfirm, error });
    try {
      const installed = await webBrowserService.detect(workspacePath ?? target?.workspacePath);
      if (!current(request, captured)) return;
      const previous = webBrowserService.read();
      const selected = previous && webBrowserAvailable(previous, installed) ? previous
        : installed[0] ? { browser: installed[0].id, path: installed[0].path } : { browser: 'default' as const };
      setDialog({ status: 'ready', installed, selected, openAfterConfirm, error });
    } catch (failure) {
      if (current(request, captured)) setDialog({ status: 'ready', installed: [], selected: { browser: 'default' }, openAfterConfirm,
        error: failure instanceof WebBrowserError ? failure.message : '浏览器识别失败，请重试。' });
    } finally { if (request === serial.current) locked.current = false; }
  };
  const launch = async () => {
    if (!target || disabled || locked.current || dialog) return;
    const selected = webBrowserService.read();
    if (!selected) { await detect(true); return; }
    const request = ++serial.current;
    const captured = identity;
    locked.current = true; setBusy(true); setNotice('');
    let missing = '';
    try {
      if (await webBrowserService.open(target, selected, () => current(request, captured))) {
        setChoice(selected); setNotice('已请求所选浏览器打开网页；不代表网页运行或功能检查通过。');
      }
    } catch (failure) {
      if (current(request, captured)) {
        if (failure instanceof WebBrowserError && failure.kind === 'missing') missing = failure.message;
        else setNotice(failure instanceof WebBrowserError ? failure.message : '未能打开网页，请重试。');
      }
    } finally { if (request === serial.current) { locked.current = false; setBusy(false); } }
    if (missing && current(request, captured)) await detect(true, missing);
  };
  const confirm = async () => {
    if (!dialog || dialog.status !== 'ready' || disabled || locked.current) return;
    const request = ++serial.current;
    const captured = identity;
    locked.current = true; setBusy(true); setDialog({ ...dialog, status: 'saving', error: '' });
    try {
      if (!await webBrowserService.confirm(dialog.selected, workspacePath ?? target?.workspacePath, () => current(request, captured))) return;
      setChoice(dialog.selected);
      if (dialog.openAfterConfirm && target) {
        if (!await webBrowserService.open(target, dialog.selected, () => current(request, captured))) return;
        setNotice('网页浏览器配置已保存，已请求打开；不代表网页运行或功能检查通过。');
      } else setNotice('网页浏览器配置已保存；账户登录和 Windows 默认浏览器不变。');
      setDialog(null);
    } catch (failure) {
      if (current(request, captured)) setDialog({ ...dialog, status: 'ready', error: failure instanceof WebBrowserError ? failure.message : '配置或打开失败，请重试。' });
    } finally { if (request === serial.current) { locked.current = false; setBusy(false); } }
  };
  const cancel = () => {
    if (dialog?.status === 'saving') return;
    serial.current++; locked.current = false; setDialog(null); setBusy(false); setNotice('已取消后续操作；不会继续配置或打开网页。');
  };
  return { choice, dialog, busy: busy || dialog?.status === 'detecting' || dialog?.status === 'saving', notice,
    configure: () => detect(false), launch, confirm, cancel, refresh: () => detect(Boolean(dialog?.openAfterConfirm)),
    select: (selected: WebBrowserChoice) => setDialog(value => value?.status === 'ready' ? { ...value, selected } : value) };
}

export type WebBrowserController = ReturnType<typeof useWebBrowser>;
