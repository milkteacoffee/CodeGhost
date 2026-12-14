import assert from 'node:assert/strict';
import test from 'node:test';
import { AutoSaveQueue, MODEL_AUTO_SAVE_DELAY_MS } from '../api/autoSaveQueue';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };

test('模型配置静默10秒才保存，持续输入重置计时，只落最后一稿', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const writes: string[] = [];
  const queue = new AutoSaveQueue(() => {}, MODEL_AUTO_SAVE_DELAY_MS);
  queue.schedule('first', async () => { writes.push('first'); });
  context.mock.timers.tick(9999); await settle(); assert.deepEqual(writes, []);
  queue.schedule('last', async () => { writes.push('last'); });
  context.mock.timers.tick(9999); await settle(); assert.deepEqual(writes, []);
  context.mock.timers.tick(1); await settle(); assert.deepEqual(writes, ['last']);
});

test('保存中产生的新稿保留自身10秒期限，不被旧保存回执提前排空', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const writes: string[] = [], states: string[] = []; let finish!: () => void;
  const queue = new AutoSaveQueue(status => states.push(status), MODEL_AUTO_SAVE_DELAY_MS);
  queue.schedule('first', async () => { writes.push('first'); await new Promise<void>(resolve => { finish = resolve; }); });
  context.mock.timers.tick(10000); await settle();
  queue.schedule('next', async () => { writes.push('next'); });
  context.mock.timers.tick(3000); finish(); await settle();
  assert.deepEqual(writes, ['first']); assert.equal(states.at(-1), 'pending');
  context.mock.timers.tick(6999); await settle(); assert.deepEqual(writes, ['first']);
  context.mock.timers.tick(1); await settle(); assert.deepEqual(writes, ['first', 'next']);
});

test('关闭或切页可提前保存，等待在途稿后强制保存最新稿且不并发写入', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const writes: string[] = []; let finish!: () => void;
  const queue = new AutoSaveQueue(() => {}, MODEL_AUTO_SAVE_DELAY_MS);
  queue.schedule('one', async () => { writes.push('one'); await new Promise<void>(resolve => { finish = resolve; }); });
  context.mock.timers.tick(10000); await settle();
  queue.schedule('two', async () => { writes.push('two'); });
  const closing = queue.flush(); assert.deepEqual(writes, ['one']);
  finish(); assert.equal(await closing, true); assert.deepEqual(writes, ['one', 'two']);
  context.mock.timers.tick(30000); await settle(); assert.deepEqual(writes, ['one', 'two']);
});

test('模型10秒与其他偏好300毫秒同队列隔离，快速偏好不提前保存模型', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const writes: string[] = []; const queue = new AutoSaveQueue(() => {});
  queue.schedule('model', async () => { writes.push('model'); }, 'provider', MODEL_AUTO_SAVE_DELAY_MS);
  queue.schedule('theme', async () => { writes.push('theme'); }, 'appearance');
  context.mock.timers.tick(300); await settle(); assert.deepEqual(writes, ['theme']);
  context.mock.timers.tick(9699); await settle(); assert.deepEqual(writes, ['theme']);
  context.mock.timers.tick(1); await settle(); assert.deepEqual(writes, ['theme', 'model']);
});

test('新稿在旧稿保存失败后仍等待自身期限，旧错误不能覆盖新输入', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let fail!: (cause: Error) => void; const writes: string[] = [];
  const queue = new AutoSaveQueue(() => {}, MODEL_AUTO_SAVE_DELAY_MS);
  queue.schedule('old', async () => { await new Promise<void>((_resolve, reject) => { fail = reject; }); });
  context.mock.timers.tick(10000); await settle();
  queue.schedule('fixed', async () => { writes.push('fixed'); });
  fail(new Error('旧稿失败')); await settle(); assert.deepEqual(writes, []);
  context.mock.timers.tick(10000); await settle(); assert.deepEqual(writes, ['fixed']); assert.equal(await queue.flush(), true);
});

test('校验失败阻止关闭、不自动重试；用户修正或显式重试恢复', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let attempts = 0, fail = true; const states: string[] = [];
  const queue = new AutoSaveQueue(status => states.push(status), MODEL_AUTO_SAVE_DELAY_MS);
  queue.schedule('draft', async () => { attempts++; if (fail) throw new Error('无效地址'); });
  assert.equal(await queue.flush(), false); assert.equal(states.at(-1), 'error');
  context.mock.timers.tick(50000); await settle(); assert.equal(attempts, 1);
  assert.equal(await queue.flush(), false); fail = false;
  assert.equal(await queue.retry(), true); assert.equal(attempts, 2);
  queue.schedule('draft', async () => { throw new Error('不能重复写入'); });
  assert.equal(await queue.flush(), true);
});

// 执行生产删除处理器，队列仍使用真实AutoSaveQueue，不以源码正则代替异步顺序断言。
const modelsSource = readFileSync(new URL('../components/ModalModels.tsx', import.meta.url), 'utf8');
const modelsAst = ts.createSourceFile('ModalModels.tsx', modelsSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let deleteHandler: ts.Expression | undefined;
function findDelete(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(modelsAst) === 'deleteRelay') deleteHandler = node.initializer;
  ts.forEachChild(node, findDelete);
}
findDelete(modelsAst); assert.ok(deleteHandler);
const deleteCode = ts.transpileModule(`globalThis.removeRelay = ${deleteHandler.getText(modelsAst)}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2023 },
}).outputText;
function deletionFixture() {
  const events: string[] = [], notices: string[] = [];
  const stored = new Set(['oneapi-target']);
  const snapshot = { mmProvider: 'oneapi-target' };
  const queue = new AutoSaveQueue(() => {}, MODEL_AUTO_SAVE_DELAY_MS);
  const box = { state: { mmProvider: 'oneapi-target', providerId: '' }, busy: false, rootId: 'oneapi-target',
    deletingRef: { current: false }, providerIdRef: { current: 'oneapi-target' }, runTokenRef: { current: 1 },
    getAppSnapshot: () => snapshot, window: { confirm: () => true },
    listRelayGroupIds: () => ['oneapi-target'], getProviderOverride: () => ({}), getProviderConnectionName: () => '合成连接',
    setDeleting: (value: boolean) => events.push('deleting:' + value), toast: (value: string) => notices.push(value),
    autoSave: { flush: () => queue.flush() },
    setApiKey: async (id: string, key: string) => { events.push('key:' + key); assert.equal(id, 'oneapi-target'); },
    removeCustomRelay: (id: string) => { events.push('delete'); stored.delete(id); },
    flushPersistentKv: async () => { events.push('disk'); }, listCustomRelayIds: () => [...stored],
    setCustomRelayIds: () => {}, setRouting: () => {}, getModelRoutingConfig: () => ({}),
    dispatch: () => { events.push('dispatch'); }, removeRelay: undefined as unknown as () => Promise<void>,
  };
  vm.runInNewContext(deleteCode, box);
  return { box, queue, stored, events, notices, snapshot };
}

test('编辑后立即删除先保存最后一稿，删除后10秒与离开均不能复活连接', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const f = deletionFixture();
  f.queue.schedule('draft', async () => { f.events.push('save'); f.stored.add('oneapi-target'); });
  await f.box.removeRelay();
  assert.deepEqual(f.events, ['deleting:true', 'save', 'key:', 'delete', 'disk', 'dispatch', 'deleting:false']);
  context.mock.timers.tick(20000); await settle();
  assert.equal(await f.queue.flush(), true); assert.equal(f.stored.has('oneapi-target'), false);
});

test('待保存草稿失败不删除配置或密钥，修正后可再次删除', async () => {
  const f = deletionFixture();
  f.queue.schedule('invalid', async () => { throw new Error('合成校验失败'); });
  await f.box.removeRelay();
  assert.deepEqual(f.events, ['deleting:true', 'deleting:false']);
  assert.equal(f.stored.has('oneapi-target'), true); assert.equal(f.box.deletingRef.current, false);
  f.queue.schedule('fixed', async () => { f.events.push('fixed'); });
  await f.box.removeRelay(); assert.equal(f.stored.has('oneapi-target'), false);
});

test('删除等待在途保存并排空新稿，重复删除不重入', async () => {
  const f = deletionFixture(); let finish!: () => void;
  f.queue.schedule('old', async () => { f.events.push('old'); await new Promise<void>(resolve => { finish = resolve; }); });
  const saving = f.queue.flush();
  f.queue.schedule('latest', async () => { f.events.push('latest'); });
  const deleting = f.box.removeRelay(); await f.box.removeRelay();
  assert.equal(f.events.includes('delete'), false); finish(); await saving; await deleting;
  assert.ok(f.events.indexOf('latest') < f.events.indexOf('delete'));
  assert.equal(f.events.filter(event => event === 'delete').length, 1);
});

const enhancementSource = readFileSync(new URL('../components/PromptEnhancementSettings.tsx', import.meta.url), 'utf8');
const enhancementAst = ts.createSourceFile('PromptEnhancementSettings.tsx', enhancementSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const enhancementHook = enhancementAst.statements.find((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'useEnhancementSettings');
assert.ok(enhancementHook);
const enhancementCode = ts.transpileModule(`${enhancementHook.getText(enhancementAst)}; globalThis.renderHook = useEnhancementSettings;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2023 },
}).outputText;
function enhancementFixture() {
  type Settings = { template: string; model?: { providerId: string; model: string } };
  let disk: Settings = { template: '{{prompt}}' };
  const writes: Settings[] = [], effects: Array<() => void> = [], slots: unknown[] = [], listeners = new Set<() => void>();
  let cursor = 0, initialized = false;
  const queue = new AutoSaveQueue(() => {}, MODEL_AUTO_SAVE_DELAY_MS);
  const autoSave = { status: 'idle', error: '', schedule: queue.schedule.bind(queue), flush: queue.flush.bind(queue), retry: queue.retry.bind(queue) };
  const box = { MODEL_AUTO_SAVE_DELAY_MS, SETTINGS_CHANGED: 'codeghost:enhancement-settings-changed', Error,
    useState: (initial?: unknown) => { const index = cursor++; if (!initialized) slots[index] = initial;
      return [slots[index], (next: unknown) => { slots[index] = next; }]; },
    useRef: (initial: unknown) => { const index = cursor++; if (!initialized) slots[index] = { current: initial }; return slots[index]; },
    useEffect: (effect: () => void) => { cursor++; if (!initialized) effects.push(effect); }, useAutoSave: () => autoSave,
    readPromptEnhancementSettings: async () => structuredClone(disk),
    savePromptEnhancementSettings: async (next: Settings, expected: Settings) => {
      assert.deepEqual(expected, disk, '外端前像不匹配必须拒绝，不能静默覆盖');
      disk = structuredClone(next); writes.push(disk); return disk;
    },
    window: { addEventListener: (_name: string, fn: () => void) => listeners.add(fn), removeEventListener: () => {},
      dispatchEvent: () => { for (const listener of listeners) listener(); } }, Event: class {},
    renderHook: undefined as unknown as (props: object) => { value: Settings; schedule: (next: Settings) => void; flush: () => Promise<boolean>; retry: () => Promise<boolean> },
  };
  vm.runInNewContext(enhancementCode, box);
  const render = () => { cursor = 0; const state = box.renderHook({}); initialized = true;
    for (const effect of effects.splice(0)) effect(); return state; };
  return { render, writes, read: () => disk, external: (next: Settings) => { disk = next; box.window.dispatchEvent(); } };
}

test('增强卡与抽屉共享边界：10秒内连续改模型只保存最后一稿，关闭可提前保存', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const f = enhancementFixture(); f.render(); await settle();
  let state = f.render();
  state.schedule({ template: state.value.template, model: { providerId: 'fixture', model: 'card-model' } });
  state = f.render(); assert.equal(state.value.model?.model, 'card-model', '抽屉读取同一未保存草稿');
  state.schedule({ template: state.value.template, model: { providerId: 'fixture', model: 'drawer-model' } });
  context.mock.timers.tick(9999); await settle(); assert.equal(f.writes.length, 0);
  context.mock.timers.tick(1); await settle();
  assert.equal(f.writes.length, 1); assert.equal(f.read().model?.model, 'drawer-model');
  state = f.render(); state.schedule({ template: '卡片模板：{{prompt}}', model: state.value.model });
  state = f.render(); state.schedule({ template: state.value.template });
  assert.equal(await state.flush(), true); assert.equal(f.read().template, '卡片模板：{{prompt}}');
  assert.equal(f.read().model, undefined); assert.equal(f.writes.length, 2);
});

test('共享增强队列仍拒绝真正外端CAS冲突，保留草稿且重试不能覆盖', async () => {
  const f = enhancementFixture(); f.render(); await settle();
  const state = f.render(); state.schedule({ template: '本地草稿：{{prompt}}' });
  f.external({ template: '外端修改：{{prompt}}' }); await settle();
  assert.equal(await state.flush(), false); assert.equal(await state.retry(), false);
  assert.equal(f.read().template, '外端修改：{{prompt}}'); assert.equal(f.writes.length, 0);
  assert.equal(f.render().value.template, '本地草稿：{{prompt}}');
});

test('模型设置的顶部卡和抽屉实际包在同一增强边界，入口不创建独立队列', () => {
  const boundary = modelsSource.indexOf('<PromptEnhancementSettingsBoundary');
  const end = modelsSource.indexOf('</PromptEnhancementSettingsBoundary>');
  assert.ok(boundary > 0 && end > boundary);
  for (const name of ['<PromptEnhancementSettingsCard', '<ModelSettingsDrawer']) {
    assert.ok(modelsSource.indexOf(name, boundary) < end && modelsSource.indexOf(name, boundary) > boundary);
  }
  const card = enhancementSource.slice(enhancementSource.indexOf('export function PromptEnhancementSettingsCard'), enhancementSource.indexOf('function StandaloneEnhancementSettingsCard'));
  const choice = enhancementSource.slice(enhancementSource.indexOf('export function PromptEnhancementModelChoice'), enhancementSource.indexOf('function StandaloneEnhancementModelChoice'));
  for (const entry of [card, choice]) { assert.match(entry, /useContext\(EnhancementContext\)/); assert.doesNotMatch(entry, /useEnhancementSettings\(/); }
});

test('保存期间换供应商或切走再回来不删除旧供应商，不污染新选择', async () => {
  for (const roundtrip of [false, true]) {
    const f = deletionFixture(); let finish!: () => void;
    f.queue.schedule('waiting', async () => { await new Promise<void>(resolve => { finish = resolve; }); });
    const deleting = f.box.removeRelay();
    f.snapshot.mmProvider = 'oneapi-other'; f.box.providerIdRef.current = 'oneapi-other'; f.box.runTokenRef.current++;
    if (roundtrip) { f.snapshot.mmProvider = 'oneapi-target'; f.box.providerIdRef.current = 'oneapi-target'; f.box.runTokenRef.current++; }
    finish(); await deleting;
    assert.equal(f.events.includes('delete'), false); assert.equal(f.events.includes('key:'), false);
    assert.equal(f.events.includes('dispatch'), false); assert.equal(f.stored.has('oneapi-target'), true);
  }
});
