import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildMacosPreview, macosBuildEnvironment, macosTarget, verifyMachO } from './build-macos-preview.mjs';
import { getPortableBuildSourceState } from './portable-build-source.mjs';
import { checkMacosStartup } from './macos-startup-check.mjs';

const repository = resolve(import.meta.dirname, '../..');

export function macosArtifactManifest(report, artifacts) {
  if (report.buildProfile !== 'release' || report.debugAssertions !== false || report.status !== 'developer_preview_only' || !/^\d+\.\d+\.\d+\.\d+$/.test(report.version)
    || !/^[a-f0-9]{40}$/.test(report.sourceCommit) || !/^[a-f0-9]{64}$/i.test(report.sourceSha256)
    || report.target !== macosTarget('darwin', report.architecture)) throw new Error('Mac候选来源或架构无效');
  if (!Array.isArray(artifacts) || artifacts.length !== 2 || new Set(artifacts.map(file => file.kind)).size !== 2
    || artifacts.some(file => !['zip', 'dmg'].includes(file.kind) || !/^[A-Za-z0-9.-]+$/.test(file.name)
      || !file.name.endsWith('.' + file.kind) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0
      || !/^[a-f0-9]{64}$/.test(file.sha256))) throw new Error('Mac分发文件清单无效');
  return { schemaVersion: 1, product: 'codeghost', version: report.version, channel: 'preview', platform: 'macos',
    architecture: report.architecture, target: report.target, sourceCommit: report.sourceCommit, sourceSha256: report.sourceSha256,
    buildProfile: 'release', debugAssertions: false, sourceMaps: false,
    signed: false, adHocSigned: true, notarized: false, nativeAcceptance: 'not_run', publicDeployment: false,
    runtime: 'system-node-npm-required', limitations: report.limitations, artifacts };
}

async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

export async function packageMacosPreview() {
  macosTarget();
  const report = await buildMacosPreview();
  const run = (program, args) => execFileSync(program, args, { env: macosBuildEnvironment(), stdio: 'inherit', timeout: 240_000 });
  const executable = join(report.application, 'Contents/MacOS/codeghost');
  verifyMachO(await readFile(executable), report.architecture);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', report.application]);
  const output = join(repository, '.dgb-local/macos-cloud-artifacts'); await mkdir(output);
  await checkMacosStartup(report.application, output);
  const prefix = `CodeGhost-${report.version}-macOS-${report.architecture}-preview`;
  const zip = join(output, prefix + '.zip');
  run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', report.application, zip]);
  const stage = join(dirname(report.application), 'distribution'); await mkdir(stage);
  run('/usr/bin/ditto', [report.application, join(stage, 'CodeGhost.app')]);
  if (await hashFile(join(stage, 'CodeGhost.app/Contents/MacOS/codeghost')) !== report.executableSha256) throw new Error('Mac封装时主程序发生变化');
  await symlink('/Applications', join(stage, 'Applications'));
  const dmg = join(output, prefix + '.dmg');
  run('/usr/bin/hdiutil', ['create', '-volname', 'CodeGhost Preview', '-srcfolder', stage, '-format', 'UDZO', dmg]);
  run('/usr/bin/hdiutil', ['verify', dmg]);
  const source = await getPortableBuildSourceState(repository, join(repository, 'app'));
  if (source.commit !== report.sourceCommit || source.sha256 !== report.sourceSha256) throw new Error('Mac封装期间源码身份改变');
  const artifacts = await Promise.all([['zip', zip], ['dmg', dmg]].map(async ([kind, filename]) => ({ kind, name: basename(filename), bytes: (await stat(filename)).size, sha256: await hashFile(filename) })));
  const manifest = macosArtifactManifest(report, artifacts);
  await writeFile(join(output, 'macos-preview.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
  await writeFile(join(output, 'SHA256SUMS'), artifacts.map(file => `${file.sha256}  ${file.name}`).join('\n') + '\n', { flag: 'wx' });
  await writeFile(join(output, '测试说明.txt'), 'CodeGhost macOS 用户测试版\n未进行Developer ID签名、公证和真实Mac验收，不是稳定版。\nZIP解压后运行CodeGhost.app；DMG打开后将App拖入Applications。\n当前项目命令依赖系统Node/npm；内置网页视图与Windows自动更新尚未移植。\n请在授权的测试项目中验证，保留原Windows安装及数据备份。\n', { flag: 'wx' });
  console.log(JSON.stringify(manifest, null, 2));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  packageMacosPreview().catch(error => { console.error(error.message); process.exitCode = 1; });
}
