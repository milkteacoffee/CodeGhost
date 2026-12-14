import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { languageCaseReady, languageToolchainCases } from './language-toolchain-cases.mjs';

export function toolchainEnvironment(tools, evidence, language) {
  const systemRoot = process.env.SystemRoot || 'C:/Windows';
  const executables = ['python', 'java', 'javac', 'dotnet', 'cpp', 'go', 'node'].flatMap(name => typeof tools[name] === 'string' ? [dirname(tools[name])] : []);
  return { SystemRoot: systemRoot, WINDIR: systemRoot, COMSPEC: join(systemRoot, 'System32/cmd.exe'),
    TEMP: join(evidence, 'temp'), TMP: join(evidence, 'temp'),
    USERPROFILE: join(evidence, 'home'), HOME: join(evidence, 'home'),
    APPDATA: join(evidence, 'home/AppData/Roaming'), LOCALAPPDATA: join(evidence, 'home/AppData/Local'),
    ProgramFiles: join(evidence, 'machine/ProgramFiles'), 'ProgramFiles(x86)': join(evidence, 'machine/ProgramFilesX86'),
    ProgramData: join(evidence, 'machine/ProgramData'), ALLUSERSPROFILE: join(evidence, 'machine/ProgramData'),
    PATH: [...executables, join(systemRoot, 'System32'), systemRoot].join(process.platform === 'win32' ? ';' : ':'),
    INCLUDE: tools.cppInclude || '', LIB: tools.cppLib || '',
    DOTNET_ROOT: tools.dotnet ? dirname(tools.dotnet) : '', DOTNET_CLI_HOME: join(evidence, 'dotnet-home'),
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    NUGET_PACKAGES: join(evidence, 'nuget'), NUGET_CERT_REVOCATION_MODE: 'offline',
    GOCACHE: tools.goCache || join(evidence, 'go-cache'), GOPATH: join(evidence, 'go-path'), GOENV: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off',
    ...(language === 'go' && tools.go ? { GOROOT: dirname(dirname(tools.go)) } : {}),
    PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1' };
}

export function runToolchainStage(stage, cwd, env, timeoutMs = 90000) {
  return new Promise(resolveResult => {
    const command = stage.program.startsWith('@workspace/') ? join(cwd, stage.program.slice(11)) : stage.program;
    const startedAt = Date.now();
    let stdout = '', stderr = '', failure, timedOut = false, overflow = false, cleanup, stopping = false;
    const child = spawn(command, stage.args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => {
      if (stopping) return;
      stopping = true;
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn(join(env.SystemRoot, 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', env });
        cleanup = new Promise(done => { killer.once('error', done); killer.once('close', done); });
      } else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', chunk => { if (stdout.length + chunk.length > 4 * 1024 * 1024) { overflow = true; stop(); } else stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { if (stderr.length + chunk.length > 4 * 1024 * 1024) { overflow = true; stop(); } else stderr += chunk; });
    child.once('error', error => { failure = error.message; });
    child.once('close', async (exitCode, signal) => {
      clearTimeout(timer);
      if (cleanup) await cleanup;
      resolveResult({ command, args: stage.args, exitCode, signal, stdout, stderr, error: failure, timedOut, overflow, durationMs: Date.now() - startedAt });
    });
  });
}

export function languageAttemptPassed(entry, attempts) {
  if (attempts.length !== 2) return false;
  const [before, after] = attempts;
  const valid = attempt => attempt.stages.length === entry.stages.length && attempt.stages.every((stage, position) =>
    !stage.error && !stage.timedOut && !stage.overflow && (position === entry.stages.length - 1 || stage.exitCode === 0));
  if (!valid(before) || !valid(after)) return false;
  const failedTest = before.stages.at(-1);
  return Number.isInteger(failedTest.exitCode) && failedTest.exitCode !== 0
    && entry.failure.test(failedTest.stdout + failedTest.stderr) && after.stages.every(stage => stage.exitCode === 0);
}

export async function verifyLanguageToolchains({ tools, evidence, run = runToolchainStage }) {
  if (!isAbsolute(evidence)) throw Error('证据目录必须是绝对路径');
  await mkdir(evidence);
  for (const name of ['temp', 'dotnet-home', 'nuget', 'go-cache', 'go-path', 'home/AppData/Roaming', 'home/AppData/Local',
    'machine/ProgramFiles', 'machine/ProgramFilesX86', 'machine/ProgramData']) await mkdir(join(evidence, name), { recursive: true });
  const results = [];
  for (const entry of languageToolchainCases(tools)) {
    const availability = languageCaseReady(entry, tools);
    if (!availability.ready) { results.push({ language: entry.language, status: 'blocked', missing: availability.missing, attempts: [] }); continue; }
    const workspace = join(evidence, entry.language);
    await mkdir(workspace);
    for (const [path, content] of Object.entries(entry.files)) await writeFile(join(workspace, path), content);
    const env = toolchainEnvironment(tools, evidence, entry.language);
    const attempts = [];
    for (const [position, operator] of ['-', '+'].entries()) {
      const implementation = entry.implementation(operator);
      await writeFile(join(workspace, entry.source), implementation);
      const stages = [];
      for (const stage of entry.stages) {
        const result = await run(stage, workspace, env);
        stages.push(result);
        if (result.exitCode !== 0) break;
      }
      const attempt = { phase: position ? 'repaired' : 'expected_failure', sourceSha256: createHash('sha256').update(implementation).digest('hex'), stages };
      attempts.push(attempt);
      await writeFile(join(workspace, `attempt-${position + 1}.json`), JSON.stringify(attempt, null, 2));
    }
    const files = [];
    for (const path of [entry.source, ...Object.keys(entry.files)]) {
      const source = await readFile(join(workspace, path));
      files.push({ path, bytes: source.length, sha256: createHash('sha256').update(source).digest('hex') });
    }
    results.push({ language: entry.language, status: languageAttemptPassed(entry, attempts) ? 'implemented' : 'partial', files, attempts });
  }
  const passed = results.length === 6 && results.every(result => result.status === 'implemented');
  const report = { passed, createdAt: new Date().toISOString(), languages: results.length, results,
    source: 'explicit-toolchain-fixtures', taskOAccepted: false, realProvider: 'not_run', reusedGoCache: Boolean(tools.goCache),
    boundary: '六语言真实工具链的创建、编译/测试、预期失败和修复自检；源码由验收夹具提供，不是CodeGhost模型驱动六语言项目，不能满足任务O第11项。无安装、无模型请求、不读取用户配置或凭据。' };
  await writeFile(join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--toolchains' || args[2] !== '--evidence') throw Error('用法：node tools/verify-language-toolchains.mjs --toolchains <显式工具路径JSON> --evidence <不存在的绝对目录>');
    const tools = JSON.parse(await readFile(resolve(args[1]), 'utf8'));
    const report = await verifyLanguageToolchains({ tools, evidence: resolve(args[3]) });
    console.log(JSON.stringify({ passed: report.passed, taskOAccepted: report.taskOAccepted, results: report.results.map(result => ({ language: result.language, status: result.status })), boundary: report.boundary }, null, 2));
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) { console.error(String(error)); process.exitCode = 1; }
}
