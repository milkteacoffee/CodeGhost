import assert from 'node:assert/strict';
import test from 'node:test';
const calls: { command: string; args: Record<string, unknown> }[] = [];
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
  calls.push({ command, args }); return command === 'codeghost_recovery_status' ? { supported: true, points: [] } : undefined;
} } } });
const api = await import('../api/appRecovery');
test('恢复接口只传版本标签与选定ID，不传模型配置或任意下载地址；浏览器预览明确不可回退', async () => {
  assert.equal((await api.readRecoveryStatus()).supported, true);
  await api.createRestorePoint(); await api.exportRestorePoint('a'.repeat(64), 'D:/fixture/new.exe');
  assert.deepEqual(calls.map(call => call.command), ['codeghost_recovery_status', 'create_codeghost_restore_point', 'export_codeghost_restore_point']);
  assert.equal(typeof calls[1].args.currentVersion, 'string');
  assert.deepEqual(calls[2].args, { id: 'a'.repeat(64), filePath: 'D:/fixture/new.exe' });
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  assert.equal((await api.readRecoveryStatus()).supported, false);
});
