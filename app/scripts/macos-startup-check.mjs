import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macosBuildEnvironment } from './build-macos-preview.mjs';

export function validateMacosStartupOutput(output) {
  if (!output.includes('CODEGHOST_NATIVE_WORKBENCH_READY')) throw new Error('Mac主窗口和真实工作台未完成启动检查');
}

export async function checkMacosStartup(application, outputDirectory) {
  if (process.platform !== 'darwin') throw new Error('Mac启动检查只能在原生Mac运行');
  const profile = await mkdtemp(join(tmpdir(), 'codeghost-native-startup-'));
  const environment = { ...macosBuildEnvironment(), HOME: profile, XDG_CONFIG_HOME: join(profile, 'config'), XDG_DATA_HOME: join(profile, 'data') };
  await mkdir(environment.XDG_CONFIG_HOME); await mkdir(environment.XDG_DATA_HOME);
  const runs = [];
  for (const kind of ['first-launch', 'relaunch']) {
    const started = Date.now();
    const output = execFileSync(join(application, 'Contents/MacOS/codeghost'), ['--desktop-startup-check'], {
      env: environment, encoding: 'utf8', timeout: 50_000, killSignal: 'SIGKILL', maxBuffer: 2_000_000,
    });
    validateMacosStartupOutput(output);
    runs.push({ kind, status: 'passed', elapsedMs: Date.now() - started });
  }
  const report = { status: 'passed', scope: 'native-main-window-react-workbench-and-ipc', runs, userMachineAcceptance: 'not_run' };
  await writeFile(join(outputDirectory, 'macos-startup-check.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  return report;
}
