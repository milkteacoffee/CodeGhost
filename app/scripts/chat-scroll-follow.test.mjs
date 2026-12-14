import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { ChatScrollFollower, CHAT_SCROLL_LATEST_EVENT } from '../src/lib/chatScrollFollow.ts';

let frames;
let nextFrame;
let observers;
let originalGlobals;

class FixtureElement extends EventTarget {
  scrollTop = 0;
  scrollHeight = 2400;
  clientHeight = 600;
  clientWidth = 880;
  overflowY = 'visible';
  parentElement = null;
  editable = false;
  scrollCalls = 0;
  closest() { return this.editable ? this : null; }
  getBoundingClientRect() { return { left: 100, right: 1000, width: 900 }; }
  scrollTo({ top }) {
    this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
    this.scrollCalls += 1;
    this.dispatchEvent(new Event('scroll'));
  }
}

beforeEach(() => {
  frames = new Map(); nextFrame = 0; observers = [];
  originalGlobals = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element, ResizeObserver: globalThis.ResizeObserver };
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.Element = FixtureElement;
  globalThis.window = Object.assign(new EventTarget(), {
    requestAnimationFrame: callback => { nextFrame += 1; frames.set(nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: frame => frames.delete(frame),
    getComputedStyle: element => ({ overflowY: element.overflowY }),
  });
  globalThis.ResizeObserver = class {
    elements = []; disconnected = false;
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.elements.push(element); }
    disconnect() { this.disconnected = true; }
  };
});
afterEach(() => Object.assign(globalThis, originalGlobals));

function flushFrame() {
  const callbacks = [...frames.values()]; frames.clear();
  for (const callback of callbacks) { callback(); }
}
function emit(target, type, properties = {}) {
  target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), properties));
}
function fixture() {
  const viewport = new FixtureElement();
  const content = new FixtureElement(); content.parentElement = viewport;
  const followingRef = { current: true };
  const changes = [];
  const follower = new ChatScrollFollower({ viewport, content, followingRef,
    onFollowingChange: following => changes.push(following) });
  flushFrame(); flushFrame();
  return { viewport, content, followingRef, changes, follower };
}

test('主动返回最新立即定位，不等待长距离平滑滚动或下一动画帧', () => {
  const { viewport, followingRef, follower } = fixture();
  follower.pauseFollowing(); viewport.scrollTop = 100;
  follower.scrollToLatest();
  assert.equal(viewport.scrollTop, viewport.scrollHeight - viewport.clientHeight);
  assert.equal(followingRef.current, true);
  flushFrame();
  assert.equal(viewport.scrollTop, viewport.scrollHeight - viewport.clientHeight);
  follower.dispose();
});

test('同时观察内容和视口，增长缩放继续跟随，手动上滚暂停', () => {
  const { viewport, content, followingRef, follower } = fixture();
  assert.deepEqual(observers[0].elements, [content, viewport]);
  viewport.clientHeight -= 160;
  observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop, 1960);
  viewport.scrollHeight += 400;
  emit(viewport, 'scroll'); observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop, 2360);
  viewport.scrollTop -= 120;
  emit(viewport, 'scroll'); flushFrame();
  assert.equal(viewport.scrollTop, 2240);
  assert.equal(followingRef.current, false);
  follower.dispose();
});

test('多次布局变化合并到一帧，不逐Token触发React状态变化', () => {
  const { viewport, changes, follower } = fixture();
  const calls = viewport.scrollCalls;
  viewport.scrollHeight += 500;
  for (let index = 0; index < 500; index += 1) { observers[0].callback(); }
  assert.equal(frames.size, 1);
  flushFrame(); flushFrame();
  assert.equal(viewport.scrollCalls, calls + 1);
  assert.deepEqual(changes, []);
  follower.dispose();
});

test('向上滚轮暂停，内容增长不抢位置，到底或点击恢复', () => {
  const { viewport, followingRef, changes, follower } = fixture();
  emit(viewport, 'wheel', { deltaY: -120 });
  viewport.scrollTop -= 120; emit(viewport, 'scroll');
  viewport.scrollHeight += 200; observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop, 1680);
  assert.equal(followingRef.current, false);
  emit(viewport, 'wheel', { deltaY: -1 });
  follower.scrollToLatest(); flushFrame();
  assert.equal(viewport.scrollTop, 2000);
  emit(viewport, 'wheel', { deltaY: -100 });
  viewport.scrollTop = 1900; emit(viewport, 'scroll');
  viewport.scrollTop = 2000; emit(viewport, 'scroll');
  assert.equal(followingRef.current, true);
  assert.deepEqual(changes, [false, true, false, true]);
  follower.dispose();
});

test('空内容、向下滚轮和Ctrl缩放不暂停跟随', () => {
  const { viewport, followingRef, follower } = fixture();
  emit(viewport, 'wheel', { deltaY: 20 });
  emit(viewport, 'wheel', { deltaY: -20, ctrlKey: true });
  viewport.scrollHeight = viewport.clientHeight;
  emit(viewport, 'wheel', { deltaY: -20 });
  assert.equal(followingRef.current, true);
  follower.dispose();
});

test('显式回到最新即使无需实际滚动也通知导航清除旧选择', () => {
  const { viewport, follower } = fixture();
  let notices = 0;
  viewport.addEventListener(CHAT_SCROLL_LATEST_EVENT, () => { notices++; });
  follower.scrollToLatest(); flushFrame();
  assert.equal(notices, 1);
  follower.dispose(); follower.scrollToLatest();
  assert.equal(notices, 1, '销毁后不发送迟到通知');
});

test('任务导航显式暂停后，已经排队的跟随帧和后续输出均不抢回历史', () => {
  const { viewport, followingRef, follower } = fixture();
  viewport.scrollHeight += 500; observers[0].callback();
  follower.pauseFollowing();
  viewport.scrollTop = 120; emit(viewport, 'scroll'); flushFrame();
  assert.equal(viewport.scrollTop, 120);
  assert.equal(followingRef.current, false);
  viewport.scrollHeight += 500; observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop, 120);
  follower.scrollToLatest(); flushFrame();
  assert.equal(viewport.scrollTop, viewport.scrollHeight - viewport.clientHeight);
  follower.dispose();
});

test('内部代码或思考区自身滚动不改变外层跟随', () => {
  const { viewport, followingRef, follower } = fixture();
  const nested = new FixtureElement();
  nested.parentElement = viewport; nested.overflowY = 'auto'; nested.scrollTop = 100;
  const child = new FixtureElement(); child.parentElement = nested;
  const wheel = { deltaY: -80, target: child };
  follower.handleWheel(wheel);
  follower.handleKeyDown({ key: 'Home', target: child });
  assert.equal(followingRef.current, true);
  nested.scrollTop = 0; follower.handleWheel(wheel);
  assert.equal(followingRef.current, false);
  follower.scrollToLatest(); flushFrame();
  follower.handleWheel({ deltaY: -10, target: null });
  assert.equal(followingRef.current, false);
  follower.dispose();
});

test('键盘可暂停或恢复，编辑框与已消费快捷键不改变跟随', () => {
  const { viewport, followingRef, follower } = fixture();
  for (const key of ['Home', 'PageUp', 'ArrowUp']) {
    emit(viewport, 'keydown', { key });
    assert.equal(followingRef.current, false);
    emit(viewport, 'keydown', { key: 'End' }); flushFrame();
    assert.equal(followingRef.current, true);
  }
  emit(viewport, 'keydown', { key: ' ', shiftKey: true });
  assert.equal(followingRef.current, false);
  follower.scrollToLatest();
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    emit(viewport, 'keydown', { key: 'Home', [modifier]: true });
  }
  const prevented = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Home' });
  prevented.preventDefault(); viewport.dispatchEvent(prevented);
  viewport.editable = true; emit(viewport, 'keydown', { key: 'Home' }); viewport.editable = false;
  emit(viewport, 'keydown', { key: 'ArrowDown' });
  assert.equal(followingRef.current, true);
  follower.dispose();
});

test('拖动滚动条暂停且可回到底部，正文点击不误判', () => {
  const { viewport, followingRef, follower } = fixture();
  emit(viewport, 'pointerdown', { button: 0, clientX: 500 });
  viewport.scrollTop -= 20; emit(viewport, 'scroll'); flushFrame();
  assert.equal(followingRef.current, true);
  emit(viewport, 'pointerdown', { button: 0, clientX: 995 });
  viewport.scrollTop -= 250; emit(viewport, 'scroll');
  emit(window, 'pointerup');
  assert.equal(followingRef.current, false);
  emit(viewport, 'pointerdown', { button: 0, clientX: 105 });
  viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight; emit(viewport, 'scroll');
  emit(window, 'pointercancel');
  assert.equal(followingRef.current, true);
  emit(viewport, 'pointerdown', { button: 1, clientX: 995 });
  emit(window, 'blur');
  follower.dispose();
});

test('编辑历史消息时暂停自动跟随，候选加载不抢位置，点击最新可恢复', () => {
  const { viewport, content, followingRef, follower } = fixture();
  content.editable = true; emit(content, 'focusin');
  assert.equal(followingRef.current, false);
  viewport.scrollTop = 100; viewport.scrollHeight += 160;
  emit(viewport, 'scroll'); observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop, 100);
  follower.scrollToLatest(); flushFrame();
  assert.equal(viewport.scrollTop, viewport.scrollHeight - viewport.clientHeight);
  assert.equal(followingRef.current, true);
  follower.dispose();
});

test('销毁释放观察器、事件和待执行帧，迟到回调无副作用', () => {
  const { viewport, changes, follower } = fixture();
  viewport.scrollHeight += 150; observers[0].callback();
  const lateFrame = [...frames.values()][0];
  follower.dispose();
  assert.equal(observers[0].disconnected, true);
  assert.equal(frames.size, 0);
  const calls = viewport.scrollCalls;
  lateFrame(); observers[0].callback(); follower.scrollToLatest();
  for (const type of ['scroll', 'wheel', 'keydown', 'pointerdown']) {
    emit(viewport, type, { deltaY: -100, key: 'Home', button: 0, clientX: 995 });
  }
  emit(window, 'pointerup');
  assert.equal(viewport.scrollCalls, calls);
  assert.equal(frames.size, 0);
  assert.deepEqual(changes, []);
});

test('页面隐藏后的滚动归零不暂停，恢复可见时立即跟随最新进度', () => {
  const { viewport, follower, followingRef } = fixture();
  document.hidden = true; viewport.clientHeight = 0; viewport.scrollTop = 0;
  emit(viewport, 'scroll'); observers[0].callback(); flushFrame();
  assert.equal(followingRef.current, true);
  const calls = viewport.scrollCalls;
  viewport.scrollHeight += 800; observers[0].callback(); emit(window, 'focus'); flushFrame();
  assert.equal(viewport.scrollCalls, calls, '隐藏时不操作不可见滚动区');
  document.hidden = false; viewport.clientHeight = 600;
  emit(document, 'visibilitychange'); flushFrame();
  assert.equal(viewport.scrollTop, 2600);
  follower.dispose();
});

test('应用内切换页面保留跟随，恢复同尺寸布局及窗口焦点也能纠正旧位置', () => {
  const { viewport, follower, followingRef } = fixture();
  viewport.clientHeight = 0; viewport.scrollTop = 0; emit(viewport, 'scroll');
  assert.equal(followingRef.current, true);
  viewport.clientHeight = 600; observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop, 1800);
  viewport.scrollTop = 1500; emit(window, 'focus'); flushFrame();
  assert.equal(viewport.scrollTop, 1800, '高度未变时返回也重新定位');
  follower.dispose();
  const calls = viewport.scrollCalls; emit(window, 'focus'); emit(document, 'visibilitychange'); flushFrame();
  assert.equal(viewport.scrollCalls, calls, '卸载后返回事件无迟到副作用');
});

test('用户主动回看历史时，窗口和页面返回不得抢走位置', () => {
  const { viewport, follower, followingRef } = fixture();
  follower.pauseFollowing(); viewport.scrollTop = 120;
  document.hidden = true; emit(document, 'visibilitychange');
  document.hidden = false; emit(document, 'visibilitychange'); emit(window, 'focus');
  observers[0].callback(); flushFrame();
  assert.equal(viewport.scrollTop,120); assert.equal(followingRef.current,false);
  follower.scrollToLatest(); flushFrame(); assert.equal(viewport.scrollTop,1800);
  follower.dispose();
});

test('在不可见界面初始化时保留跟随意图，首次显示再定位', () => {
  document.hidden = true;
  const {viewport,follower,followingRef}=fixture();
  assert.equal(viewport.scrollCalls,0);assert.equal(followingRef.current,true);
  document.hidden=false;emit(document,'visibilitychange');flushFrame();
  assert.equal(viewport.scrollTop,1800);follower.dispose();
});
