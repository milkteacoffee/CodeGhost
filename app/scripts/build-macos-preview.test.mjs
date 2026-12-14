import assert from 'node:assert/strict';
import { MACOS_PREVIEW_IDENTIFIER } from './build-macos-preview.mjs';
import { validateMacosStartupOutput } from './macos-startup-check.mjs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { macosTarget, verifyMachO, macosBuildEnvironment, macosBundleVersion, MACOS_PREVIEW_LIMITATIONS } from './build-macos-preview.mjs';

test('Mac构建仅接受原生Mac两种架构，不伪装Windows产物', () => {
  assert.equal(macosTarget('darwin', 'arm64'), 'aarch64-apple-darwin');
  assert.equal(macosTarget('darwin', 'x64'), 'x86_64-apple-darwin');
  assert.throws(() => macosTarget('win32', 'x64'), /Mac原生构建机/);
  assert.throws(() => macosTarget('linux', 'arm64'), /Mac原生构建机/);
  assert.throws(() => macosTarget('darwin', 'ia32'), /Intel Mac/);
  assert.ok(MACOS_PREVIEW_LIMITATIONS.some(value => value.includes('不作为正式稳定版')));
  assert.ok(MACOS_PREVIEW_LIMITATIONS.some(value => value.includes('经用户授权')));
});

test('Mac编译只继承工具链环境，不向前端传递账号、模型、签名密钥或注入参数', () => {
  assert.deepEqual(macosBuildEnvironment({ PATH: '/fixture/bin', HOME: '/fixture', CI: 'true', VITE_API_KEY: 'synthetic',
    GITHUB_TOKEN: 'synthetic', APPLE_PASSWORD: 'synthetic', NODE_OPTIONS: '--require synthetic', RUSTC_WRAPPER: 'synthetic', LANG: null }),
  { PATH: '/fixture/bin', HOME: '/fixture', CI: 'true' });
  assert.deepEqual(macosBuildEnvironment({}), {});
});

test('真实候选必须校验Mach-O及准确架构，拒绝EXE、截断和错误架构', () => {
  const bytes = Buffer.alloc(32); bytes.writeUInt32LE(0xfeedfacf); bytes.writeUInt32LE(0x0100000c, 4);
  assert.equal(verifyMachO(bytes, 'arm64'), true);
  assert.throws(() => verifyMachO(bytes, 'x64'), /Mach-O/);
  assert.throws(() => verifyMachO(bytes.subarray(0, 8), 'arm64'), /Mach-O/);
  bytes.writeUInt32LE(0x01000007, 4); assert.equal(verifyMachO(bytes, 'x64'), true);
  bytes.writeUInt32LE(0x00005a4d); assert.throws(() => verifyMachO(bytes, 'x64'), /Mach-O/);
  assert.throws(() => verifyMachO(bytes, 'unknown'), /Mach-O/);
});

test('Mac配置不继承Windows浏览器参数，品牌与桌面初始窗口完整', async () => {
  const config = JSON.parse(await readFile(new URL('../src-tauri/tauri.macos.conf.json', import.meta.url), 'utf8'));
  assert.equal(config.app.windows[0].additionalBrowserArgs, undefined);
  assert.equal(config.app.windows[0].fullscreen, false);
  assert.equal(config.app.windows[0].maximized, false);
  assert.deepEqual(config.bundle.targets, ['app']);
  assert.ok(config.bundle.icon.includes('icons/icon.icns'));
  assert.equal(config.bundle.macOS.signingIdentity, '-');
});

test('四段产品版本明确映射为Mac合法三段版本，不使用不支持的四段原生版本', () => {
  assert.equal(macosBundleVersion('0.0.1.16'), '0.1.16');
  for (const invalid of ['0.1.16', 'v0.0.1.16', '1.0.1.16', 'latest']) assert.throws(() => macosBundleVersion(invalid), /版本映射/);
});

test('Mac预览标识与原生启动校验一致，不使用Windows开发标识', async () => {
  const identity = await readFile(new URL('../src-tauri/src/app_identity.rs', import.meta.url), 'utf8');
  assert.ok(identity.includes('pub const MACOS_PREVIEW_IDENTIFIER: &str = "' + MACOS_PREVIEW_IDENTIFIER + '";'));
  assert.match(identity, /#\[cfg\(target_os = "macos"\)\]\s+pub const IDENTIFIER: &str = MACOS_PREVIEW_IDENTIFIER;/);
  assert.ok(identity.includes('"' + MACOS_PREVIEW_IDENTIFIER + '.account"'));
});

test('Mac封装必须完成首启与再启，不能以编译和签名检查代替工作台启动', async () => {
  assert.doesNotThrow(() => validateMacosStartupOutput('CODEGHOST_NATIVE_WORKBENCH_READY\n'));
  for (const output of ['', 'codesign verified', 'main window not found']) assert.throws(() => validateMacosStartupOutput(output), /工作台/);
  const packager = await readFile(new URL('./package-macos-preview.mjs', import.meta.url), 'utf8');
  assert.ok(packager.indexOf('await checkMacosStartup(report.application, output)') < packager.indexOf("const prefix ="));
  const check = await readFile(new URL('./macos-startup-check.mjs', import.meta.url), 'utf8');
  assert.ok(check.includes("['first-launch', 'relaunch']"));
  assert.ok(check.includes("HOME: profile"));
});

test('Mac隔离构建同时提供新生成的PNG和ICNS，不回退到被排除的旧图标', async () => {
  const source = await readFile(new URL('./build-macos-preview.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes("icon: [join(icons, 'icon.png'), join(icons, 'icon.icns')]"));
  const companion = await readFile(new URL('../src-tauri/src/desktop_companion.rs', import.meta.url), 'utf8');
  assert.match(companion, /#\[cfg\(not\(target_os = "macos"\)\)\]\s+let pet = pet\.transparent\(true\)/);
  assert.match(companion, /#\[cfg\(target_os = "macos"\)\]\s+let pet = pet\.background_color/);
  assert.match(companion, /#\[cfg\(windows\)\]\s+let pet = pet\.additional_browser_args/);
  const sandbox = await readFile(new URL('../src-tauri/src/command_sandbox.rs', import.meta.url), 'utf8');
  assert.ok(sandbox.includes('platform::refuse("当前平台未实现命令沙箱".into())'));
});
