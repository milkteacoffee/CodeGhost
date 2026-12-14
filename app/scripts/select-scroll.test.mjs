import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldCloseSelectOnScroll } from '../src/lib/selectScroll.ts';

test('选择器只随锚点祖先滚动关闭，不受无关对话滚动干扰', () => {
  const originalNode = globalThis.Node;
  class FixtureNode {
    constructor(parent = null) { this.parent = parent; }
    contains(target) {
      for (let current = target; current; current = current.parent) {
        if (current === this) { return true; }
      }
      return false;
    }
  }
  globalThis.Node = FixtureNode;
  try {
    const documentNode = new FixtureNode();
    const composer = new FixtureNode(documentNode);
    const trigger = new FixtureNode(composer);
    const list = new FixtureNode(composer);
    const option = new FixtureNode(list);
    const chat = new FixtureNode(documentNode);
    for (const target of [chat, new FixtureNode(chat), list, option]) {
      assert.equal(shouldCloseSelectOnScroll(target, trigger, list), false);
    }
    for (const target of [composer, documentNode, trigger, null, {}]) {
      assert.equal(shouldCloseSelectOnScroll(target, trigger, list), true);
    }
    assert.equal(shouldCloseSelectOnScroll(chat, null, list), true);
    assert.equal(shouldCloseSelectOnScroll(chat, trigger, null), false);
    assert.equal(shouldCloseSelectOnScroll(composer, trigger, null), true);
  } finally {
    if (originalNode === undefined) { delete globalThis.Node; }
    else { globalThis.Node = originalNode; }
  }
});
