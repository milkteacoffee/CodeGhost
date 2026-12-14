import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyRuntimeDirectory } from './portable-runtimes.mjs';

export async function probeRuntimeTools(runtimeRoot, workspace, { spawnImpl = spawnSync } = {}) {
  const root = resolve(runtimeRoot), directory = resolve(workspace);
  if (dirname(root) !== dirname(directory) || root === directory) throw new Error('runtime probe must use a fresh sibling workspace');
  const before = await verifyRuntimeDirectory(root);
  await mkdir(directory);
  await writeFile(join(directory, 'npmrc.user.empty'), '');
  await writeFile(join(directory, 'npmrc.global.empty'), '');
  const node = join(root, 'runtimes/node/node.exe');
  const environment = { SystemRoot: process.env.SystemRoot || 'C:/Windows', WINDIR: process.env.SystemRoot || 'C:/Windows',
    PATH: [join(root, 'runtimes/node'), join(process.env.SystemRoot || 'C:/Windows', 'System32')].join(';'),
    USERPROFILE: directory, HOME: directory, APPDATA: join(directory, 'appdata'), LOCALAPPDATA: join(directory, 'localdata'),
    TEMP: directory, TMP: directory,
    NPM_CONFIG_USERCONFIG: join(directory, 'npmrc.user.empty'), NPM_CONFIG_GLOBALCONFIG: join(directory, 'npmrc.global.empty'),
    NPM_CONFIG_CACHE: join(directory, 'npm-cache'), NPM_CONFIG_OFFLINE: 'true' };
  const results = [];
  const run = (label, program, args, expectedExitCode = 0) => {
    const result = spawnImpl(program, args, { cwd: directory, env: environment, encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024 });
    const record = { label, exitCode: result.status, expectedExitCode, stdout: result.stdout?.trim(), stderr: result.stderr?.trim() };
    results.push(record);
    if (result.error || result.status !== expectedExitCode) throw new Error('bundled runtime probe failed: ' + label + ': ' + result.error?.message + ': ' + result.stderr);
    return result.stdout.trim();
  };
  try {
    const nodeVersion = run('node-version', node, ['--version']);
    const npmVersion = run('npm-version', node, [join(root, 'runtimes/node/node_modules/npm/bin/npm-cli.js'), '--version']);
    run('node-file-roundtrip', node, ['-e', "const fs=require('node:fs');fs.writeFileSync('node-output.txt','actual node output');if(fs.readFileSync('node-output.txt','utf8')!=='actual node output')process.exit(1)"]);
    if (await readFile(join(directory, 'node-output.txt'), 'utf8') !== 'actual node output') throw new Error('node project output mismatch');
    await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, scripts: { verify: 'node -e "require(\'node:fs\').writeFileSync(\'npm-output.txt\',\'actual npm output\')"' } }));
    run('npm-offline-project-script', node, [join(root, 'runtimes/node/node_modules/npm/bin/npm-cli.js'), 'run', 'verify']);
    if (await readFile(join(directory, 'npm-output.txt'), 'utf8') !== 'actual npm output') throw new Error('npm project output mismatch');
    run('npx-version', node, [join(root, 'runtimes/node/node_modules/npm/bin/npx-cli.js'), '--version']);
    if ((await verifyRuntimeDirectory(root)).sha256 !== before.sha256) throw new Error('runtime probe changed the immutable runtime');
    return { status: 'passed', scope: 'offline-runtime-tools-not-desktop', nodeVersion, npmVersion,
      runtimeManifestSha256: before.sha256, results, desktop: 'not_run', crossMachine: 'not_run', releaseAccepted: false };
  } finally {
    await writeFile(join(directory, 'probe-results.json'), JSON.stringify({ releaseAccepted: false, results }, null, 2) + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [root, workspace, ...extra] = process.argv.slice(2);
    if (!workspace || extra.length) throw new Error('usage: runtime-root fresh-probe-workspace');
    process.stdout.write(JSON.stringify(await probeRuntimeTools(root, workspace)) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
