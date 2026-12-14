import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function portableBuildChecks({ appRoot, directory, npmCli, singleFile }) {
  const checks = [
    { name: 'publish-safety', command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', join(appRoot, 'scripts/publish-portable.test.ps1')] },
    { name: 'portable-safety', command: process.execPath,
      args: [npmCli, '--offline', '--prefix', appRoot, 'run', 'test:portable-safety'] },
  ];
  if (singleFile) {
    const environment = { ...process.env, RUSTFLAGS: '-C target-feature=+crt-static', RUST_TEST_THREADS: '1' };
    for (const name of ['CODEGHOST_SFX_ARCHIVE', 'CODEGHOST_SFX_MANIFEST', 'CODEGHOST_SFX_ICON']) {
      delete environment[name];
    }
    checks.push({ name: 'launcher-safety', command: 'cargo', args: ['test', '--offline', '--locked',
      '--manifest-path', join(appRoot, 'portable-launcher/Cargo.toml'),
      '--target-dir', join(directory, 'launcher-target')], environment });
  }
  return checks;
}

export function runBuildCheck(check) {
  return new Promise((accept, reject) => {
    const child = spawn(check.command, check.args, {
      windowsHide: true, stdio: 'inherit', env: check.environment ?? process.env,
    });
    child.once('error', reject);
    child.once('close', (status, signal) => {
      if (status !== 0) {
        reject(new Error(`${check.name} failed: exit=${status}, signal=${signal}`));
        return;
      }
      accept();
    });
  });
}

/** 安全门依次执行，避免文件扫描争用触发启动器毫秒级计时测试；失败仍立即阻止接受候选。 */
export async function verifyPortableBuildChecks(options, execute = runBuildCheck) {
  const results = [];
  for (const check of portableBuildChecks(options)) {
    const started = performance.now();
    await execute(check);
    results.push({ name: check.name, status: 'passed', elapsedMs: Math.round(performance.now() - started) });
  }
  return { status: 'passed', results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [appRoot, directory, npmCli, format, ...extra] = process.argv.slice(2);
  try {
    if (!appRoot || !directory || !npmCli || !['zip', 'single-exe'].includes(format) || extra.length) {
      throw new Error('Build checks require the snapshot, isolated directory, npm entry and artifact format');
    }
    console.log(JSON.stringify(await verifyPortableBuildChecks({
      appRoot, directory, npmCli, singleFile: format === 'single-exe',
    })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
