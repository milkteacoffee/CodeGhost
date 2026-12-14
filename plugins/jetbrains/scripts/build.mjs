import { createHash } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, createZip, verifyZip } from '../../../app/scripts/portable-complete-package.mjs';
import { inventory } from '../../../app/scripts/portable-runtimes.mjs';
import { buildWebview } from './build-webview.mjs';

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = resolve(plugin, '../..');
const flags = new Map();
for (let cursor = 2; cursor < process.argv.length; cursor += 2) {
  const flag = process.argv[cursor];
  const value = process.argv[cursor + 1];
  if (!['--idea-home', '--out'].includes(flag) || !value || flags.has(flag)) {
    throw new Error('用法：node scripts/build.mjs --idea-home <IDEA SDK> [--out <全新输出目录>]');
  }
  flags.set(flag, value);
}
if (!flags.get('--idea-home')) { throw new Error('必须显式指定本地 IDEA SDK，不会自动安装或下载 IDE'); }
const idea = resolve(flags.get('--idea-home'));
const output = resolve(flags.get('--out') ?? join(repository, '.dgb-local', 'idea-plugin-' + Date.now()));
await mkdir(output, { recursive: false });
const classes = join(output, 'classes');
const testClasses = join(output, 'test-classes');
await mkdir(classes);
await mkdir(testClasses);
const suffix = process.platform === 'win32' ? '.exe' : '';
const java = join(idea, 'jbr', 'bin', 'java' + suffix);
const javac = join(idea, 'jbr', 'bin', 'javac' + suffix);

async function files(directory, ending) {
  const entries = await readdir(directory, { withFileTypes: true });
  const found = await Promise.all(entries.filter(entry => !entry.isSymbolicLink()).map(entry => {
    const item = join(directory, entry.name);
    return entry.isDirectory() ? files(item, ending) : entry.name.endsWith(ending) ? [item] : [];
  }));
  return found.flat().sort();
}
function run(command, args, timeout = 120000) {
  const result = spawnSync(command, args, { cwd: plugin, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error('构建或验证失败：' + (result.error?.message ?? result.stdout + result.stderr));
  }
  if (result.stdout.trim()) { console.log(result.stdout.trim()); }
  if (result.stderr.trim()) { console.error(result.stderr.trim()); }
  return result.stdout;
}
const compileModules = new Set(['annotations.jar', 'app.jar', 'app-backend.jar', 'lib.jar',
  'util.jar', 'util-8.jar', 'util_rt.jar', 'intellij.libraries.gson.jar', 'intellij.libraries.kotlinx.collections.immutable.jar',
  ...['core', 'core.ui', 'ide', 'ide.core', 'ide.core.plugins', 'ide.impl', 'lang', 'projectModel',
    'util.ui', 'util.ex', 'icons.impl.intellij', 'editor', 'editor.ui', 'editor.ex', 'analysis',
    'configurationStore.impl', 'diff', 'diff.impl', 'usageView'].map(name => 'intellij.platform.' + name + '.jar')]);
const sdkJars = (await files(join(idea, 'lib'), '.jar')).filter(file => compileModules.has(basename(file))
  || /kotlin.*(stdlib|coroutines)/.test(basename(file)));
sdkJars.push(...(await files(join(idea, 'plugins/jcef-plugin/lib'), '.jar')));
const classpath = sdkJars.join(delimiter);
const sourceFiles = await files(join(plugin, 'src/main/java'), '.java');
const tests = await files(join(plugin, 'src/test/java'), '.java');
function argument(value) { return '"' + value.replaceAll('\\', '/').replaceAll('"', '\\"') + '"'; }
async function compile(name, sources, destination, dependencies) {
  const args = ['--release', '21', '-encoding', 'UTF-8', '-classpath', dependencies, '-d', destination, ...sources];
  const argumentFile = join(output, name + '.args');
  await writeFile(argumentFile, args.map(argument).join('\n'), 'utf8');
  run(javac, ['-J-Duser.language=en', '@' + argumentFile]);
}
await compile('main', sourceFiles, classes, classpath);
await compile('tests', tests, testClasses, classes + delimiter + classpath);
const testClasspath = [testClasses, classes, ...sdkJars.filter(file => basename(file).includes('gson'))].join(delimiter);
const testOutput = run(java, ['-Djava.awt.headless=true', '-cp', testClasspath,
  'cn.modelghost.codeghost.BridgeRegression'], 90000);
const uiOutput = run(java, ['-Djava.awt.headless=true', '-Dcodeghost.ui.evidence=' + join(output, 'ui'),
  '-cp', testClasspath, 'cn.modelghost.codeghost.UiRegression'], 30000);
const attachmentOutput = run(java, ['-Djava.awt.headless=true', '-cp', testClasspath,
  'cn.modelghost.codeghost.WorkbenchRegression'], 30000);
const distribution = join(output, 'distribution', 'CodeGhost', 'lib');
await mkdir(distribution, { recursive: true });
const pluginJar = join(distribution, 'codeghost-agent.jar');
await copyTree(join(plugin, 'src/main/resources'), classes);
const webview = await buildWebview(join(classes, 'web'));
const jarFiles = await inventory(classes);
await createZip(classes, pluginJar, jarFiles, 5 * 1024 * 1024);
verifyZip(await readFile(pluginJar), jarFiles);
const descriptor = await readFile(join(plugin, 'src/main/resources/META-INF/plugin.xml'), 'utf8');
const version = descriptor.match(/<version>([^<]+)<\/version>/)?.[1];
if (!version) { throw new Error('插件版本缺失'); }
const archive = join(output, 'CodeGhost-IDEA-' + version + '.zip');
const archiveFiles = await inventory(join(output, 'distribution'));
await createZip(join(output, 'distribution'), archive, archiveFiles, 5 * 1024 * 1024);
verifyZip(await readFile(archive), archiveFiles);
const data = await readFile(archive);
const sourceHashes = Object.fromEntries(await Promise.all([...sourceFiles, ...tests,
  ...await files(join(repository, 'app/src'), '.ts'), ...await files(join(repository, 'app/src'), '.tsx'),
  ...await files(join(repository, 'app/src'), '.css'), join(plugin, 'scripts/build-webview.mjs'),
  join(repository, 'app/package-lock.json'),
  ...await files(join(plugin, 'src/main/resources'), '.xml'), ...await files(join(plugin, 'src/main/resources'), '.svg')]
  .map(async file => [file.slice(repository.length + 1).replaceAll('\\', '/'),
    createHash('sha256').update(await readFile(file)).digest('hex')])));
const report = { version, archive, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'),
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim(),
  dirty: Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: repository, encoding: 'utf8' }).trim()),
  sdk: JSON.parse(await readFile(join(idea, 'product-info.json'), 'utf8')).buildNumber,
  javaRelease: 21, sourceHashes, testOutput, uiOutput, attachmentOutput, webview, ideUiAcceptance: 'not_run', realProviderAcceptance: 'not_run' };
await writeFile(join(output, 'build-result.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ archive, bytes: report.bytes, sha256: report.sha256, sdk: report.sdk }));
