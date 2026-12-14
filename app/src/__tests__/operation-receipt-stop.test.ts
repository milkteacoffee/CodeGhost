import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { markStopUnconfirmed } from '../api/executionFailure';

test('停止未确认与回执落盘失败叠加时保留停止事实及操作身份', async () => {
  const disk = new Map<string, string>();
  const storage = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
  const fact = { kind: 'git_stop_unconfirmed' as const, operation: 'exec_command', cleanup_timeout_ms: 1,
    process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' };
  let commands = 0;
  const kv = createPersistentKvFixture(async command => {
    if (command === 'exec_command') { commands++; throw markStopUnconfirmed(new Error('explicit stop failure'), fact); }
    throw new Error('Unexpected command: ' + command);
  }, disk);
  const invoke = async (command: string, args: any) => {
    if (command === 'persistent_kv_compare_exchange' && args.key.startsWith('codeghost.operations.')
      && JSON.parse(args.value).entries.some((entry: any) => entry.state === 'unknown')) throw new Error('injected receipt disk failure');
    return kv(command, args);
  };
  (globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
  const { executeTool } = await import('../api/tools');
  const { operationJournal } = await import('../api/externalOperations');
  const result = await executeTool({ name: 'exec_command', arguments: { cmd: 'node', args: ['fixture.cjs'] } },
    { sessionId: 'receipt-stop', workspacePath: 'D:/receipt-stop' });
  assert.equal(commands, 1); assert.equal(result.success, false); assert.equal(result.outcomeUnknown, true);
  assert.deepEqual(result.stopFailure, fact); assert(result.operationReceiptId);
  assert.match(result.error || '', /OPERATION_RECEIPT_UNSAVED/);
  assert.equal((await operationJournal('receipt-stop', 'D:/receipt-stop')!.pending())[0].id, result.operationReceiptId);
});
