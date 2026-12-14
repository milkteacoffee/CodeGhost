import assert from 'node:assert/strict';
import { win32 } from 'node:path';

export const FIXTURE_KEY = 'isolated-interrupt-fixture';
export const FIRST_PROMPT = '中断验收：首轮';
export const RECOVERY_PROMPT = '中断验收：恢复新任务';
export const FINAL_PROMPT = '中断验收：再次停止';
export const RECOVERY_TEXT = 'INTERRUPT_RECOVERY_OK';
export const CLOSE_TIMEOUT_MS = 5_000;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const SCENARIOS = ['run', 'chat', 'break'];
const IDENTIFIERS = ['com.codeghost.app', 'com.codeghost.dev'];
const OPTION_NAMES = ['binary', 'sha256', 'identifier', 'report', 'scenario'];

function validateLocalPath(value) {
  assert.equal(typeof value, 'string', '缺少本机绝对路径');
  assert.match(value, /^[a-z]:[\\/]/i, '必须显式选择本机盘符绝对路径');
  assert.doesNotMatch(value, /["\x00-\x1f]/, '路径包含不安全字符');
  assert.notEqual(win32.parse(value).root, win32.normalize(value), '不能选择磁盘根目录');
  return win32.normalize(value);
}

export function parseInterruptOptions(argumentsList) {
  const options = {};
  assert.equal(argumentsList.length % 2, 0, '参数必须成对提供，不再支持隐式debug/--chat入口');
  for (let offset = 0; offset < argumentsList.length; offset += 2) {
    const name = argumentsList[offset].replace(/^--/, '');
    assert.ok(argumentsList[offset].startsWith('--') && OPTION_NAMES.includes(name), '未知中断验收参数');
    assert.ok(!Object.hasOwn(options, name), '中断验收参数重复');
    options[name] = argumentsList[offset + 1];
  }
  assert.deepEqual(Object.keys(options).sort(), [...OPTION_NAMES].sort(), '必须显式指定全部验收参数');
  options.binary = validateLocalPath(options.binary);
  options.report = validateLocalPath(options.report);
  assert.equal(win32.extname(options.binary).toLowerCase(), '.exe', '必须选择Windows EXE');
  assert.match(options.sha256, HASH_PATTERN, '必须提供完整候选SHA-256');
  options.sha256 = options.sha256.toLowerCase();
  assert.ok(IDENTIFIERS.includes(options.identifier), '未知应用配置隔离标识');
  assert.ok(SCENARIOS.includes(options.scenario), '未知控制台验收场景');
  return options;
}

export function verifyInterruptHash(actual, expected) {
  assert.match(actual, HASH_PATTERN, '实际产物SHA-256无效');
  assert.match(expected, HASH_PATTERN, '预期产物SHA-256无效');
  assert.equal(actual.toLowerCase(), expected.toLowerCase(), '候选身份不匹配，拒绝执行');
  return actual.toLowerCase();
}

export function buildInterruptEnvironment(parent, fixture) {
  const directory = validateLocalPath(fixture);
  const systemEntry = Object.entries(parent).find(([name]) => name.toUpperCase() === 'SYSTEMROOT');
  const systemRoot = validateLocalPath(systemEntry?.[1]);
  const profile = win32.join(directory, 'profile');
  return {
    SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: win32.join(systemRoot, 'System32', 'cmd.exe'),
    PATH: '', PATHEXT: '.COM;.EXE;.BAT;.CMD',
    TEMP: win32.join(directory, 'temp'), TMP: win32.join(directory, 'temp'),
    USERPROFILE: profile, HOME: profile, APPDATA: win32.join(profile, 'roaming'),
    LOCALAPPDATA: win32.join(profile, 'local'), CODEGHOST_HOME: win32.join(profile, 'codeghost'),
    CODEGHOST_NODE: win32.join(directory, 'missing-node.exe'), CODEGHOST_API_KEY_QWEN: FIXTURE_KEY,
  };
}

function validateConsole(report, scenario) {
  assert.ok(Number.isInteger(report.pid) && report.pid > 0, '缺少真实CLI PID');
  assert.ok(Number.isInteger(report.workerPid) && report.workerPid > 0, '缺少独立控制器PID');
  assert.notEqual(report.pid, report.workerPid);
  assert.equal(report.guardRejectedMismatch, true, '控制台PID护栏没有通过拒绝测试');
  assert.notEqual(report.forcedCleanup, true, '强制杀进程不能算正常中断验收');
  assert.deepEqual(report.initialProcesses, [report.workerPid], '启动前控制台不能有未知进程');
  const expectedPids = [report.pid, report.workerPid].sort((left, right) => left - right);
  assert.equal(report.signals.length, scenario === 'chat' ? 3 : 1, '真实控制台信号次数不符');
  for (const signal of report.signals) {
    assert.equal(signal.kind, scenario === 'break' ? 1 : 0, '实际发送信号类型不符');
    assert.deepEqual([...signal.processes].sort((left, right) => left - right), expectedPids,
      '发送信号前的控制台含未知进程或缺少CLI');
    assert.ok(Number.isFinite(signal.sentAt), '信号缺少时间证据');
  }
}

function validateClosedRequest(request, signal) {
  assert.equal(request.completed, false, '取消对象必须是未结束的流式请求');
  assert.ok(Number.isFinite(request.readyAt) && request.readyAt <= signal.sentAt, '信号前请求尚未等待');
  for (const name of ['socketClosedAt', 'responseClosedAt']) {
    assert.ok(Number.isFinite(request[name]), '没有观察到真实连接关闭：' + name);
    assert.ok(request[name] >= signal.sentAt, '连接在信号前已经关闭：' + name);
    assert.ok(request[name] - signal.sentAt <= CLOSE_TIMEOUT_MS, '连接关闭超过验收期限：' + name);
  }
}

function validateRunOutput(stdout) {
  const events = stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  assert.equal(events.filter(event => event.type === 'result').length, 1, '必须恰有一个最终result');
  assert.equal(events.at(-1)?.type, 'result', '最终result之后不能再输出事件');
  assert.equal(events.at(-1).exitCode, 5, '最终result必须为用户中断');
  assert.equal(events.at(-1).success, false, '用户中断不能被标记为成功');
}

function validateChat({ report, requests, messages }) {
  assert.equal(report.survivedFirst, true, '第一次Ctrl+C后chat未存活');
  assert.equal(report.recovered, true, 'chat未完成后续新任务');
  assert.equal(report.survivedReset, true, '输入新任务后中断计数未重置');
  assert.equal(requests[1].completed, true, '恢复请求没有正常完成');
  assert.match(report.stdout, new RegExp(RECOVERY_TEXT), '终端没有输出恢复结果');
  for (const index of [1, 2]) {
    assert.ok(requests[index].users.includes(FIRST_PROMPT), '恢复请求丢失原会话上下文');
    assert.ok(requests[index].users.includes(RECOVERY_PROMPT), '恢复请求缺少新任务');
  }
  assert.ok(requests[2].users.includes(FINAL_PROMPT), '第三次请求缺少再次停止任务');
  assert.ok(requests[2].assistantTexts.some(text => text.includes(RECOVERY_TEXT)), '后续请求丢失已完成的恢复结果');
  assert.ok(messages.some(message => message.t !== 'user' && message.text.includes(RECOVERY_TEXT)),
    '恢复结果没有保存到原会话');
  assert.equal(messages.filter(message => message.t !== 'user' && /中断/.test(message.text)).length, 2,
    '两次任务中断都必须保存');
}

export function validateInterruptEvidence({ scenario, report, requests, sessions }) {
  assert.ok(SCENARIOS.includes(scenario), '未知验收场景');
  assert.equal(report.exitCode, 5, 'CLI未以中断码退出');
  validateConsole(report, scenario);
  assert.equal(requests.length, scenario === 'chat' ? 3 : 1, '出现取消后重试或缺少请求');
  validateClosedRequest(requests[0], report.signals[0]);
  assert.equal(sessions.work.length, 1, '必须在同一个会话中中断和恢复');
  const session = sessions.work[0];
  const messages = session.messages;
  assert.ok(messages.some(message => message.t === 'user' && message.text === FIRST_PROMPT), '首轮任务未保存');
  assert.ok(messages.some(message => message.t !== 'user' && /中断/.test(message.text)), '会话未保存中断结果');
  assert.ok(!JSON.stringify([report.stdout, report.stderr, sessions]).includes(FIXTURE_KEY), '输出或会话泄露测试凭据');
  if (scenario === 'chat') {
    validateClosedRequest(requests[2], report.signals[1]);
    validateChat({ report, requests, messages });
  } else {
    validateRunOutput(report.stdout);
  }
  return { sessionId: session.id, requests: requests.length,
    closeLatenciesMs: (scenario === 'chat' ? [0, 2] : [0]).map((requestIndex, signalIndex) =>
      requests[requestIndex].socketClosedAt - report.signals[signalIndex].sentAt) };
}
