import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Message, Session } from '../data/types';
import { conversationBlocks, classifyMessageContent } from '../lib/conversationBlocks';
import { captureHistoryAnchor, restoreHistoryAnchor } from '../lib/chatHistoryViewport';
import { abortable, createRequestDeadline } from '../api/requestDeadline';

const reference = { sessionId: 'fixture', page: 'a'.repeat(64), index: 0, position: 0, digest: 'b'.repeat(64) };
const session = { id: 'fixture', workspacePath: 'D:/fixture', messages: [] } as unknown as Session;

test('分类仍保留思考、工具过程和结论，不因历史分组改变既有语义', () => {
  assert.equal(classifyMessageContent({ t: 'thinking' }), 'thinking');
  for (const t of ['activity', 'tools', 'plan', 'steps'] as const) assert.equal(classifyMessageContent({ t }), 'process');
  for (const t of ['text', 'done', 'agent', 'error', 'user'] as const) assert.equal(classifyMessageContent({ t }), 'conclusion');
});

test('4096条连续分页目录只生成一个最近页入口，不生成空白回复容器或改变原始索引', () => {
  const messages: Message[] = Array.from({ length: 4096 }, (_, index) => ({ t: index % 2 ? 'agent' : 'user',
    historyRef: { ...reference, page: Math.floor(index / 64).toString(16).padStart(64, '0'), index: index % 64, position: index } }));
  const original = structuredClone(messages);
  const blocks = conversationBlocks(messages);
  assert.equal(blocks.length, 1);
  assert.ok(blocks.every(block => block.kind === 'history' && block.items.length === 1));
  assert.equal(blocks[0].key, 0); assert.equal(blocks[0].items[0].index, 4032);
  assert.deepEqual(messages, original);
  const loaded: Message = { t: 'agent', text: '真实正文' };
  const mixed = conversationBlocks([messages[0], loaded, messages[1], { ...messages[1], historyRef: { ...reference, sessionId: 'other' } }]);
  assert.deepEqual(mixed.map(block => block.kind), ['assistant', 'history', 'history']);
  assert.equal(mixed[0].continuation?.sameTurn, true, '同turn缺失用户正文只给原assistant续读入口，不造新回复');
  assert.equal(mixed[0].continuation?.reference.position, 0);
  assert.equal(mixed[0].items[0].index, 1, '仍使用未重编号的原消息位置');
});

test('历史入口为紧凑胶囊，保留来源位置与64条边界，不使用通用卡片高度', () => {
  const fixture = pageHarness({ noRoot: true });
  const html = renderToStaticMarkup(fixture.render());
  assert.match(html, /history-load-pill/); assert.match(html, /↑ 加载更早记录/);
  assert.match(html, /载入第 1 条起的较早记录（最多64条）/);
  assert.doesNotMatch(html, /class="card|padding-top|style="height/);
  const css = readFileSync(new URL('../components/history-page.css', import.meta.url), 'utf8');
  assert.match(css, /height: 64px/); assert.match(css, /max-height: 64px/); assert.match(css, /prefers-reduced-motion/);
  const design = readFileSync(new URL('../design.css', import.meta.url), 'utf8');
  assert.doesNotMatch(design, /\.assistant-turn\s*\{[^}]*content-visibility: auto/);
  assert.equal(fixture.stats().requests, 0); fixture.dispose();
});

function geometry() {
  const viewport = { scrollTop: 800, getBoundingClientRect: () => ({ top: 100, bottom: 700 }) };
  const rows = [{ dataset: { chatMessageIndex: 'bad' }, getBoundingClientRect: () => ({ top: 0, bottom: 20, height: 20 }) },
    { dataset: { chatMessageIndex: '1' }, getBoundingClientRect: () => ({ top: 20, bottom: 90, height: 70 }) },
    { dataset: { chatMessageIndex: '2' }, getBoundingClientRect: () => ({ top: 80, bottom: 180, height: 100 }) },
    { dataset: { chatMessageIndex: '3' }, getBoundingClientRect: () => ({ top: 200, bottom: 300, height: 100 }) }];
  const content = { querySelectorAll: () => rows, querySelector: (selector: string) => rows.find(row => selector.includes(`="${row.dataset.chatMessageIndex}"`)) };
  return { viewport, rows, content };
}

test('按可见消息的实际位移保持锚点，原生已补偿、缺失及非有限坐标不会重复跳动', () => {
  const { viewport, rows, content } = geometry();
  const anchor = captureHistoryAnchor(viewport as any, content as any);
  assert.deepEqual(anchor, { index: 2, offset: -20 });
  rows[2].getBoundingClientRect = () => ({ top: 1080, bottom: 1180, height: 100 });
  restoreHistoryAnchor(viewport as any, content as any, anchor); assert.equal(viewport.scrollTop, 1800);
  rows[2].getBoundingClientRect = () => ({ top: 80, bottom: 180, height: 100 });
  restoreHistoryAnchor(viewport as any, content as any, anchor); assert.equal(viewport.scrollTop, 1800);
  restoreHistoryAnchor(viewport as any, content as any); restoreHistoryAnchor(viewport as any, content as any, { index: 999, offset: 0 });
  rows[2].getBoundingClientRect = () => ({ top: NaN, bottom: NaN, height: 100 });
  restoreHistoryAnchor(viewport as any, content as any, anchor); assert.equal(viewport.scrollTop, 1800);
  assert.equal(captureHistoryAnchor(viewport as any, { querySelectorAll: () => [] } as any), undefined);
});

test('可见正文优先于分页按钮作为锚点；仅按钮可见时仍保留读取位置', () => {
  const { viewport, content, rows } = geometry();
  Object.assign(rows[2].dataset, { chatHistoryPage: 'page' });
  assert.deepEqual(captureHistoryAnchor(viewport as any, content as any), { index: 3, offset: 100 });
  rows[3].getBoundingClientRect = () => ({ top: 800, bottom: 900, height: 100 });
  assert.deepEqual(captureHistoryAnchor(viewport as any, content as any), { index: 2, offset: -20 });
});

function hooks() {
  const cells: any[] = []; let cursor = 0;
  const effects: Array<() => void> = [];
  const react = {
    useRef(value: unknown) { const index = cursor++; cells[index] ??= { current: value }; return cells[index]; },
    useState(value: unknown) { const index = cursor++; if (!(index in cells)) cells[index] = value;
      return [cells[index], (next: unknown) => { cells[index] = next; }]; },
    useEffect(effect: () => (() => void) | void, deps: unknown[]) {
      const index = cursor++, old = cells[index];
      if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) effects.push(() => {
        old?.cleanup?.(); cells[index] = { deps, cleanup: effect() };
      });
    },
  };
  return { react, begin: () => { cursor = 0; }, flush: () => { for (const effect of effects.splice(0)) effect(); },
    dispose: () => { for (const cell of cells) cell?.cleanup?.(); } };
}

function pageHarness(options: { timeout?: number; noObserver?: boolean; noRoot?: boolean } = {}) {
  const engine = hooks(); let requests = 0, loaded = 0, pinned = 0;
  let resolve!: (items: unknown[]) => void, reject!: (error: Error) => void;
  const operation = new Promise<unknown[]>((yes, no) => { resolve = yes; reject = no; });
  class Viewport extends EventTarget { scrollTop = 100; getBoundingClientRect() { return { top: 0, bottom: 500 }; } }
  const viewport = new Viewport(), scrollRef = { current: options.noRoot ? null : viewport };
  const target = { getBoundingClientRect: () => ({ top: 20, bottom: 50 }) };
  let observer: any;
  class Observer { disconnected = false; constructor(public callback: (rows: unknown[]) => void) { observer = this; }
    observe() {} disconnect() { this.disconnected = true; } }
  const exports: any = {};
  const filename = fileURLToPath(new URL('../components/HistoryPage.tsx', import.meta.url));
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, inlineSourceMap: true, inlineSources: true },
  }).outputText;
  runInNewContext(code, { exports, AbortController, IntersectionObserver: options.noObserver ? undefined : Observer,
    require: (name: string) => name === 'react' ? engine.react : name === 'react/jsx-runtime' ? jsx
      : name.endsWith('historyStore') ? { loadHistoryPage: () => { requests++; return operation; } }
      : name.endsWith('historyPaging') ? { pinViewedHistoryPage: () => { pinned++; } }
      : name.endsWith('requestDeadline') ? { abortable, createRequestDeadline: (ms: number, signal: AbortSignal, reason: Error) => {
        assert.equal(ms, 15000); return createRequestDeadline(options.timeout ?? ms, signal, reason);
      } } : {} }, { filename });
  const render = (source = session, onLoaded = () => { loaded++; }) => {
    engine.begin(); const tree = exports.HistoryPage({ session: source, reference, scrollRef, autoLoad: true, onLoaded });
    tree.props.ref.current = target; engine.flush(); return tree;
  };
  const click = () => render().props.children[0].props.onClick();
  const scroll = (top: number) => { viewport.scrollTop = top; viewport.dispatchEvent(new Event('scroll')); };
  return { render, click, scroll, resolve, reject, dispose: engine.dispose, visible: () => observer?.callback([{ isIntersecting: true }]),
    stats: () => ({ requests, loaded, pinned }), disconnected: () => observer?.disconnected };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('上滑且入口进入视口才自动读取；初始可见与向下滚动不发起读取，重复事件只读一次', async () => {
  const fixture = pageHarness(); fixture.render(); fixture.visible(); fixture.scroll(120);
  assert.equal(fixture.stats().requests, 0);
  fixture.scroll(110); fixture.click(); fixture.scroll(100);
  assert.equal(fixture.stats().requests, 1);
  const loading = renderToStaticMarkup(fixture.render()); assert.match(loading, /history-load-spinner/); assert.match(loading, /载入中/);
  fixture.resolve([]); await settle(); assert.deepEqual(fixture.stats(), { requests: 1, loaded: 1, pinned: 1 });
  fixture.dispose(); assert.equal(fixture.disconnected(), true);
});

test('无IntersectionObserver时滚动回退仍可用；失败不会自动重试，手动重试保留错误和来源', async () => {
  const fixture = pageHarness({ noObserver: true }); fixture.render(); fixture.scroll(90);
  fixture.reject(new Error('合成历史校验失败')); await settle();
  assert.match(renderToStaticMarkup(fixture.render()), /合成历史校验失败/);
  fixture.scroll(80); assert.equal(fixture.stats().requests, 1);
  fixture.click(); await settle(); assert.equal(fixture.stats().requests, 2); fixture.dispose();
});

test('超时、卸载及会话切换都不让迟到历史覆盖新页面', async () => {
  const timeout = pageHarness({ timeout: 1, noRoot: true }); timeout.render(); timeout.click(); await settle();
  assert.match(renderToStaticMarkup(timeout.render()), /超过15秒/); timeout.resolve([]); await settle();
  assert.equal(timeout.stats().loaded, 0); timeout.dispose();
  const removed = pageHarness(); removed.render(); removed.click(); removed.dispose(); removed.resolve([]); await settle();
  assert.equal(removed.stats().loaded, 0);
  const switched = pageHarness(); switched.render(); switched.click(); switched.render({ ...session, id: 'different' }); switched.resolve([]); await settle();
  assert.equal(switched.stats().loaded, 0); switched.dispose();
});

test('分页提交前后只恢复同一会话和相同消息身份的锚点', () => {
  const engine = hooks(); const exports: any = {}; let restored = 0;
  const filename = fileURLToPath(new URL('../components/useHistoryViewport.ts', import.meta.url));
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, inlineSourceMap: true, inlineSources: true },
  }).outputText;
  runInNewContext(code, { exports, require: (name: string) => name === 'react' ? { ...engine.react, useLayoutEffect: engine.react.useEffect }
    : { captureHistoryAnchor: () => ({ index: 0, offset: 20 }), restoreHistoryAnchor: () => { restored++; } } }, { filename });
  const row: Message = { t: 'agent', text: '当前阅读' }, scroll = { current: {} }, content = { current: {} };
  const render = (key: string, messages: Message[]) => {
    engine.begin(); const preserve = exports.useHistoryViewport(key, messages, scroll, content); engine.flush(); return preserve;
  };
  render('one', [row])([row]); render('one', [row]); assert.equal(restored, 1);
  render('one', [row])([row]); render('other', [row]); assert.equal(restored, 1);
  render('one', [row])([row]); render('one', [{ ...row }]); assert.equal(restored, 1);
  render('one', [row])([]); render('one', []); assert.equal(restored, 1);
});
