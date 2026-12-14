// 覆盖跨重启进程登记表：状态收敛、分类报告、提示文案与存储往返。
// 不恢复控制权是核心安全约束，必须用断言锁住。
import assert from 'node:assert/strict';

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
} as unknown as Storage;
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} as unknown as Window & typeof globalThis;

const {
  PROCESS_REGISTRY_KEY, MAX_REGISTRY_ENTRIES, describeCommand,
  readRegistry, writeRegistry, upsertRegistry, updateRegistryEntry, registryReport, staleProcessNotice,
} = await import('../api/processRegistry');

const entry = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 'process-1', pid: 4321, command: 'node server.js', cwd: 'D:/proj',
  workspacePath: 'D:/proj', pty: false, sessionId: 'session-a', startedAt: 1_000, status: 'running', ...over,
});

// ── describeCommand ───────────────────────────────────────────────
assert.equal(describeCommand('node', ['server.js']), 'node server.js', '程序名与参数按空格拼接');
assert.equal(describeCommand('node'), 'node', '无参数只保留程序名');
assert.equal(describeCommand('node', []), 'node', '空参数数组等价于无参数');
assert.equal(describeCommand('  node.exe  ', ['a']), 'node.exe a', '首尾空白被清理');
assert.equal(describeCommand('node', ['a\nb']), 'node ab', '控制字符被剥离，避免污染单行展示');
assert.ok(describeCommand('x'.repeat(300), []).length <= 200, '命令行展示串有长度上限');
assert.equal(describeCommand('node', ['-e', 'console.log(1)']), 'node -e console.log(1)', '内联脚本原样保留');

// ── readRegistry：正常读取 ─────────────────────────────────────────
assert.deepEqual(readRegistry('session-a', null), [], '无存储返回空表');
assert.deepEqual(readRegistry('session-a', 'not json'), [], '损坏 JSON 返回空表而不是抛错');
assert.deepEqual(readRegistry('session-a', '{"a":1}'), [], '非数组返回空表');
assert.deepEqual(readRegistry('session-a', '[]'), [], '空数组返回空表');

const same = readRegistry('session-a', JSON.stringify([entry()]));
assert.equal(same.length, 1, '同会话 running 记录被保留');
assert.equal(same[0].status, 'running', '同会话 running 不降级');
assert.equal(same[0].pid, 4321, 'PID 保留');

// 核心安全约束：跨会话 running 必须降级，不得保留可操作状态。
const crossed = readRegistry('session-b', JSON.stringify([entry()]));
assert.equal(crossed[0].status, 'unknown', '跨会话 running 降级为 unknown');
assert.equal(crossed[0].endedAt, 1_000, '降级时补记结束时间，不伪造真实退出时刻');
assert.equal(crossed[0].exitCode, undefined, '降级不伪造退出码');

// 已退出/已停止的记录跨会话保持原状态，作为审计信息。
const exitedCross = readRegistry('session-b', JSON.stringify([entry({ status: 'exited', endedAt: 2_000, exitCode: 0 })]));
assert.equal(exitedCross[0].status, 'exited', '已退出记录跨会话不降级');
assert.equal(exitedCross[0].exitCode, 0, '退出码保留');
assert.equal(exitedCross[0].endedAt, 2_000, '结束时间保留');

const stoppedCross = readRegistry('session-b', JSON.stringify([entry({ status: 'stopped', endedAt: 2_000 })]));
assert.equal(stoppedCross[0].status, 'stopped', '已停止记录跨会话不降级');

// ── 字段校验 ─────────────────────────────────────────────────────
assert.deepEqual(readRegistry('s', JSON.stringify([entry({ id: '' })])), [], '缺少 id 的记录被丢弃');
assert.deepEqual(readRegistry('s', JSON.stringify([entry({ pid: 0 })])), [], 'PID 为 0 的记录被丢弃');
assert.deepEqual(readRegistry('s', JSON.stringify([entry({ pid: -1 })])), [], '负 PID 被丢弃');
assert.deepEqual(readRegistry('s', JSON.stringify([entry({ pid: 'abc' })])), [], '非数字 PID 被丢弃');
assert.deepEqual(readRegistry('s', JSON.stringify([entry({ sessionId: '' })])), [], '缺少会话指纹的记录被丢弃');
assert.deepEqual(readRegistry('s', JSON.stringify([entry({ startedAt: undefined })])), [], '缺少开始时间的记录被丢弃');
assert.deepEqual(readRegistry('s', JSON.stringify([null, 'x', 42])), [], '非对象条目被丢弃');

assert.equal(readRegistry('s', JSON.stringify([entry({ status: 'weird' })]))[0].status, 'unknown', '未知状态归一为 unknown');
assert.equal(readRegistry('s', JSON.stringify([entry({ pty: 'yes' })]))[0].pty, false, 'pty 非布尔值归一为 false');
assert.equal(readRegistry('s', JSON.stringify([entry({ command: 'x'.repeat(500) })]))[0].command.length, 200, '命令超长被截断');

// endedAt 早于 startedAt 属于坏数据，应丢弃该字段。
const badEnd = readRegistry('session-a', JSON.stringify([entry({ endedAt: 500 })]));
assert.equal(badEnd[0].endedAt, undefined, '早于开始时间的结束时间被丢弃');

// ── 容量与写入 ───────────────────────────────────────────────────
const many = Array.from({ length: MAX_REGISTRY_ENTRIES + 20 }, (_, index) => entry({ id: `process-${index}`, pid: index + 1 }));
assert.equal(readRegistry('session-a', JSON.stringify(many)).length, MAX_REGISTRY_ENTRIES, '读取时按上限截断');
assert.equal(writeRegistry(many).length, MAX_REGISTRY_ENTRIES, '写入时按上限截断');
assert.deepEqual(writeRegistry([]), [], '写入空表返回空表');

// upsert 去重键是 (id, sessionId)：同会话同 id 覆盖，不同会话共存。
const base = writeRegistry([entry()]);
const upserted = upsertRegistry(base, entry({ command: 'node next.js' }));
assert.equal(upserted.length, 1, '同会话同 id 覆盖而不新增');
assert.equal(upserted[0].command, 'node next.js', '覆盖后命令更新');

const other = upsertRegistry(upserted, entry({ sessionId: 'session-b' }));
assert.equal(other.length, 2, '不同会话同 id 共存，保留审计历史');

// updateRegistryEntry 只改匹配的 (id, sessionId)。
const updated = updateRegistryEntry(other, 'process-1', 'session-a', { status: 'stopped', endedAt: 5_000 });
const target = updated.find(item => item.sessionId === 'session-a');
const untouched = updated.find(item => item.sessionId === 'session-b');
assert.equal(target?.status, 'stopped', '匹配条目被更新');
assert.equal(target?.endedAt, 5_000, '结束时间被写入');
assert.equal(untouched?.status, 'running', '未匹配的其它会话条目不受影响');

// ── registryReport ───────────────────────────────────────────────
const reportRows = writeRegistry([
  entry({ id: 'a', sessionId: 'now', status: 'running' }),
  entry({ id: 'b', sessionId: 'now', status: 'exited' }),
  entry({ id: 'c', sessionId: 'old', status: 'running' }),
  entry({ id: 'd', sessionId: 'old', status: 'unknown' }),
  entry({ id: 'e', sessionId: 'old', status: 'stopped' }),
]);
const report = registryReport(reportRows, 'now');
assert.deepEqual(report.live.map(item => item.id), ['a'], 'live 只含本会话运行中的进程');
assert.deepEqual(report.stale.map(item => item.id), ['c', 'd'], 'stale 含历史遗留且未确认结束的进程');
assert.ok(!report.stale.some(item => item.id === 'e'), '历史已停止记录不进 stale，避免无意义提醒');

const emptyReport = registryReport([], 'now');
assert.deepEqual(emptyReport.live, [], '空表 live 为空');
assert.deepEqual(emptyReport.stale, [], '空表 stale 为空');

// store 加载后写回时也会重新读取：验证持久化往返一致。
assert.equal(readRegistry('now', store.get(PROCESS_REGISTRY_KEY)!)?.length, 5, '登记表已写入持久层');

// ── staleProcessNotice ───────────────────────────────────────────
assert.equal(staleProcessNotice([]), undefined, '无遗留进程不产生提示');
const notice = staleProcessNotice(report.stale);
assert.ok(notice && notice.includes('2'), '提示包含遗留数量');
assert.ok(notice!.includes('不会恢复其控制权'), '提示必须明确不恢复控制权');
assert.ok(notice!.includes('PID 4321'), '提示包含 PID 便于核对');
assert.ok(notice!.includes('node server.js'), '提示包含命令行便于核对');
assert.ok(notice!.includes('D:/proj'), '提示包含工作目录便于核对');

const lots = Array.from({ length: 9 }, (_, index) => normalizeEntry(`p${index}`, index + 1));
const lotsNotice = staleProcessNotice(lots);
assert.ok(lotsNotice!.includes('其余 4 项已折叠'), '超过五项时折叠并说明数量');
assert.equal((lotsNotice!.match(/· PID/g) || []).length, 5, '提示最多列出五项');

const nameless = staleProcessNotice([normalizeEntry('p', 1, { command: '', cwd: '' })]);
assert.ok(nameless!.includes('PID 1'), '缺少命令与目录时仍提供 PID');

function normalizeEntry(id: string, pid: number, over: Partial<Record<string, unknown>> = {}) {
  return readRegistry('s', JSON.stringify([entry({ id, pid, sessionId: 's', ...over })]))[0];
}

console.log('process-registry 全部断言通过');
