import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseInterruptOptions, buildInterruptEnvironment, verifyInterruptHash, validateInterruptEvidence,
  FIRST_PROMPT, RECOVERY_PROMPT, FINAL_PROMPT, RECOVERY_TEXT, FIXTURE_KEY,
} from './native-interrupt-contract.mjs';

const HASH = 'a'.repeat(64);
const REPORT = 'D:\\fixture\\interrupt';
const OPTIONS = ['--binary', 'D:\\candidate\\CodeGhost.exe', '--sha256', HASH,
  '--identifier', 'com.codeghost.app', '--report', REPORT, '--scenario', 'run'];

function cloneEvidence(scenario = 'run') {
  const sentAt = 1_000;
  const request = (id, completed = false) => ({
    id, readyAt: sentAt - 100, socketClosedAt: sentAt + 20, responseClosedAt: sentAt + 10,
    completed, assistantTexts: id > 2 ? [RECOVERY_TEXT] : [],
    users: [FIRST_PROMPT, ...(id > 1 ? [RECOVERY_PROMPT] : []), ...(id > 2 ? [FINAL_PROMPT] : [])],
  });
  const signal = (kind = 0) => ({ kind, sentAt, processes: [10, 20] });
  const chat = scenario === 'chat';
  return {
    scenario,
    report: { exitCode: 5, pid: 20, workerPid: 10, initialProcesses: [10], guardRejectedMismatch: true,
      signals: chat ? [signal(), signal(), signal()] : [signal(scenario === 'break' ? 1 : 0)],
      survivedFirst: chat, recovered: chat, survivedReset: chat,
      stdout: chat ? RECOVERY_TEXT : JSON.stringify({ type: 'result', exitCode: 5, success: false }) + '\n',
      stderr: '' },
    requests: chat ? [request(1), request(2, true), request(3)] : [request(1)],
    sessions: { work: [{ id: 'fixture-session', messages: [
      { t: 'user', text: FIRST_PROMPT }, { t: 'assistant', text: '任务已中断' },
      ...(chat ? [{ t: 'user', text: RECOVERY_PROMPT }, { t: 'assistant', text: RECOVERY_TEXT },
        { t: 'user', text: FINAL_PROMPT }, { t: 'assistant', text: '任务已中断' }] : []),
    ] }] },
  };
}

test('显式选择候选、标识、场景和新报告目录，不回退调试包', () => {
  const options = parseInterruptOptions(OPTIONS);
  assert.deepEqual(options, { binary: OPTIONS[1], sha256: HASH, identifier: 'com.codeghost.app',
    report: REPORT, scenario: 'run' });
  for (const scenario of ['chat', 'break']) {
    assert.equal(parseInterruptOptions([...OPTIONS.slice(0, -1), scenario]).scenario, scenario);
  }
  const development = [...OPTIONS]; development[5] = 'com.codeghost.dev';
  assert.equal(parseInterruptOptions(development).identifier, 'com.codeghost.dev');
});

test('缺少、重复、未知参数和非法场景均拒绝', () => {
  for (let offset = 0; offset < OPTIONS.length; offset += 2) {
    const incomplete = OPTIONS.filter((argument, index) => index < offset || index > offset + 1);
    assert.throws(() => parseInterruptOptions(incomplete));
  }
  for (const extra of [['--chat'], ['--binary', OPTIONS[1]], ['--unknown', 'x']]) {
    assert.throws(() => parseInterruptOptions([...OPTIONS, ...extra]));
  }
  assert.throws(() => parseInterruptOptions([...OPTIONS.slice(0, -1), 'keyboard']));
});

test('拒绝非本地绝对路径、参数注入、错误命名空间和错误哈希', () => {
  for (const invalid of ['CodeGhost.exe', '\\\\server\\share\\app.exe', 'D:\\a"b.exe', 'D:\\app.cmd', 'D:\\a\nb.exe']) {
    const options = [...OPTIONS]; options[1] = invalid;
    assert.throws(() => parseInterruptOptions(options));
  }
  for (const [index, invalid] of [[3, 'abc'], [5, 'com.other.app'], [7, 'relative'], [7, 'D:\\']]) {
    const options = [...OPTIONS]; options[index] = invalid;
    assert.throws(() => parseInterruptOptions(options));
  }
});

test('哈希核验严格拒绝错误身份，不读取调试或其他替代产物', () => {
  assert.equal(verifyInterruptHash(HASH.toUpperCase(), HASH), HASH);
  for (const actual of ['b'.repeat(64), '', 'abc']) {
    assert.throws(() => verifyInterruptHash(actual, HASH));
  }
});

test('环境只保留系统基础项，清除真实供应商、代理、启动注入和Git环境', () => {
  const environment = buildInterruptEnvironment({ SystemRoot: 'C:\\Windows',
    OPENAI_API_KEY: 'must-not-leak', CODEGHOST_API_KEY_QWEN: 'must-not-leak',
    HTTP_PROXY: 'must-not-leak', NODE_OPTIONS: 'must-not-leak', GIT_CONFIG_GLOBAL: 'must-not-leak',
    APPDATA: 'C:\\real-user', USERPROFILE: 'C:\\real-user', PATH: 'C:\\node',
  }, REPORT);
  assert.equal(environment.PATH, '');
  assert.equal(environment.CODEGHOST_API_KEY_QWEN, FIXTURE_KEY);
  for (const name of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'CODEGHOST_HOME', 'TEMP', 'TMP']) {
    assert.ok(environment[name].startsWith(REPORT + '\\'), name);
  }
  assert.equal(JSON.stringify(environment).includes('must-not-leak'), false);
  assert.equal(environment.SystemRoot, 'C:\\Windows');
  assert.equal(environment.ComSpec, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(buildInterruptEnvironment({ SYSTEMROOT: 'C:\\Windows' }, REPORT).WINDIR, 'C:\\Windows');
  assert.throws(() => buildInterruptEnvironment({}, REPORT));
  assert.throws(() => buildInterruptEnvironment({ SystemRoot: 'relative' }, REPORT));
  assert.throws(() => buildInterruptEnvironment({ SystemRoot: 'C:\\Windows' }, 'relative'));
});

test('run、chat恢复及break接受各自完整证据', () => {
  for (const scenario of ['run', 'chat', 'break']) {
    assert.equal(validateInterruptEvidence(cloneEvidence(scenario)).sessionId, 'fixture-session');
  }
});

test('未知控制台进程、信号类型或错误初始控制台不允许通过', () => {
  for (const mutate of [
    data => data.report.signals[0].processes.push(30),
    data => data.report.signals[0].processes.pop(),
    data => { data.report.signals[0].kind = 1; },
    data => data.report.initialProcesses.push(99),
    data => { data.report.pid = data.report.workerPid; },
    data => { data.report.pid = 0; },
    data => { data.report.guardRejectedMismatch = false; },
    data => { data.report.forcedCleanup = true; },
    data => data.report.signals.push(data.report.signals[0]),
  ]) {
    const data = cloneEvidence(); mutate(data);
    assert.throws(() => validateInterruptEvidence(data));
  }
});

test('取消必须实际关闭仍在流式输出的TCP连接，期限和信号顺序独立校验', () => {
  for (const mutate of [
    data => { delete data.requests[0].socketClosedAt; },
    data => { delete data.requests[0].responseClosedAt; },
    data => { data.requests[0].socketClosedAt = 6_001; },
    data => { data.requests[0].socketClosedAt = 999; },
    data => { data.requests[0].readyAt = 1_001; },
    data => { data.requests[0].completed = true; },
    data => { data.report.signals[0].sentAt = NaN; },
    data => data.requests.push(data.requests[0]),
  ]) {
    const data = cloneEvidence(); mutate(data);
    assert.throws(() => validateInterruptEvidence(data));
  }
});

test('退出码、唯一最终NDJSON、会话和凭据不泄露分别校验', () => {
  for (const mutate of [
    data => { data.report.exitCode = 0; },
    data => { data.report.stdout = ''; },
    data => { data.report.stdout = JSON.stringify({ type: 'result', exitCode: 5, success: true }); },
    data => { data.report.stdout += data.report.stdout; },
    data => { data.report.stdout += '{"type":"text"}\n'; },
    data => { data.report.stdout = '{"type":"result","exitCode":0}\n'; },
    data => { data.sessions.work = []; },
    data => { data.sessions.work.push(data.sessions.work[0]); },
    data => { data.sessions.work[0].messages = [{ t: 'user', text: '中断' }]; },
    data => { data.report.stderr = FIXTURE_KEY; },
    data => { data.sessions.work[0].messages.push({ t: 'assistant', text: FIXTURE_KEY }); },
  ]) {
    const data = cloneEvidence(); mutate(data);
    assert.throws(() => validateInterruptEvidence(data));
  }
});

test('chat必须存活、同会话恢复、再次停止且没有隐式重试', () => {
  for (const mutate of [
    data => { data.report.survivedFirst = false; },
    data => { data.report.recovered = false; },
    data => { data.report.survivedReset = false; },
    data => { data.requests[1].completed = false; },
    data => { data.requests[1].users = [RECOVERY_PROMPT]; },
    data => { data.requests[2].users = [FINAL_PROMPT]; },
    data => { data.requests[2].assistantTexts = []; },
    data => { data.sessions.work[0].messages.splice(3, 1); },
    data => { data.report.stdout = '停止'; },
    data => data.requests.push(data.requests[0]),
    data => data.report.signals.pop(),
  ]) {
    const data = cloneEvidence('chat'); mutate(data);
    assert.throws(() => validateInterruptEvidence(data));
  }
});
