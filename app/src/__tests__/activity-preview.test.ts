import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { invoke } from '@tauri-apps/api/core';
import ts from 'typescript';
import * as processes from '../api/processes';
import * as completion from '../api/taskCompletion';
import * as previewServer from '../api/previewServer';
import * as thinkingContent from '../lib/thinkingContent';
import * as runProgress from '../api/runProgress';
import { flushPersistentKv } from '../api/persistentKv';

type Node = { type: unknown; props: Record<string, any> };
type Props = { url: string; handle?: string; workspace: string };
const calls: string[] = [];
const copied: string[] = [];
const toasts: string[] = [];
let sequence = 0;
let snapshot!: processes.ProcessSnapshot;
let readStatus: () => Promise<processes.ProcessSnapshot>;
let failOpen = false;
let failCopy = false;
const clipboard = { writeText: async (url: string) => {
  if (failCopy) throw Error('clipboard unavailable');
  copied.push(url);
} };
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
  calls.push(command);
  if (command === 'persistent_kv_set') return;
  if (command === 'start_process') return { ...snapshot };
  if (command === 'process_status') return readStatus();
  if (command === 'open_local_preview_url') {
    if (failOpen) throw Error('browser unavailable');
    return;
  }
  throw Error(`Unexpected native command: ${command}`);
} } } });
const source = readFileSync(new URL('../components/DevelopmentActivity.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
} }).outputText;
function renderer(initial: Props) {
  const slots: any[] = [];
  const effects = new Map<number, { deps: unknown[]; cleanup?: () => void }>();
  const subscriptions: Array<() => void> = [];
  let cursor = 0;
  let props = initial;
  let scheduled: Array<() => void> = [];
  let updates = 0;
  const jsx = (type: unknown, attributes: Node['props']) => ({ type, props: attributes });
  const dependencies: Record<string, unknown> = {
    react: {
      memo: (component: unknown) => component,
      useState: (value: unknown) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof value === 'function' ? value() : value;
        return [slots[index], (next: unknown) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
      },
      useRef: (value: unknown) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: value };
        return slots[index];
      },
      useLayoutEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
        const index = cursor++;
        const previous = effects.get(index);
        if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
        scheduled.push(() => { previous?.cleanup?.(); effects.set(index, { deps, cleanup: effect() || undefined }); });
      },
      useSyncExternalStore: (subscribe: typeof processes.subscribeLiveProcesses, getSnapshot: typeof processes.liveProcessRevision) => {
        const index = cursor++;
        assert.equal(subscribe, processes.subscribeLiveProcesses);
        assert.equal(getSnapshot, processes.liveProcessRevision);
        if (!(index in slots)) { slots[index] = true; subscriptions.push(subscribe(() => { updates++; })); }
        return getSnapshot();
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@tauri-apps/api/core': { invoke },
    '../api/processes': processes,
    '../api/copyText': { copyText: async () => assert.fail('渲染不应写入剪贴板') },
    '../api/taskCompletion': completion,
    '../api/previewServer': previewServer,
    '../api/browserPreference': { getLoginBrowser: () => 'system' },
    '../store/store': { useToast: () => (message: string) => toasts.push(message) },
    '../data/companion': {}, '../lib/displayUnits': {}, '../lib/toolBatches': {}, '../api/sandboxState': {},
    './Tooltip': { Tooltip: 'tooltip' }, './ProcessTerminal': {}, './Icons': {}, './development-activity.css': {},
    './ReasoningMarkdown': { ReasoningDetails: 'reasoning-details' },
    './DevelopmentProcessFrame': {},
    './AssistantContent': { AssistantContent: 'assistant-content' },
    '../lib/disclosureViewport': { restoreDisclosureAnchor: () => undefined },
    '../lib/thinkingContent': thinkingContent,
    '../api/runProgress': runProgress,
    './ParallelAgentGrid': { ParallelAgentGrid: 'parallel-agent-grid' },
    './useExecutionDisclosure': {},
  };
  const exported = {} as { preview: (props: Props) => Node };
  runInNewContext(`${compiled}\nexports.preview = PreviewEntry;`, { exports: exported,
    navigator: { clipboard }, URL, console,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unisolated dependency: ${name}`);
      return dependencies[name];
    },
  });
  return {
    render(next = props) {
      props = next; cursor = 0; scheduled = [];
      const tree = exported.preview(props);
      scheduled.forEach(effect => effect());
      return tree;
    },
    unmount() { effects.forEach(effect => effect.cleanup?.()); subscriptions.forEach(unsubscribe => unsubscribe()); },
    updates: () => updates,
  };
}
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...nodes(node.props.children)];
}
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join('');
  if (value && typeof value === 'object' && 'props' in value) return text((value as Node).props.children);
  return typeof value === 'string' ? value : '';
}
function button(tree: Node, name: string): Node {
  const wrapper = nodes(tree).find(node => node.type === 'tooltip' && node.props.label === name);
  assert.ok(wrapper, `Missing action: ${name}`);
  const target = nodes(wrapper).find(node => node.type === 'button');
  assert.ok(target);
  return target;
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const count = (command: string) => calls.filter(value => value === command).length;
async function fixture(): Promise<Props> {
  snapshot = { id: `activity-preview-${++sequence}`, pid: 100 + sequence, running: true, exit_code: null,
    stdout: '', stderr: '', pty: false, rows: null, cols: null };
  readStatus = async () => ({ ...snapshot }); failOpen = false; failCopy = false;
  await processes.startProcess('fixture', [], undefined, false, undefined, undefined, 'D:/fixture');
  await flushPersistentKv(); calls.length = 0; copied.length = 0; toasts.length = 0;
  return { url: 'http://127.0.0.1:4173/', handle: processes.liveProcessHandle(snapshot.id), workspace: 'D:/fixture' };
}
async function act(ui: ReturnType<typeof renderer>, name: string) {
  button(ui.render(), name).props.onClick();
  await settle();
  return ui.render();
}

const stopped = await fixture();
snapshot.running = false;
await processes.getProcessStatus(snapshot.id);
await flushPersistentKv();
const stoppedUi = renderer(stopped);
let view = stoppedUi.render();
assert.equal(Boolean(button(view, '打开预览').props.disabled), true, '明确退出后执行记录不能再打开旧预览');
assert.equal(Boolean(button(view, '复制预览地址').props.disabled), true, '明确退出后不能把旧地址作为有效预览复制');
calls.length = 0;
await act(stoppedUi, '打开预览'); await act(stoppedUi, '复制预览地址');
assert.equal(calls.length, 0); assert.equal(copied.length, 0);
assert.match(text(view), /网页预览已停止/);
assert.ok(text(view).includes(stopped.url), '历史地址仍作为执行记录保留');
stoppedUi.unmount();

for (const name of ['打开预览', '复制预览地址']) {
  const props = await fixture(); const ui = renderer(props); ui.render();
  view = await act(ui, name);
  assert.equal(count('process_status'), 1, `${name}前只读核对一次状态`);
  assert.equal(count('open_local_preview_url'), name === '打开预览' ? 1 : 0);
  assert.deepEqual(copied, name === '复制预览地址' ? [props.url] : []);
  assert.equal(count('start_process'), 0, '入口不启动进程');
  assert.equal(Boolean(button(view, name).props.disabled), false);
  ui.unmount();
}
for (const patch of [{ handle: undefined }, { handle: 'old-history' }, { workspace: 'D:/other' },
  { url: 'https://example.invalid/' }, { url: 'http://name:secret@localhost:4173/' }]) {
  const props = { ...await fixture(), ...patch }; const ui = renderer(props);
  view = ui.render();
  assert.equal(Boolean(button(view, '打开预览').props.disabled), true);
  assert.equal(Boolean(button(view, '复制预览地址').props.disabled), true);
  await act(ui, '打开预览'); await act(ui, '复制预览地址');
  assert.equal(calls.length, 0, '历史、错项目或无效地址在桥前拒绝');
  assert.equal(copied.length, 0);
  assert.ok(nodes(view).some(node => node.props.role === 'status' && text(node)), '禁用原因常显');
  assert.ok(!text(view).includes('secret'), '拒绝带凭据的地址，不展示凭据');
  ui.unmount();
}
for (const mode of ['failure', 'pid', 'id', 'missing-state', 'exited']) {
  for (const name of ['打开预览', '复制预览地址']) {
    const props = await fixture(); const ui = renderer(props); ui.render();
    readStatus = async () => {
      if (mode === 'failure') throw Error('status unavailable');
      return { ...snapshot, ...(mode === 'pid' ? { pid: snapshot.pid + 1 } : mode === 'id' ? { id: 'other' }
        : mode === 'missing-state' ? { running: undefined } : { running: false }) } as processes.ProcessSnapshot;
    };
    view = await act(ui, name);
    assert.equal(count('process_status'), 1);
    assert.equal(count('open_local_preview_url'), 0); assert.equal(copied.length, 0);
    assert.match(text(view), mode === 'exited' ? /网页预览已停止/ : /无法确认/);
    assert.equal(processes.liveProcessState(props.handle!, props.workspace), mode === 'exited' ? 'exited' : 'running');
    ui.unmount();
  }
}
const retryProps = await fixture(); const retryUi = renderer(retryProps); retryUi.render();
readStatus = async () => { throw Error('temporary status failure'); };
await act(retryUi, '打开预览');
readStatus = async () => ({ ...snapshot });
view = await act(retryUi, '打开预览');
assert.equal(count('open_local_preview_url'), 1, '读取失败后可明确重试，无自动重试');
assert.ok(!text(view).includes('无法确认')); retryUi.unmount();

for (const change of ['url', 'handle', 'workspace', 'unmount', 'exited', 'reused-id']) {
  const props = await fixture(); const ui = renderer(props); ui.render();
  let release!: (snapshot: processes.ProcessSnapshot) => void;
  const original = { ...snapshot };
  readStatus = () => new Promise(resolve => { release = resolve; });
  button(ui.render(), '打开预览').props.onClick();
  button(ui.render(), '复制预览地址').props.onClick();
  assert.equal(count('process_status'), 1, '连续点击打开/复制共享互斥');
  if (change === 'unmount') ui.unmount();
  else if (change === 'exited') {
    readStatus = async () => ({ ...snapshot, running: false });
    await processes.getProcessStatus(snapshot.id);
    assert.equal(ui.updates(), 1, '任务结束后的退出仍通知记录入口');
  } else if (change === 'reused-id') {
    snapshot.pid++;
    await processes.startProcess('replacement', [], undefined, false, undefined, undefined, 'D:/fixture');
  } else ui.render({ ...props, ...{ url: { url: 'http://localhost:5000/' }, handle: { handle: 'replacement' },
    workspace: { workspace: 'D:/other' } }[change] });
  release(original); await settle();
  assert.equal(count('open_local_preview_url'), 0, `等待期间${change}拒绝迟到打开`);
  assert.equal(copied.length, 0);
  if (change !== 'unmount') ui.unmount();
}
const fallbackProps = await fixture(); const fallbackUi = renderer(fallbackProps); fallbackUi.render();
failOpen = true;
view = await act(fallbackUi, '打开预览');
assert.equal(copied.length, 0, '浏览器失败不能自动复制地址');
assert.match(text(view), /未能打开浏览器/);
await act(fallbackUi, '复制预览地址');
assert.deepEqual(copied, [fallbackProps.url]);
assert.equal(count('process_status'), 2, '用户明确复制时重新核对进程');
failCopy = true;
view = await act(fallbackUi, '复制预览地址');
assert.ok(text(view).includes('剪贴板不可用') || toasts.some(value => value.includes('剪贴板不可用')));
fallbackUi.unmount();
console.log('PASS 执行记录真实预览入口：打开/复制单次核验、退出订阅、历史/项目/地址保护、未知可重试、互斥、迟到结果和浏览器失败不自动复制（离线桥）');
