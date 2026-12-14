import assert from 'node:assert/strict';
import test from 'node:test';
import { getVoiceInputMode, loadVoiceInputPreference, recognizeInlineVoice, saveVoiceInputPreference,
  subscribeVoiceInputMode, finishInlineVoice, type InlineVoiceEvent } from '../api/systemVoiceInput';
import { persistentStorage } from '../api/persistentKv';
import { installPersistentKvFixture } from './persistent-kv-fixture';

const values = new Map<string, string>();
let diskFails = false;
Object.assign(globalThis, { localStorage: { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI_INTERNALS__: { invoke: async () => null } } });
installPersistentKvFixture();
const rawInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (diskFails && command === 'persistent_kv_compare_exchange') throw Error('合成磁盘拒绝');
  return rawInvoke(command, args);
};

test('默认和损坏值只使用系统，显式自定义才能走ASR；CAS保存冲突与失败不改成功值', async () => {
  const key = 'codeghost.voice-input-mode.v1';
  persistentStorage.removeItem(key); assert.equal(getVoiceInputMode(), 'system');
  persistentStorage.setItem(key, 'damaged'); assert.equal(getVoiceInputMode(), 'system');
  const initial = await loadVoiceInputPreference(); let changes = 0;
  const unsubscribe = subscribeVoiceInputMode(() => changes++);
  subscribeVoiceInputMode(() => { throw Error('合成观察器异常不能影响保存'); });
  const custom = await saveVoiceInputPreference('custom-asr', initial);
  assert.equal(getVoiceInputMode(), 'custom-asr'); assert.ok(changes > 0);
  await assert.rejects(saveVoiceInputPreference('system', initial), /另一窗口/);
  diskFails = true;
  await assert.rejects(saveVoiceInputPreference('system', custom), /磁盘拒绝/);
  assert.equal(getVoiceInputMode(), 'custom-asr'); diskFails = false;
  assert.equal((await saveVoiceInputPreference('system', custom)).mode, 'system');
  await assert.rejects(saveVoiceInputPreference('invalid' as never, custom), /无效/);
  unsubscribe();
});

function editorFixture() {
  const document = { activeElement: null as unknown };
  const editor = { isConnected: true, disabled: false, readOnly: false, selectionStart: 2, selectionEnd: 4,
    selectionDirection: 'backward', value: '原来的草稿', ownerDocument: document,
    focus() { document.activeElement = editor; },
    setSelectionRange(start: number, end: number, direction: string) {
      assert.equal(start, 2); assert.equal(end, 4); assert.equal(direction, 'backward');
    } };
  return { editor, typed: editor as unknown as HTMLTextAreaElement, document };
}
const requestId = '12345678-1234-1234-1234-123456789abc';
const options = (editor: HTMLTextAreaElement | null, signal = new AbortController().signal) => ({
  editor, requestId, signal, onEvent: (_event: InlineVoiceEvent) => {},
});
const dependencies = { nextFrame: async () => {}, recognize: async () => {}, finish: async () => {} };

test('内联识别保留焦点与选区，按顺序接收文字，已结束会话拒绝迟到结果', async () => {
  const fixture = editorFixture(); const received: InlineVoiceEvent[] = [];
  let late: (event: InlineVoiceEvent) => void = () => {};
  await recognizeInlineVoice({ ...options(fixture.typed), onEvent: event => received.push(event) }, {
    ...dependencies, recognize: async (id, receive) => {
      assert.equal(id, requestId); assert.equal(fixture.document.activeElement, fixture.editor);
      late = receive; receive({ kind: 'listening' }); receive({ kind: 'partial', text: '测' }); receive({ kind: 'final', text: '测试' });
    },
  });
  late({ kind: 'final', text: '迟到' });
  assert.equal(received.length, 3); assert.equal(fixture.editor.value, '原来的草稿');
});

test('实际原生命令只有听写与结束，不再发送Win+H或任意按键', async () => {
  const fixture = editorFixture(), before = window.__TAURI_INTERNALS__.invoke;
  const frame = globalThis.requestAnimationFrame;
  Object.assign(window.__TAURI_INTERNALS__, { transformCallback: () => 1, unregisterCallback: () => {} });
  Object.assign(globalThis, { requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; } });
  const commands: string[] = [];
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    commands.push(command); assert.equal(args?.requestId, requestId);
    if (command === 'recognize_voice_input') (args?.onEvent as { onmessage(event: InlineVoiceEvent): void }).onmessage({ kind: 'listening' });
    else { assert.equal(command, 'finish_voice_input'); assert.equal(args?.cancel, false); }
    return undefined as never;
  };
  try { await recognizeInlineVoice(options(fixture.typed)); await finishInlineVoice(requestId);
    assert.deepEqual(commands, ['recognize_voice_input', 'finish_voice_input']); }
  finally { window.__TAURI_INTERNALS__.invoke = before; globalThis.requestAnimationFrame = frame; }
});

test('标识、输入框、只读、禁用、移除和帧间焦点变化均不启动识别', async () => {
  const blocked = { ...dependencies, recognize: async () => { throw Error('不应调用'); } };
  const fixture = editorFixture();
  await assert.rejects(recognizeInlineVoice({ ...options(fixture.typed), requestId: '../invalid' }, blocked), /标识/);
  await assert.rejects(recognizeInlineVoice(options(null), blocked), /可编辑/);
  for (const key of ['disabled', 'readOnly'] as const) {
    const input = editorFixture(); input.editor[key] = true;
    await assert.rejects(recognizeInlineVoice(options(input.typed), blocked), /可编辑/);
  }
  fixture.editor.isConnected = false;
  await assert.rejects(recognizeInlineVoice(options(fixture.typed), blocked), /可编辑/);
  for (const mutation of [() => { fixture.document.activeElement = null; }, () => { fixture.editor.disabled = true; },
    () => { fixture.editor.readOnly = true; }, () => { fixture.editor.isConnected = false; }]) {
    fixture.editor.disabled = false; fixture.editor.readOnly = false; fixture.editor.isConnected = true;
    await assert.rejects(recognizeInlineVoice(options(fixture.typed), { ...blocked, nextFrame: async () => mutation() }), /焦点/);
  }
});

test('提前取消或帧间取消不启动，识别中取消请求原生释放并拒绝迟到文字', async () => {
  const fixture = editorFixture(), early = new AbortController(); early.abort();
  await assert.rejects(recognizeInlineVoice(options(fixture.typed, early.signal), dependencies));
  const framed = new AbortController();
  await assert.rejects(recognizeInlineVoice(options(fixture.typed, framed.signal), { ...dependencies, nextFrame: async () => framed.abort() }));
  const controller = new AbortController(); let finished = 0, received = 0;
  let late: (event: InlineVoiceEvent) => void = () => {};
  const pending = recognizeInlineVoice({ ...options(fixture.typed, controller.signal), onEvent: () => received++ }, {
    ...dependencies, recognize: async (_id, receive) => { late = receive; controller.abort(); return new Promise(() => {}); },
    finish: async (id, cancel) => { assert.equal(id, requestId); assert.equal(cancel, true); finished++; },
  });
  await assert.rejects(pending); late({ kind: 'final', text: '迟到' });
  assert.equal(finished, 1); assert.equal(received, 0);
});

test('宿主错误、非法文字与观察器异常不会静默成功或回退其他识别服务', async () => {
  const fixture = editorFixture(); let stopped = 0;
  await assert.rejects(recognizeInlineVoice(options(fixture.typed), { ...dependencies,
    recognize: async () => { throw Error('麦克风未获授权'); } }), /未获授权/);
  for (const event of [null, {}, { kind: 'other' }, { kind: 'final', text: 2 }, { kind: 'final', text: 'x'.repeat(16001) }]) {
    await assert.rejects(recognizeInlineVoice(options(fixture.typed), { ...dependencies,
      recognize: async (_id, receive) => receive(event as never), finish: async () => { stopped++; } }), /回执无效/);
  }
  await assert.rejects(recognizeInlineVoice({ ...options(fixture.typed), onEvent: () => { throw Error('编辑器已变化'); } }, {
    ...dependencies, recognize: async (_id, receive) => receive({ kind: 'final', text: '文字' }),
  }), /编辑器已变化/);
  assert.equal(stopped, 5);
});

test('总等待时限取消宿主，停止请求失败也不允许迟到回填', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = editorFixture(); let started = false, cancelled = 0;
  const pending = recognizeInlineVoice(options(fixture.typed), { ...dependencies,
    recognize: async () => { started = true; return new Promise(() => {}); },
    finish: async () => { cancelled++; throw Error('模拟宿主已关闭'); },
  });
  while (!started) await Promise.resolve();
  context.mock.timers.tick(110_000);
  await assert.rejects(pending, /超时/); assert.equal(cancelled, 1);
  context.mock.timers.reset();
});
