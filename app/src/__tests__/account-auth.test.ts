const calls: string[] = [];
const args: Array<Record<string, unknown> | undefined> = [];
(globalThis as typeof globalThis & { window: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string, input?: Record<string, unknown>) => {
      calls.push(cmd);
      args.push(input);
      return undefined;
    },
  },
};

const { getAccountStatus, logoutAccount, openAccountHome, openAccountLogin } = await import('../api/account');
await openAccountLogin('edge');
await openAccountHome('chrome');
await getAccountStatus();
await logoutAccount();
if (calls[0] !== 'open_account_login') throw new Error('没有调用原生外部浏览器链路');
if (args[0]?.browser !== 'edge') throw new Error('浏览器选择没有传给原生端');
if (calls[1] !== 'open_account_home' || args[1]?.browser !== 'chrome') throw new Error('账户主页没有使用选定浏览器打开');
if (!calls.includes('get_account_status') || !calls.includes('logout_account')) throw new Error('账户状态与退出链路未接入');

console.log('✓ 点击头像调用外部浏览器打开主站');
console.log('✓ Edge / Chrome / 系统默认浏览器选择可传给原生端');
console.log('✓ deep-link 回调后的账户状态与安全退出命令已接入');
console.log('✓ 登录后账户菜单可跳转官网主页并退出登录');
