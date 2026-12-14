import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

type Disclosure = (initial: boolean, lifecycle: string, identity?: string) => readonly [boolean, (value: boolean) => void];
function disclosureHarness() {
  let stored: unknown;
  const exports: { useExecutionDisclosure?: Disclosure } = {};
  const code = ts.transpileModule(readFileSync(new URL('../components/useExecutionDisclosure.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(code, {
    exports,
    require: (name: string) => {
      assert.equal(name, 'react');
      return { useState: () => [stored, (value: unknown) => { stored = value; }] };
    },
    get localStorage() { assert.fail('折叠选择不能写入持久存储、历史或模型上下文'); },
  });
  return { render: exports.useExecutionDisclosure!, remount: () => { stored = undefined; } };
}

test('手动选择属于当前生命周期；结束默认收起，用户可重开且流式更新不抢选择', () => {
  const { render } = disclosureHarness();
  assert.equal(render(true, 'run:running')[0], true);
  render(true, 'run:running')[1](false);
  assert.equal(render(true, 'run:running')[0], false);
  render(true, 'run:running')[1](true);
  assert.equal(render(false, 'run:ended')[0], false, '运行中手动展开不应阻止结束自动收起');
  render(false, 'run:ended')[1](true);
  assert.equal(render(false, 'run:ended')[0], true, '结束后仍可查看完整证据');
  assert.equal(render(true, 'next:running')[0], true);
  assert.equal(render(false, 'other:failed')[0], false);
});

test('稳定身份跨卸载恢复过程、批次、工具及思考选择，会话与窗口身份互不污染', () => {
  const { render, remount } = disclosureHarness();
  for (const suffix of ['process', 'batch:read', 'entry:1', 'thinking']) {
    const identity = `window:one:session:A:run:7:${suffix}`;
    render(true, 'running', identity)[1](false);
    remount();
    assert.equal(render(true, 'running', identity)[0], false, suffix);
    assert.equal(render(true, 'running', `window:one:session:B:run:7:${suffix}`)[0], true, '同号运行不能跨会话复用');
    assert.equal(render(true, 'running', `window:two:session:A:run:7:${suffix}`)[0], true, '不同窗口身份不能互相抢选择');
    remount();
    assert.equal(render(false, 'ended', identity)[0], false);
    render(false, 'ended', identity)[1](true);
    remount();
    assert.equal(render(false, 'ended', identity)[0], true, '结束后重开证据也应跨挂保留');
    assert.equal(render(true, 'running', identity)[0], false, '结束选择不能覆盖运行选择');
  }
});

test('没有稳定身份时不建立跨挂缓存，分隔符不能让不同身份或生命周期碰撞', () => {
  const { render, remount } = disclosureHarness();
  render(true, 'running')[1](false);
  remount();
  assert.equal(render(true, 'running')[0], true);
  render(true, 'c', 'a:b')[1](false);
  remount();
  assert.equal(render(true, 'b:c', 'a')[0], true);
  assert.equal(render(true, 'c', 'a:b')[0], false);
});

test('UI-only选择缓存有256项上限；更新旧项保留最近选择并淘汰更早项', () => {
  const { render, remount } = disclosureHarness();
  for (let index = 0; index < 256; index++) {
    remount();
    render(true, 'ended', `session:${index}`)[1](false);
  }
  remount();
  assert.equal(render(true, 'ended', 'session:0')[0], false, '上限以内应保留首项');
  render(true, 'ended', 'session:0')[1](false);
  remount();
  render(true, 'ended', 'session:256')[1](false);
  remount();
  assert.equal(render(true, 'ended', 'session:0')[0], false, '最近更新的旧项仍保留');
  assert.equal(render(true, 'ended', 'session:1')[0], true, '第257项淘汰最早未更新项');
  assert.equal(render(true, 'ended', 'session:255')[0], false);
  assert.equal(render(true, 'ended', 'session:256')[0], false);
});
