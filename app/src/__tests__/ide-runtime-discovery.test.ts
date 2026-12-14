import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request, receiveReply } from '../ideWorkbench/protocol';

test('发现和冷启动读取时限覆盖后台准备，普通操作保持原时限且回执仍按ID校验', async () => {
  const original = { window: (globalThis as { window?: unknown }).window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers: Array<{ milliseconds: number; callback: () => void }> = [];
  let message: Record<string, unknown> = {};
  Object.assign(globalThis, { window: { codeghostPost: (value: Record<string, unknown>) => { message = value; } },
    setTimeout: (callback: () => void, milliseconds: number) => { timers.push({ callback, milliseconds }); return timers.length; }, clearTimeout: () => {} });
  try {
    for (const type of ['discover', 'probe', 'inspect', 'settings']) {
      const pending = request(type);
      assert.equal(timers.at(-1)!.milliseconds, type === 'settings' ? 100000 : 200000);
      receiveReply({ id: String(message.id), data: { ready: true } }); assert.deepEqual(await pending, { ready: true });
    }
    const failed = request('inspect'); timers.at(-1)!.callback(); await assert.rejects(failed, /超时/);
    receiveReply({ id: 'expired', data: {} });
    const rejected = request('discover'); receiveReply({ id: String(message.id), error: '程序不可用' }); await assert.rejects(rejected, /程序不可用/);
  } finally { Object.assign(globalThis, original); }
});
