import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationModeSwitch } from '../components/ConversationModeSwitch';
import { workspaceDisplayName } from '../api/firstConversation';

test('已有项目入口在两种状态下都可再次打开，忙碌时禁止切换', () => {
  for (const project of [true, false]) for (const disabled of [true, false]) {
    const html = renderToStaticMarkup(createElement(ConversationModeSwitch, { project, disabled,
      defaultPath: 'D:/Demo', onDefault: () => {}, onBrowse: () => {} }));
    assert.match(html, /选择工作目录/);
    assert.match(html, /打开已有项目/);
    assert.deepEqual([...html.matchAll(/aria-pressed="(\w+)"/g)].map(match => match[1]), [String(!project), String(project)]);
    assert.equal(html.match(/ disabled=""/g)?.length ?? 0, disabled ? 2 : 0);
  }
});

test('重复路径忽略大小写和斜杠，重名项目只显示足以区分的父级', () => {
  assert.equal(workspaceDisplayName('D:/alpha/demo', ['d:\\ALPHA\\Demo\\']), 'demo');
  assert.equal(workspaceDisplayName('D:/alpha/demo', ['D:/beta/demo']), 'alpha/demo');
  assert.equal(workspaceDisplayName('D:/alpha/src/demo', ['D:/beta/src/demo']), 'alpha/src/demo');
});
