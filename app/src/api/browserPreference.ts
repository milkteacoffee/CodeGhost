import { persistentStorage } from './persistentKv';
export type LoginBrowser = 'default' | 'edge' | 'chrome';

const LOGIN_BROWSER_KEY = 'codeghost.loginBrowser';

export function getLoginBrowser(): LoginBrowser {
  const value = persistentStorage.getItem(LOGIN_BROWSER_KEY);
  return value === 'edge' || value === 'chrome' ? value : 'default';
}

export function setLoginBrowser(value: LoginBrowser): void {
  persistentStorage.setItem(LOGIN_BROWSER_KEY, value);
}

export const LOGIN_BROWSER_LABEL: Record<LoginBrowser, string> = {
  default: '系统默认浏览器',
  edge: 'Microsoft Edge',
  chrome: 'Google Chrome',
};

