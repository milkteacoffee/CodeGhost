import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const FIXTURE_KEY = 'isolated-native-cli-fixture';
export const CLI_COMMANDS = ['run', 'chat', 'index', 'search', 'review', 'config', 'provider',
  'usage', 'checkpoint', 'mcp', 'doctor'];
const OPTION_NAMES = ['binary', 'sha256', 'identifier', 'report', 'git'];
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

export function containedPath(root, candidate) {
  const suffix = relative(resolve(root), resolve(candidate));
  return suffix !== '' && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

export function parseSuiteOptions(argumentsList, repository) {
  assert.equal(argumentsList.length, OPTION_NAMES.length * 2, '必须显式提供全部五项参数');
  const options = {};
  for (let offset = 0; offset < argumentsList.length; offset += 2) {
    const flag = argumentsList[offset];
    const name = flag.replace(/^--/, '');
    assert.ok(flag.startsWith('--') && OPTION_NAMES.includes(name), '未知验收参数');
    assert.ok(!Object.hasOwn(options, name), '验收参数重复');
    const value = argumentsList[offset + 1];
    assert.ok(typeof value === 'string' && value.trim() && !/[\x00-\x1f"]/u.test(value), '验收参数无效');
    options[name] = value;
  }
  for (const name of ['binary', 'report', 'git']) {
    assert.ok(isAbsolute(options[name]), '验收路径必须是绝对路径');
    options[name] = resolve(options[name]);
  }
  assert.ok(containedPath(join(repository, '.dgb-local'), options.report), '证据只能写入本仓库.dgb-local子目录');
  assert.ok(!containedPath(join(repository, 'release'), options.binary), '本轮禁止读取或运行正式发布目录');
  assert.match(options.sha256, /^[a-f0-9]{64}$/i, '必须提供完整EXE SHA-256');
  assert.ok(['com.codeghost.dev', 'com.codeghost.app'].includes(options.identifier), '应用标识无效');
  options.sha256 = options.sha256.toLowerCase();
  return options;
}

export function fixtureProviderIds(source) {
  const ids = [...source.matchAll(/^\s+id: '([a-z0-9_-]+)', grp:/gm)].map(match => match[1]);
  assert.ok(ids.length >= 10 && ids.includes('qwen'), '供应商注册表无法完整识别，拒绝读取用户凭据库');
  assert.equal(new Set(ids).size, ids.length, '供应商注册表含重复ID');
  return ids;
}

export function buildSuiteEnvironment(parent, directory, providerIds) {
  const systemRoot = Object.entries(parent).find(([key]) => key.toLowerCase() === 'systemroot')?.[1];
  assert.ok(typeof systemRoot === 'string' && isAbsolute(systemRoot), '缺少Windows系统目录');
  assert.ok(isAbsolute(directory), '隔离目录必须是绝对路径');
  assert.ok(providerIds.length && providerIds.every(id => /^[a-z0-9_-]+$/.test(id)), '供应商ID无效');
  const profile = join(directory, 'profile');
  const environment = { SystemRoot: systemRoot, WINDIR: systemRoot,
    ComSpec: join(systemRoot, 'System32', 'cmd.exe'), PATH: '', PATHEXT: '.COM;.EXE;.BAT;.CMD',
    TEMP: join(directory, 'temp'), TMP: join(directory, 'temp'),
    USERPROFILE: profile, HOME: profile, APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'), CODEGHOST_HOME: join(profile, 'codeghost'),
    CODEGHOST_NODE: join(directory, 'missing-node.exe') };
  for (const id of providerIds) {
    environment['CODEGHOST_API_KEY_' + id.replaceAll('-', '_').toUpperCase()] = FIXTURE_KEY;
  }
  return environment;
}

export function runCaptured(binary, argumentsList, options) {
  return new Promise((resolveRun, rejectRun) => {
    const started = performance.now();
    const child = spawn(binary, argumentsList, { cwd: options.cwd, env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let outputBytes = 0;
    let forcedStop = false;
    let stopReason;
    let stdout = '';
    let stderr = '';
    const stop = reason => { forcedStop = true; stopReason = reason; child.kill(); };
    const timer = setTimeout(() => stop('timeout'), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const receive = (channel, chunk) => {
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > MAX_OUTPUT_BYTES) { stop('output_limit'); return; }
      if (channel === 'stdout') { stdout += chunk; } else { stderr += chunk; }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => receive('stdout', chunk));
    child.stderr.on('data', chunk => receive('stderr', chunk));
    child.once('error', error => { clearTimeout(timer); rejectRun(error); });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') { stop('stdin'); } });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolveRun({ code, signal, forcedStop, ...(stopReason ? { stopReason } : {}), stdout, stderr,
        elapsedMs: Math.round(performance.now() - started) });
    });
    child.stdin.end(options.input ?? '');
  });
}

export function assertCaseResult(result, expectedCode) {
  assert.equal(result.forcedStop, false, '超时/强制终止不能算CLI通过');
  assert.equal(result.signal, null, '进程不得因意外信号退出');
  assert.equal(result.code, expectedCode, 'CLI退出码不符');
  assert.ok(!result.stdout.includes(FIXTURE_KEY) && !result.stderr.includes(FIXTURE_KEY), 'CLI泄漏合成凭据');
}

export function validateSuiteReport(report) {
  assert.match(report.actualSha256, /^[a-f0-9]{64}$/);
  assert.equal(report.actualSha256, report.expectedSha256, '候选身份不匹配');
  assert.equal(report.binaryUnchanged, true, '验收期间EXE被并行替换');
  assert.ok(report.cases.length > 0 && report.cases.every(item => item.success === true), '存在未通过的用例');
  assert.deepEqual([...new Set(report.cases.flatMap(item => item.commands ?? []))].sort(), [...CLI_COMMANDS].sort(),
    '必须覆盖原规格列出的全部11个子命令，不能只测试帮助');
  assert.deepEqual([...new Set(report.cases.flatMap(item => item.exitCodes ?? []))].sort(), [0, 1, 2, 3, 4, 5, 6],
    '必须触发全部七种退出码');
  assert.equal(report.realProviderAccepted, false);
  assert.equal(report.desktopAccepted, false);
  assert.equal(report.crossMachineAccepted, false);
  assert.equal(report.releaseAccepted, false);
  return { success: true, commandCount: CLI_COMMANDS.length, caseCount: report.cases.length, exitCodeCount: 7 };
}
