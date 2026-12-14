import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPortableBuildCandidate, createPortableBuildSnapshot, getPortableBuildSourceState, verifyPortableBuildConfiguration, verifyPortableBuildSnapshot } from './portable-build-source.mjs';
import { checkMacosCloudRequest } from './macos-cloud-policy.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(appRoot, '..');
const LIMIT_MS = 1_800_000;
export const MACOS_PREVIEW_LIMITATIONS = [
  '开发预览，不是已验收的Mac发行版；只在原生Mac构建，不做Windows交叉打包',
  '当前依赖Mac上已安装的Node/npm；不包含Windows运行时',
  'Mac命令沙箱、内置网页视图、后台进程生命周期和自动更新仍需原生实现与验收',
  'Mac桌面精灵暂使用不透明窗口，不启用需要私有API的透明桌面窗口',
  '仅供用户测试；无Developer ID签名、公证和真机签收，不作为正式稳定版',
  '经用户授权可封装ZIP/DMG测试候选，仍须独立核对来源与散列才能发布官网',
];
export const MACOS_PREVIEW_IDENTIFIER = 'cn.modelghost.codeghost.preview';

export function macosBuildEnvironment(input = process.env) {
  const allowed = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'CARGO_HOME', 'RUSTUP_HOME', 'RUSTUP_TOOLCHAIN', 'SDKROOT', 'DEVELOPER_DIR', 'MACOSX_DEPLOYMENT_TARGET', 'CI'];
  return Object.fromEntries(allowed.filter(key => typeof input[key] === 'string').map(key => [key, input[key]]));
}

export function macosBundleVersion(version) {
  if (!/^0\.\d+\.\d+\.\d+$/.test(version)) throw new Error('Mac测试版本需要显式的四段版本映射');
  return version.split('.').slice(1).join('.');
}

export function macosTarget(platform = process.platform, architecture = process.arch) {
  if (platform !== 'darwin') throw new Error('macOS预览必须在Mac原生构建机上构建；当前不会生成伪Mac包');
  if (!['arm64', 'x64'].includes(architecture)) throw new Error('仅支持Apple Silicon或Intel Mac');
  return architecture === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
}

export function verifyMachO(bytes, architecture) {
  const expected = architecture === 'arm64' ? 0x0100000c : architecture === 'x64' ? 0x01000007 : 0;
  if (!expected || bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== expected) {
    throw new Error('Mac主程序不是与当前架构一致的64位Mach-O文件');
  }
  return true;
}

async function run(program, args, cwd, environment, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('Mac预览构建超过总时限');
  await new Promise((resolveRun, rejectRun) => {
    const child = spawn(program, args, { cwd, env: environment, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    const timer = setTimeout(() => {
      if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') rejectRun(error); } }
    }, remaining);
    child.once('error', error => { clearTimeout(timer); rejectRun(error); });
    child.once('exit', (code, signal) => { clearTimeout(timer); code === 0 ? resolveRun() : rejectRun(new Error('构建步骤失败：' + program + '，退出码 ' + code + '，信号 ' + signal)); });
  });
}

export async function buildMacosPreview() {
  const target = macosTarget();
  if (process.env.GITHUB_ACTIONS === 'true') await checkMacosCloudRequest(repositoryRoot);
  const deadline = Date.now() + LIMIT_MS;
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('构建需要Node.js 22或更高版本');
  verifyPortableBuildConfiguration(appRoot, repositoryRoot);
  const git = args => execFileSync('git', ['-C', repositoryRoot, ...args], { encoding: 'utf8', timeout: 10_000 }).trim();
  if (git(['branch', '--show-current']) !== 'main' || git(['status', '--porcelain', '--untracked-files=all'])) throw new Error('Mac候选必须来自干净main，禁止混入本机修改');
  if (git(['rev-parse', 'HEAD']) !== git(['rev-parse', '@{upstream}'])) throw new Error('Mac候选源码尚未推送');
  execFileSync('xcrun', ['--find', 'clang'], { stdio: 'ignore', timeout: 10_000 });
  execFileSync('cargo', ['--version'], { stdio: 'ignore', timeout: 10_000 });
  const candidate = await createPortableBuildCandidate(repositoryRoot);
  const source = await getPortableBuildSourceState(repositoryRoot, appRoot);
  const copied = await createPortableBuildSnapshot(appRoot, candidate.sourceDirectory);
  if (source.sha256 !== copied.sha256 || source.files !== copied.files) throw new Error('Mac源码快照不一致');
  const isolatedApp = join(candidate.sourceDirectory, 'app');
  await symlink(await realpath(join(appRoot, 'node_modules')), join(isolatedApp, 'node_modules'), 'dir');
  const frontend = join(candidate.directory, 'frontend');
  await mkdir(frontend);
  const history = join(candidate.directory, 'versionHistory.generated.ts');
  const environment = { ...macosBuildEnvironment(), CODEGHOST_PORTABLE_BUILD_CONTEXT: '1', CODEGHOST_PORTABLE_FRONTEND_DIST: frontend,
    CODEGHOST_PORTABLE_REPOSITORY_ROOT: repositoryRoot, CODEGHOST_VERSION_HISTORY_PATH: history, CARGO_TARGET_DIR: join(candidate.directory, 'target') };
  await run(process.execPath, ['scripts/generate-version-history.mjs', '--output', history], isolatedApp, environment, deadline);
  const metadata = await readFile(history, 'utf8');
  const version = metadata.match(/"version": "v(\d+\.\d+\.\d+\.\d+)"/)?.[1];
  if (!version) throw new Error('无法从已推送源码生成Mac测试版本');
  const typeRoot = join(isolatedApp, '.mac-build'); await mkdir(typeRoot);
  for (const kind of ['app', 'node']) {
    const typeConfig = join(typeRoot, `tsconfig.${kind}.json`);
    await writeFile(typeConfig, JSON.stringify({ extends: join(isolatedApp, `tsconfig.${kind}.json`), compilerOptions: {
      tsBuildInfoFile: join(candidate.directory, `tsconfig.${kind}.tsbuildinfo`),
      ...(kind === 'app' ? { paths: { '@generated/version-history': [history] } } : {}),
    } }), { flag: 'wx' });
    await run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', typeConfig, '--pretty', 'false'], isolatedApp, environment, deadline);
  }
  await run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', frontend], isolatedApp, environment, deadline);
  const icons = join(candidate.directory, 'icons');
  await run(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'icon', 'src-tauri/icons/icon.svg', '--output', icons], isolatedApp, environment, deadline);
  const config = join(candidate.directory, 'macos-candidate.json');
  const bundleVersion = macosBundleVersion(version);
  await writeFile(config, JSON.stringify({ identifier: MACOS_PREVIEW_IDENTIFIER, version: bundleVersion,
    build: { frontendDist: frontend }, bundle: { icon: [join(icons, 'icon.png'), join(icons, 'icon.icns')] } }), { flag: 'wx' });
  await run(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--target', target,
    '--config', 'src-tauri/tauri.macos.conf.json', '--config', config, '--bundles', 'app', '--', '--locked'], isolatedApp, environment, deadline);
  if (!await verifyPortableBuildSnapshot(repositoryRoot, appRoot, isolatedApp, source.commit, source.sha256, source.files)) throw new Error('构建期间源码发生变化，候选不可交付');
  const application = join(candidate.directory, 'target', target, 'release', 'bundle', 'macos', 'CodeGhost.app');
  await access(join(application, 'Contents', 'Info.plist'));
  const executable = await readFile(join(application, 'Contents', 'MacOS', 'codeghost'));
  verifyMachO(executable, process.arch);
  const report = { status: 'developer_preview_only', version, bundleVersion, sourceCommit: source.commit, sourceSha256: source.sha256, sourceFiles: source.files, target, architecture: process.arch,
    application, buildProfile: 'release', debugAssertions: false, executableBytes: executable.length, executableSha256: createHash('sha256').update(executable).digest('hex'),
    limitations: MACOS_PREVIEW_LIMITATIONS, nativeAcceptance: 'not_run', signedRelease: false, publicDeployment: false };
  await writeFile(join(candidate.directory, 'macos-preview.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  if (mode === '--check') {
    let target, reason;
    try { target = macosTarget(); } catch (error) { reason = error.message; }
    console.log(JSON.stringify({ platform: process.platform, target, nativeHostSupported: Boolean(target), releaseReady: false, reason, limitations: MACOS_PREVIEW_LIMITATIONS }, null, 2));
    if (!target) process.exitCode = 2;
  } else if (mode === '--preview' && process.argv.length === 3) {
    buildMacosPreview().catch(error => { console.error(error.message); process.exitCode = 1; });
  } else { console.error('用法：node scripts/build-macos-preview.mjs --check | --preview'); process.exitCode = 2; }
}
