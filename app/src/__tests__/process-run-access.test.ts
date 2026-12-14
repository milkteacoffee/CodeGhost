import test from 'node:test';
import assert from 'node:assert/strict';
import { executeTool } from '../api/tools';
import { startProcess } from '../api/processes';

const calls: Array<{ name: string; args: any }> = [];
const processCalls = () => calls.filter(call => ['process_write_stdin', 'resize_process', 'stop_process'].includes(call.name));
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: {
  invoke: async (name: string, args: any) => {
    if (name === 'prepare_process_action') return '1'.repeat(64); if (name === 'discard_process_action') return;
    calls.push({ name, args });
    return { id: 'process-access-test', pid: 72, running: name !== 'stop_process', exit_code: null,
      stdout: '', stderr: '', pty: true, rows: 24, cols: 80 };
  },
} } });

test('Agent输入和调整尺寸携带本轮授权，跨项目与旧编号拒绝', async () => {
  const workspace = 'D:/isolated-process';
  await startProcess('fixture', [], workspace, true, 24, 80, workspace);
  for (const name of ['process_write_stdin', 'resize_process', 'stop_process']) {
    const args = { process_id: 'process-access-test', input: 'status', rows: 30, cols: 100 };
    const before = processCalls().length;
    const foreign = await executeTool({ name, arguments: args }, { workspacePath: 'D:/foreign', executionMode: { grant: 'fixture' } });
    assert.equal(foreign.success, false); assert.equal(processCalls().length, before);
    const invalid = await executeTool({ name, arguments: { ...args, process_id: 'old-process' } }, { workspacePath: workspace });
    assert.equal(invalid.success, false); assert.equal(processCalls().length, before);
    const result = await executeTool({ name, arguments: args }, { workspacePath: workspace, executionMode: { grant: 'fixture' } });
    assert.equal(result.success, true);
    if (name !== 'stop_process') assert.deepEqual(processCalls().at(-1)!.args.executionMode, { grant: 'fixture' });
  }
});
