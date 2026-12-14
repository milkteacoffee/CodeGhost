import type { LoginBrowser } from './browserPreference';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface AccountProfile {
  loggedIn: boolean;
  email?: string | null;
  name?: string | null;
  avatarUrl?: string | null;
}

export interface AccountCallbackResult {
  ok: boolean;
  message: string;
  profile?: AccountProfile | null;
}

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const fn = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!fn) throw new Error('主站登录仅在 CodeGhost 桌面版中可用');
  return fn(cmd, args) as Promise<T>;
}

export function openAccountLogin(browser: LoginBrowser): Promise<void> {
  return invoke<void>('open_account_login', { browser });
}

export function openAccountHome(browser: LoginBrowser): Promise<void> {
  return invoke<void>('open_account_home', { browser });
}

export function getAccountStatus(): Promise<AccountProfile> {
  return invoke<AccountProfile>('get_account_status');
}

export function logoutAccount(): Promise<void> {
  return invoke<void>('logout_account');
}

export function onAccountCallback(
  callback: (result: AccountCallbackResult) => void,
): Promise<UnlistenFn> {
  return listen<AccountCallbackResult>('account://callback', event => callback(event.payload));
}
