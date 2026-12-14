import assert from 'node:assert/strict';
import test from 'node:test';
import { copyText } from '../api/copyText';

test('IDE复制走原生回执，错误与超时不冒称已复制；桌面保留浏览器剪贴板', async context => {
  const beforeWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const beforeNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const host = new EventTarget() as EventTarget & { codeghostPost?: (message: Record<string, unknown>) => void };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: host });
  const received: string[] = [];
  host.codeghostPost = message => {
    received.push(String(message.text));
    host.dispatchEvent(new CustomEvent('codeghost', { detail: { events: [{ type: 'reply', id: 'unrelated', error: '忽略' }] } }));
    host.dispatchEvent(new CustomEvent('codeghost', { detail: { events: [{ type: 'reply', id: message.id, error: message.text === '拒绝' ? '剪贴板不可用' : '' }] } }));
  };
  try {
    await copyText('完整代码\n最后一行'); assert.deepEqual(received, ['完整代码\n最后一行']);
    await assert.rejects(copyText('拒绝'), /不可用/);
    context.mock.timers.enable({ apis: ['setTimeout'] });
    host.codeghostPost = () => undefined;
    const timedOut = assert.rejects(copyText('等待'), /重试/); context.mock.timers.tick(5001); await timedOut; context.mock.timers.reset();
    delete host.codeghostPost;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { received.push(text); } } } });
    await copyText('桌面复制'); assert.equal(received.at(-1), '桌面复制');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    await assert.rejects(copyText('不可用'), /选择代码/);
  } finally {
    context.mock.timers.reset();
    if (beforeWindow) Object.defineProperty(globalThis, 'window', beforeWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (beforeNavigator) Object.defineProperty(globalThis, 'navigator', beforeNavigator); else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
