import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { portableBuildChecks, runBuildCheck, verifyPortableBuildChecks } from './portable-build-checks.mjs';

const options = {
  appRoot: resolve('fixture with spaces/app'), directory: resolve('fixture with spaces'),
  npmCli: resolve('fixture with spaces/npm-cli.js'), singleFile: true,
};

test('same-build checks retain publishing, portable and native safeguards without shell interpolation', () => {
  const checks = portableBuildChecks(options);
  assert.deepEqual(checks.map(check => check.name), ['publish-safety', 'portable-safety', 'launcher-safety']);
  assert.equal(checks[1].command, process.execPath);
  assert.deepEqual(checks[1].args, [options.npmCli, '--offline', '--prefix', options.appRoot,
    'run', 'test:portable-safety']);
  assert.deepEqual(checks[2].args, ['test', '--offline', '--locked', '--manifest-path',
    join(options.appRoot, 'portable-launcher/Cargo.toml'), '--target-dir',
    join(options.directory, 'launcher-target')]);
  assert.equal(checks[2].environment.RUSTFLAGS, '-C target-feature=+crt-static');
  assert.equal(checks[2].environment.RUST_TEST_THREADS, '1');
  for (const name of ['CODEGHOST_SFX_ARCHIVE', 'CODEGHOST_SFX_MANIFEST', 'CODEGHOST_SFX_ICON']) {
    assert.equal(Object.hasOwn(checks[2].environment, name), false);
  }
  assert.equal(portableBuildChecks({ ...options, singleFile: false }).length, 2);
});

test('全部安全检查通过才能接受候选，顺序执行中任一失败均立即阻止后续接受', async () => {
  const completed = [];
  const report = await verifyPortableBuildChecks(options, async check => completed.push(check.name));
  assert.equal(report.status, 'passed');
  assert.deepEqual(report.results.map(result => result.name), completed);
  assert.ok(report.results.every(result => result.status === 'passed' && result.elapsedMs >= 0));
  for (const failed of completed) {
    const started = [];
    await assert.rejects(verifyPortableBuildChecks(options, async check => {
      started.push(check.name);
      if (check.name === failed) throw new Error('forced fixture failure');
    }), /forced fixture failure/);
    assert.deepEqual(started, completed.slice(0, completed.indexOf(failed) + 1));
  }
});

test('前一项完成前不得启动下一项，启动器计时检查没有并行扫描争用', async () => {
  const started = [], release = [];
  const run = verifyPortableBuildChecks(options, check => new Promise(resolve => {
    started.push(check.name); release.push(resolve);
  }));
  assert.deepEqual(started, ['publish-safety']);
  release[0](); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ['publish-safety', 'portable-safety']);
  release[1](); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ['publish-safety', 'portable-safety', 'launcher-safety']);
  release[2](); const result = await run;
  assert.equal(result.status, 'passed'); assert.equal(result.results.length, 3);
});

test('native process runner rejects spawn errors, unsuccessful exit and cancellation', async () => {
  await runBuildCheck({ name: 'success-fixture', command: process.execPath, args: ['-e', 'process.exit(0)'] });
  await runBuildCheck({ name: 'environment-fixture', command: process.execPath,
    args: ['-e', 'process.exit(process.env.CODEGHOST_CHECK_FIXTURE === "isolated" ? 0 : 1)'],
    environment: { ...process.env, CODEGHOST_CHECK_FIXTURE: 'isolated' } });
  await assert.rejects(runBuildCheck({ name: 'exit-fixture', command: process.execPath,
    args: ['-e', 'process.exit(7)'] }), /exit-fixture failed: exit=7/);
  await assert.rejects(runBuildCheck({ name: 'cancel-fixture', command: process.execPath,
    args: ['-e', 'process.kill(process.pid, "SIGTERM")'] }), /cancel-fixture failed/);
  await assert.rejects(runBuildCheck({ name: 'missing-fixture', command: 'codeghost-missing-build-fixture',
    args: [] }), /ENOENT/);
});

test('checks CLI rejects malformed input and reports synthetic isolated success and failure', async () => {
  const script = resolve('scripts/portable-build-checks.mjs');
  for (const args of [[], ['a', 'b', 'c', 'unknown'], ['a', 'b', 'c', 'zip', 'unexpected']]) {
    const invalid = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Build checks require/);
  }
  const evidence = resolve('../.dgb-local/release-pipeline-20261107/unit-fixtures');
  await mkdir(evidence, { recursive: true });
  const parent = await realpath(evidence);
  const root = await mkdtemp(join(parent, 'checks-'));
  try {
    const appRoot = join(root, 'app with spaces');
    await mkdir(join(appRoot, 'scripts'), { recursive: true });
    await writeFile(join(appRoot, 'scripts/publish-portable.test.ps1'), 'exit 0\n');
    const npmCli = join(root, 'synthetic-npm.js');
    await writeFile(npmCli, 'process.exit(0)\n');
    const args = [script, appRoot, root, npmCli, 'zip'];
    const success = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
    assert.equal(success.status, 0, success.stderr);
    assert.equal(JSON.parse(success.stdout).results.length, 2);
    await writeFile(npmCli, 'process.exit(8)\n');
    const failed = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /portable-safety failed: exit=8/);
  } finally {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  }
});

test('main build waits for all same-build safeguards before publishing a candidate and preserves standalone checks', async () => {
  const main = await readFile(resolve('package-portable.ps1'), 'utf8');
  const standalone = await readFile(resolve('package-single-file.ps1'), 'utf8');
  const wait = main.indexOf('$taskBuildChecksProcess.WaitForExit()');
  const refusal = main.indexOf("throw 'Portable source, runtime or native launcher safety checks failed'");
  const candidate = main.indexOf("$taskBuildInfo.status = 'candidate-built'");
  assert.ok(wait > 0 && refusal > wait && candidate > refusal);
  const compilation = main.indexOf("tauri.cmd') @taskBuildArgs");
  assert.ok(compilation > refusal, 'timing-sensitive native checks finish before resource-heavy compilation');
  assert.match(main, /-PassThru -WindowStyle Hidden/);
  assert.match(main, /taskkill\.exe \/PID \$taskBuildChecksProcess\.Id \/T \/F/);
  assert.doesNotMatch(main, /powershell\.exe @\$taskSingleArguments/);
  assert.match(main, /\$env:CARGO_TARGET_DIR = Join-Path \$taskCandidateDirectory 'launcher-target'/);
  assert.match(main, /\$taskSingleAssembly finish[\s\S]*?\$taskSourceCommit \$taskSourceSha256 \$taskSourceFiles/);
  for (const content of ['snapshot', ' ci ', 'run test:portable-safety', 'cargo test --offline --locked',
    'cargo build --offline --locked --release']) {
    assert.ok(standalone.includes(content), content);
  }
});

test('isolated release builds pass a validated concurrency limit instead of an ambient Cargo override', async () => {
  const main = await readFile(resolve('package-portable.ps1'), 'utf8');
  assert.match(main, /\[ValidateRange\(1, 16\)\]\s+\[int\]\$BuildJobs = 4/);
  assert.match(main, /\$taskBuildArgs \+= @\('--jobs', \[string\]\$BuildJobs\)/);
  assert.match(main, /cargo build --offline --locked --release --jobs \$BuildJobs/);
  const parameters = main.slice(0, main.indexOf("$ErrorActionPreference"));
  const args = main.slice(main.indexOf("  $taskBuildArgs ="),
    main.indexOf("    & (Join-Path $taskCandidateAppRoot 'node_modules\\.bin\\tauri.cmd')"));
  assert.ok(args.includes("'--jobs'"));
  for (const jobs of ['1', '4', '16', '0', '17', '4;exit 0']) {
    const probe = [parameters, "$taskCandidate = @{ config = 'isolated-config.json' }", args,
      '$taskBuildArgs | ConvertTo-Json -Compress'].join('\n');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-Command',
      '& { ' + probe + " } -BuildJobs '" + jobs + "'"],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    if (['1', '4', '16'].includes(jobs)) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), ['build', '--no-bundle', '--config', 'isolated-config.json',
        '--features', 'native-cli-runtime', '--', '--timings', '--offline', '--locked', '--jobs', jobs]);
    } else {
      assert.notEqual(result.status, 0, 'invalid concurrency must fail before compilation');
    }
  }
});

test('actual Windows background gate returns asynchronously, refuses a failed check and stops on early cancellation', async () => {
  const main = await readFile(resolve('package-portable.ps1'), 'utf8');
  const start = main.slice(main.indexOf('  $taskNpmCli ='), main.indexOf('$taskBuildChecksProcess.WaitForExit()'));
  const wait = main.slice(main.indexOf('$taskBuildChecksProcess.WaitForExit()'),
    main.indexOf('  $taskRuntimeRoot ='));
  const stop = main.slice(main.indexOf('  if ($taskBuildChecksProcess -and'),
    main.indexOf('  Restore-SensitiveBuildEnvironment $taskSavedSensitiveEnvironment'));
  assert.ok(start.length > 0 && wait.length > 0 && stop.length > 0);
  const evidence = resolve('../.dgb-local/release-pipeline-20261107/unit-fixtures');
  await mkdir(evidence, { recursive: true });
  const parent = await realpath(evidence);
  const root = await mkdtemp(join(parent, 'background-'));
  try {
    const appRoot = join(root, 'snapshot with spaces');
    await mkdir(join(appRoot, 'scripts'), { recursive: true });
    await writeFile(join(appRoot, 'scripts/portable-build-checks.mjs'),
      await readFile(resolve('scripts/portable-build-checks.mjs')));
    await writeFile(join(appRoot, 'scripts/portable-build-work.mjs'),
      await readFile(resolve('scripts/portable-build-work.mjs')));
    await writeFile(join(appRoot, 'scripts/publish-portable.test.ps1'), 'exit 0\n');
    const probe = join(root, 'background-probe.ps1');
    await writeFile(probe, `param([string]$taskCandidateDirectory,[string]$taskCandidateAppRoot,[string]$Action)
$ErrorActionPreference = 'Stop'
$taskSingleFile = $false
$taskBuildChecksProcess = $null
$env:NPM_CONFIG_USERCONFIG = Join-Path $taskCandidateDirectory 'user.empty'
$env:NPM_CONFIG_GLOBALCONFIG = Join-Path $taskCandidateDirectory 'global.empty'
[IO.File]::WriteAllText($env:NPM_CONFIG_USERCONFIG, '')
[IO.File]::WriteAllText($env:NPM_CONFIG_GLOBALCONFIG, '')
try {
${start}
  if ($taskBuildChecksProcess.HasExited) { throw 'Expected an asynchronous worker' }
  if ($Action -eq 'cancel') { throw 'fixture early cancellation' }
${wait}
  Write-Output 'ASYNCHRONOUS_GATE_PASSED'
} finally {
${stop}
  if ($taskBuildChecksProcess) {
    $taskBuildChecksProcess.WaitForExit()
    if (-not $taskBuildChecksProcess.HasExited) { throw 'Owned worker is still active' }
  }
}
`);
    for (const action of ['success', 'failure', 'cancel']) {
      await writeFile(join(appRoot, 'package.json'), JSON.stringify({ private: true,
        scripts: { 'test:portable-safety': 'node -e "process.exit(' + (action === 'failure' ? '9' : '0') + ')"' } }));
      const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        probe, root, appRoot, action], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      if (action === 'success') {
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(result.stdout, /ASYNCHRONOUS_GATE_PASSED/);
      } else {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, action === 'cancel' ? /fixture early cancellation/ : /safety checks failed/);
      }
    }
  } finally {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  }
});
