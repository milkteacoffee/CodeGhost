import assert from 'node:assert/strict';
const { processOutputDelta } = await import('../src/api/processOutput.ts');
const base = { id: 'pty-1', pid: 7, running: true, exit_code: null, stdout: '一\n二\n', stderr: '', pty: true, rows: 24, cols: 80 };
const first = processOutputDelta(base);
assert.equal(first.stdout, base.stdout);
assert.equal(first.reset, false);
assert.equal(processOutputDelta(base, first.cursor).stdout, '');
assert.equal(processOutputDelta(base, first.cursor).reset, false);
assert.equal(processOutputDelta({ ...base, stdout: base.stdout + '三\n' }, first.cursor).stdout, '三\n');
for (const stdout of ['三\n四\n', '三\n四\n五\n', '短']) {
  const changed = processOutputDelta({ ...base, stdout }, first.cursor);
  assert.equal(changed.reset, true); assert.equal(changed.truncated, true); assert.equal(changed.stdout, stdout);
}
const edges = 'a'.repeat(64);
const long = { ...base, stdout: edges + '原始中间' + edges };
const changedMiddle = processOutputDelta({ ...long, stdout: edges + '修改中间' + edges }, processOutputDelta(long).cursor);
assert.equal(changedMiddle.reset, true, '首尾相同也检查中间内容');
const errBase = { ...base, stderr: 'first' };
const errCursor = processOutputDelta(errBase).cursor;
assert.equal(processOutputDelta({ ...errBase, stderr: 'first second' }, errCursor).stderr, ' second');
assert.equal(processOutputDelta({ ...errBase, stderr: 'other' }, errCursor).reset, true);
assert.equal(processOutputDelta({ ...base, stdout: '一\n二\n三\n' }, { stdoutLength: 4, stderrLength: 0 }).reset, true, '旧版长度游标不静默跳过内容');
const unicode = { ...base, stdout: '汉字\r\n\u{1F680}' };
assert.equal(processOutputDelta({ ...unicode, stdout: unicode.stdout + '后续' }, processOutputDelta(unicode).cursor).stdout, '后续');
for (const length of [-1, NaN, Infinity, 1.5, '4', null, 524289]) {
  assert.throws(() => processOutputDelta(base, { ...first.cursor, stdoutLength: length }), /stdout_length/);
}
for (const value of [null, 2, 'x'.repeat(500), 'v1:3:00000000']) {
  assert.throws(() => processOutputDelta(base, { ...first.cursor, stdoutFingerprint: value }), /stdout_fingerprint/);
}
const stopped = processOutputDelta({ ...base, running: false, exit_code: 1, stdout: base.stdout + '失败' }, first.cursor);
assert.equal(stopped.stdout, '失败');
console.log('PASS 正常追加、等长/增长滚动、缩短、全文中间差异、双流、Unicode、旧游标与参数拒绝');

// 生产工具入口 + 离线原生桥：不启动任何真实进程。
let current = base; let invokes = 0;
const invoke = async (command, args) => {
  if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
  if (command === 'start_process') return structuredClone(base);
  assert.equal(command, 'process_status'); assert.equal(args.processId, base.id); invokes++;
  return structuredClone(current);
};
globalThis.window = { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } };
globalThis.localStorage = { getItem: () => null };
const { executeTool } = await import('../src/api/tools.ts');
const { AGENT_TOOL_DEFINITIONS } = await import('../src/api/toolSchemas.ts');
const schema = AGENT_TOOL_DEFINITIONS.find(tool => tool.name === 'process_status').inputSchema;
const { startProcess } = await import('../src/api/processes.ts');
await startProcess('fixture', [], undefined, true, 24, 80, 'D:/fixture');
const read = args => executeTool({ name: 'process_status', arguments: args }, { workspacePath: 'D:/fixture' });
const a = await read({ process_id: base.id });
assert(a.success); assert.equal(a.result.stdout, base.stdout);
for (const key of Object.keys(a.result.next_read)) assert(key in schema.properties, `next_read参数必须在Schema内：${key}`);
current = { ...base, stdout: base.stdout + '追加' };
const b = await read(a.result.next_read);
assert(b.success); assert.equal(b.result.stdout, '追加'); assert.equal(b.result.output_reset, false);
current = { ...base, stdout: '滚动后另一个更长的窗口' };
const c = await read(b.result.next_read);
assert(c.success); assert.equal(c.result.stdout, current.stdout); assert.equal(c.result.output_reset, true);
assert.equal(current.stdout, c.result.stdout, '不修改原始快照');
const legacy = await read({ process_id: base.id, stdout_length: 1, stderr_length: 0 });
assert(legacy.success && legacy.result.output_reset);
for (const args of [{ stdout_length: '2' }, { stderr_length: -1 }, { stdout_length: null }, { stdout_fingerprint: 12 }]) {
  const before = invokes;
  const bad = await read({ process_id: base.id, ...args });
  assert.equal(bad.success, false); assert.equal(invokes, before, '无效参数在原生桥前拒绝');
}
current = { ...current, running: false, exit_code: 1 };
const end = await read(c.result.next_read);
assert.equal(end.result.running, false); assert.equal(end.result.exit_code, 1);
assert.equal(end.result.stdout, '');
console.log('PASS 生产process_status→next_read原样续读→滚动回退→终态保留，坏参数零原生调用（离线）');
