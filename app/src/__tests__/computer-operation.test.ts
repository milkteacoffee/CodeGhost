import assert from 'node:assert/strict';
import test from 'node:test';
import { computerWindows, operateComputer } from '../api/computer';
import { formatToolResult } from '../api/toolOutput';
import { captureTurnContext } from '../api/sessionContextReplay';
import type { ChatMessage } from '../api/chat';
const calls: string[] = [];
let reply: any = { observationId: 'observed', title: '独立窗口', width: 600, height: 400, controls: [], imageBase64: 'iVBORw0KGgo=', note: 'fixture' };
let afterInvoke: (() => void) | undefined;
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (name: string, args: any) => {
  calls.push(name);
  if (name === 'computer_capabilities') return { supported: true, platform: 'windows', windows: [] };
  assert.deepEqual(args.executionMode, { grant: 'native-only' });
  afterInvoke?.(); return reply;
} } } });
test('电脑工具没有原生授权时零调用，截图独立于工具正文与历史', async () => {
  await assert.rejects(operateComputer({ action: 'observe' }, 'fullauto'), /未授权/);
  assert.deepEqual(calls, []);
  const result = await operateComputer({ action: 'observe' }, { grant: 'native-only' });
  assert.equal(result.images?.length, 1); assert.equal(result.changed, false);
  const content = await formatToolResult(result, { name: 'computer_use', arguments: { action: 'observe' } }, 4000);
  assert.ok(!content.includes('iVBORw0KGgo=')); assert.ok(!content.includes('native-only'));
  const screenshot: ChatMessage = { role: 'user', content: [{ type: 'text', text: '<computer_observation>fixture</computer_observation>' },
    { type: 'image_url', image_url: { url: result.images![0] } }] };
  const retained = captureTurnContext([screenshot, { role: 'assistant', content: '查看结果' }], new Set(), '完成');
  assert.ok(!JSON.stringify(retained).includes('iVBORw0KGgo='));
});
test('无授权和只读拒绝、无效观察失败、点击标记外部副作用且取消后丢弃截图', async () => {
  const length = calls.length;
  for (const mode of [undefined, { grant: 'native-only', readOnly: true }]) {
    await assert.rejects(operateComputer({ action: 'click' }, mode), /未授权/);
  }
  assert.equal(calls.length, length);
  assert.deepEqual(await computerWindows(), { supported: true, platform: 'windows', windows: [] });
  const valid = reply;
  for (const invalid of [{ observationId: '' }, { observationId: 1 }, { width: 0 }, { height: -1 }, { width: 1.5 },
    { height: NaN }, { imageBase64: null }, { imageBase64: '?' }, { imageBase64: 'x'.repeat(17_000_001) }]) {
    reply = { ...valid, ...invalid };
    await assert.rejects(operateComputer({ action: 'observe' }, { grant: 'native-only' }), /回执无效/);
  }
  reply = valid;
  const result = await operateComputer({ action: 'click' }, { grant: 'native-only' });
  assert.equal(result.result.externalSideEffect, true); assert.equal(result.changed, false);
  const controller = new AbortController(); afterInvoke = () => controller.abort('接管');
  await assert.rejects(operateComputer({ action: 'observe' }, { grant: 'native-only' }, controller.signal), error => error === '接管');
  afterInvoke = undefined;
});
test('停止后不发原生调用，不把旧截图当新观察', async () => {
  const length = calls.length;
  await assert.rejects(operateComputer({ action: 'observe' }, { grant: 'native-only' }, AbortSignal.abort()));
  assert.equal(calls.length, length);
});
