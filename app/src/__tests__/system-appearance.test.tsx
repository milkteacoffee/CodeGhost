import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSystemAppearance } from '../components/useSystemAppearance';

test('服务端与无窗口预览使用安全深色快照，不访问window或注册监听', () => {
  function Probe() { return createElement('span', null, useSystemAppearance() ? 'dark' : 'light'); }
  assert.equal(renderToStaticMarkup(createElement(Probe)), '<span>dark</span>');
});
