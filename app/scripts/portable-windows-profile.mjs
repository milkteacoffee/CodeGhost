export function portableProfile(name = 'offline') {
  if (name === 'offline') return { name, schemaVersion: 1, webviewMode: 'bundled-fixed', components: ['webview2', 'node'] };
  if (name === 'windows-system') return { name, schemaVersion: 2, webviewMode: 'system-evergreen', components: ['node'] };
  throw new Error('unknown portable Windows profile');
}

export function profileForSchema(schemaVersion) {
  if (schemaVersion === 1) return portableProfile('offline');
  if (schemaVersion === 2) return portableProfile('windows-system');
  throw new Error('invalid runtime manifest schema');
}

export function verifyPortableDescriptor(descriptor, runtime, platform) {
  const profile = profileForSchema(runtime.schemaVersion);
  const validMode = profile.name === 'offline' ? descriptor.complete === true
    : descriptor.portable === true && descriptor.complete === false && descriptor.webviewMode === profile.webviewMode;
  if (descriptor.schemaVersion !== 1 || descriptor.platform !== platform || !validMode
    || descriptor.nativeCliRuntime !== true || descriptor.manifestSha256 !== runtime.sha256 || descriptor.releaseAccepted !== false) {
    throw new Error('executable and complete runtime are from different builds');
  }
}

export function portableInstructions(profile) {
  const common = '适用于 Windows 10 / Windows 11 x64。完整解压本 ZIP 后运行 CodeGhost.exe，不要单独移动 EXE。随包提供 Node.js（含 npm/npx），不需要另装 Node.js，不修改系统 PATH 或注册表，不要求管理员。\n';
  const webview = profile.webviewMode === 'system-evergreen'
    ? '标准免安装包使用本机由微软维护的 Evergreen WebView2 Runtime，不包含大体积 Fixed Version。不是所有 Windows 10/11 设备都有可用运行时：启动前会检测，缺少或版本过旧时明确提示，可改用完整离线免安装包；不会静默安装、下载或启动 Edge 浏览器。\n'
    : '完整离线免安装包随包提供 Fixed Version WebView2，无需另装界面运行组件，也不回退系统 WebView2。\n';
  return common + webview + '模型连接仍需自行配置；第三方项目依赖按授权联网获取。Python、Git 与其他语言工具链不随包，也不是平台启动或 Agent 基础编程的依赖。免安装不代表不依赖界面运行时，离线包不代表远端模型或 npm 项目依赖可以离线使用。\n';
}
