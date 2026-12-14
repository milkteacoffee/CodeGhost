import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getAccountStatus, logoutAccount, onAccountCallback, openAccountHome, openAccountLogin,
  type AccountProfile } from '../api/account';
import { getLoginBrowser } from '../api/browserPreference';
import { createLatestRequestGate } from '../api/latestRequest';
import { useAppDispatch, useToast } from '../store/store';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { useBoundedMenu } from './useBoundedMenu';
import './workspace-chrome.css';

/** 侧栏收起时将账号入口放到顶栏，避开编辑器与发送工具。 */
export function AccountStatusBar({ compact = false }: { compact?: boolean }) {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const [account, setAccount] = useState<AccountProfile>({ loggedIn: false });
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [accountError, setAccountError] = useState('');
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const lastRefresh = useRef(0);
  const requests = useRef(createLatestRequestGate());
  const authRequests = useRef(createLatestRequestGate());
  const authBusy = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useBoundedMenu(panel, { anchorRef: root, side: compact ? 'bottom' : 'top', gap: 10, onDismiss: () => setMenuOpen(false) });

  const applyProfile = useCallback((profile: AccountProfile) => {
    setAccount(profile); setAvatarFailed(false); setRevision(Date.now());
    lastRefresh.current = Date.now();
  }, []);

  const refreshAccount = useCallback(async (announce = false, fallback?: AccountProfile) => {
    const current = requests.current.begin();
    setChecking(true);
    try {
      const profile = await getAccountStatus();
      if (!current()) return;
      applyProfile(profile); setAccountError('');
      if (announce) toast(profile.loggedIn ? '账户资料已同步' : '当前未登录 ModelGhost');
    } catch (error) {
      if (!current()) return;
      if (fallback) applyProfile(fallback);
      const message = error instanceof Error ? error.message : '同步账户资料失败';
      setAccountError(message);
      if (announce) toast(message);
    } finally {
      if (current()) setChecking(false);
    }
  }, [applyProfile, toast]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void refreshAccount();
    onAccountCallback(result => {
      if (!active) return;
      toast(result.message);
      if (result.ok) void refreshAccount(false, result.profile ?? undefined);
    }).then(stop => { if (active) unlisten = stop; else stop(); })
      .catch(() => { if (active) setAccountError('账号回调暂不可用，可手动同步'); });
    const refreshAfterWebsiteEdit = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRefresh.current >= 10000) {
        void refreshAccount();
      }
    };
    window.addEventListener('focus', refreshAfterWebsiteEdit);
    document.addEventListener('visibilitychange', refreshAfterWebsiteEdit);
    return () => {
      active = false; requests.current.invalidate(); authRequests.current.invalidate(); authBusy.current = false; unlisten?.();
      window.removeEventListener('focus', refreshAfterWebsiteEdit);
      document.removeEventListener('visibilitychange', refreshAfterWebsiteEdit);
    };
  }, [refreshAccount, toast]);

  useEffect(() => {
    if (!menuOpen) return;
    const first = window.setTimeout(() => panel.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus(), 0);
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!root.current?.contains(event.target as Node)) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); setMenuOpen(false); trigger.current?.focus();
      } else if (event.key === 'Tab') setMenuOpen(false);
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const items = [...(panel.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    return () => {
      window.clearTimeout(first);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keyboard);
    };
  }, [menuOpen]);

  const login = async (switchAccount = false) => {
    if (authBusy.current) return;
    authBusy.current = true;
    const current = authRequests.current.begin();
    requests.current.invalidate();
    setBusy(true); setChecking(false); setMenuOpen(false);
    try {
      if (switchAccount) {
        await logoutAccount();
        if (!current()) return;
        applyProfile({ loggedIn: false });
      }
      await openAccountLogin(getLoginBrowser());
      if (current()) toast('已在浏览器打开 ModelGhost 登录页');
    } catch (error) {
      if (current()) toast(error instanceof Error ? error.message : '打开登录页失败');
    } finally { if (current()) { authBusy.current = false; setBusy(false); } }
  };

  const signOut = async () => {
    if (authBusy.current) return;
    authBusy.current = true;
    const current = authRequests.current.begin();
    requests.current.invalidate();
    setBusy(true); setChecking(false);
    try {
      await logoutAccount();
      if (!current()) return;
      requests.current.invalidate();
      applyProfile({ loggedIn: false }); setAccountError(''); setMenuOpen(false);
      toast('已退出 CodeGhost 的 ModelGhost 账户');
    } catch (error) {
      if (current()) toast(error instanceof Error ? error.message : '退出登录失败');
    } finally { if (current()) { authBusy.current = false; setBusy(false); } }
  };

  const goToAccountHome = async () => {
    try {
      await openAccountHome(getLoginBrowser());
      setMenuOpen(false);
    } catch (error) { toast(error instanceof Error ? error.message : '打开官网主页失败'); }
  };

  const openSettings = () => {
    trigger.current?.focus(); setMenuOpen(false);
    dispatch({ type: 'SET', payload: { modalSettings: true } });
  };
  const name = account.name || account.email || 'ModelGhost 用户';
  const avatar = account.avatarUrl
    ? `${account.avatarUrl}${account.avatarUrl.includes('?') ? '&' : '?'}codeghost_profile=${revision}` : '';

  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSlot(document.getElementById('compact-account-slot')); }, []);
  const tray = <div className="sidebar-system-tray" data-compact={compact} aria-label="用户身份与系统入口">
    <div className="sidebar-account account-menu-wrap" ref={root}>
      <Tooltip label={account.loggedIn ? name : '登录/同步账号'} description={accountError || undefined} placement="top">
        <button type="button" ref={trigger} className={'account-identity ' + (account.loggedIn ? 'signed-in' : 'signed-out')}
          disabled={busy || checking} aria-label={account.loggedIn ? '打开 ModelGhost 账户菜单' : '登录/同步账号'}
          aria-haspopup={account.loggedIn ? 'menu' : undefined} aria-expanded={account.loggedIn ? menuOpen : undefined}
          onClick={() => account.loggedIn ? setMenuOpen(value => !value) : void login()}>
          <span className="account-identity-avatar" aria-hidden="true">{account.loggedIn
            ? avatar && !avatarFailed ? <img src={avatar} alt="" onError={() => setAvatarFailed(true)} /> : name.slice(0, 1).toUpperCase()
            : <I name="i-user" size={18} />}</span>
          <span className="account-identity-copy"><strong>{account.loggedIn ? name : '登录/同步账号'}</strong>
            <small>{checking ? '正在同步…' : accountError ? '同步暂不可用' : account.loggedIn ? '已连接 ModelGhost' : '同步账号资料'}</small></span>
        </button>
      </Tooltip>
      {account.loggedIn && menuOpen && <div className="account-menu" ref={panel} role="menu" aria-label="ModelGhost 账户菜单">
        <div className="account-menu-profile"><div className="account-menu-identity"><strong>{name}</strong><span>{account.email || '已登录'}</span></div></div>
        <button type="button" role="menuitem" className="account-menu-item" disabled={busy || checking} onClick={() => void refreshAccount(true)}><I name="i-refresh" size={15} />同步账户资料</button>
        <button type="button" role="menuitem" className="account-menu-item" onClick={() => void goToAccountHome()}><I name="i-logo" size={15} />进入官网主页</button>
        <button type="button" role="menuitem" className="account-menu-item" disabled={busy} onClick={() => void login(true)}><I name="i-user" size={15} />切换账号</button>
        <button type="button" role="menuitem" className="account-menu-item" onClick={openSettings}><Settings size={15} strokeWidth={1.5} aria-hidden="true" />设置</button>
        <button type="button" role="menuitem" className="account-menu-item danger" disabled={busy} onClick={() => void signOut()}><I name="i-x" size={15} />退出登录</button>
      </div>}
    </div>
    <Tooltip label="设置" description="主题、模型与应用偏好" placement="top"><button type="button" className="account-settings" aria-label="打开设置" onClick={openSettings}><Settings size={18} strokeWidth={1.5} aria-hidden="true" /></button></Tooltip>
  </div>;
  return compact && slot ? createPortal(tray, slot) : tray;
}
