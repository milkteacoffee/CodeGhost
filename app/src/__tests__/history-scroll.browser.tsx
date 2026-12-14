import './interaction-performance.browser';
import type { Message } from '../data/types';

const report = { status: 'running', checks: [] as string[], errors: [] as string[],
  scope: '真实Shell、历史组件和滚动；合成历史IPC，不读用户会话、不执行模型或项目写入' };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const assert = (value: unknown, reason: string) => { if (!value) throw new Error(reason); };
const wait = async (condition: () => unknown, reason: string) => {
  const until = performance.now() + 10000;
  while (!condition()) { if (performance.now() > until) throw new Error(reason); await delay(20); }
  await frame();
};
const viewport = () => document.querySelector<HTMLDivElement>('.chat-scroll')!;
const row = (index: number) => document.querySelector<HTMLElement>(`[data-chat-message-index="${index}"]`)!;
const offset = (index: number) => row(index).getBoundingClientRect().top - viewport().getBoundingClientRect().top;
const source: Message[] = Array.from({ length: 400 }, (_, index) => ({ t: index % 2 ? 'agent' : 'user', id: `history-${index}`,
  text: index % 2 ? `## 合成历史回复 ${index}\n\n${'原始正文与执行结论保持可读，不使用空白占位。\n\n'.repeat(3)}` : `合成历史任务 ${index}` }));
const pageName = (position: number) => (Math.floor(position / 64) + 1).toString(16).padStart(64, '0');
const digest = (position: number) => (position + 100).toString(16).padStart(64, '0');
const paged = (): Message[] => source.map((message, position) => position >= 384 ? { ...message } : {
  t: message.t, id: message.id, historyRef: { sessionId: 'interaction-session-0', page: pageName(position),
    position, index: position % 64, digest: digest(position) },
});
const items = (page: string) => source.map((message, position) => ({ position, message, digest: digest(position) }))
  .filter(item => item.position < 384 && pageName(item.position) === page);
let response: 'hold' | 'fail' | 'ready' = 'hold';
const calls: string[] = [], pending: Array<() => void> = [];
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command: string, input: any) => {
  if (command === 'history_request' && input.operation === 'page') {
    calls.push(input.args.page);
    if (response === 'fail') throw new Error('合成历史读取失败');
    if (response === 'ready') return { items: items(input.args.page) };
    return new Promise(resolve => pending.push(() => resolve({ items: items(input.args.page) })));
  }
  return original(command, input);
};
const update = (messages: Message[]) => window.__interaction.dispatch({ type: 'UPDATE_MODE_SESSION',
  payload: { mode: 'work', id: 'interaction-session-0', patch: { messages, status: 'done' } } });
const upwardTo = async (index: number) => {
  const root = viewport();
  root.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }));
  root.scrollTop += offset(index) - 120;
  await frame();
};
const complete = async () => { pending.shift()?.(); await frame(); };

async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', 'Shell未就绪');
  update(paged());
  await wait(() => document.querySelectorAll('.chat-history-page').length === 1, '分页目录未呈现');
  assert(document.querySelectorAll('.assistant-turn').length === 8, '历史引用仍生成空回复容器');
  assert(!document.querySelector('.assistant-turn [data-chat-history-page]'), '分页入口仍被包在回复容器中');
  assert([...document.querySelectorAll('.chat-history-page')].every(node => node.getBoundingClientRect().height <= 64), '历史入口超过64px');
  assert(offset(384) - offset(320) <= 100, '历史入口和已加载正文之间存在超大空白');
  assert(calls.length === 0, '打开会话便自动读取所有历史页');
  report.checks.push('384条连续分页引用仅1个胶囊和8个真实回复容器，无220px空容器、无超大占位');

  await upwardTo(384);
  await wait(() => calls.length === 1 && document.querySelector('.history-load-spinner'), '上滑未自动读取最近历史页');
  assert(calls[0] === pageName(320), '不是按最近页向上读取');
  const before = offset(384);
  viewport().scrollTop -= 1; await frame();
  assert(calls.length === 1, '加载中重复发起同一页读取');
  const anchor = offset(384); await complete();
  await wait(() => !window.__interaction.read().sessions.work[0].messages[320].historyRef, '真实合并链路未替换历史页');
  assert(Math.abs(offset(384) - anchor) <= 2, `历史插入后锚点跳动：${anchor} -> ${offset(384)}`);
  assert(Math.abs(before - anchor) <= 2, '重复事件发生异常跳动');
  report.checks.push('向上滚动只读最近一页；加载时微型spinner，重复事件互斥，64条正文展开后原消息位置误差不超过2px');

  response = 'fail'; await upwardTo(320);
  await wait(() => Boolean(document.querySelector('.chat-history-page [role="alert"]')), '历史读取错误未保留');
  const failedCalls = calls.length; viewport().scrollTop -= 1; await frame();
  assert(calls.length === failedCalls, '读取失败后在后台无限重试');
  assert([...document.querySelectorAll('.chat-history-page')].every(node => node.getBoundingClientRect().height <= 64), '错误提示撑高页面');
  response = 'ready'; const retryAnchor = offset(320);
  document.querySelector<HTMLButtonElement>('.chat-history-page:has([role="alert"]) button')!.click();
  await wait(() => !window.__interaction.read().sessions.work[0].messages[256].historyRef, '手动重试未恢复');
  assert(Math.abs(offset(320) - retryAnchor) <= 2, `重试后阅读位置丢失：${retryAnchor} -> ${offset(320)}`);
  report.checks.push('失败保留来源和重试入口，不自动重试，错误行仍不超过64px，手动重试保持锚点');

  response = 'hold'; await upwardTo(256);
  await wait(() => pending.length > 0, '切换测试未开始历史读取');
  window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }); await frame();
  await complete();
  assert(window.__interaction.read().sessionId === 'interaction-session-1', '迟到记录抢回会话');
  assert(Boolean(window.__interaction.read().sessions.work[0].messages[192].historyRef), '卸载后仍替换原会话历史');
  report.checks.push('切换会话中断等待，迟到读取不覆盖新会话或原历史引用；不调用模型');

  window.__historyScrollCapture = async (theme: 'dark' | 'light') => {
    window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1', themeMode: theme } }); await frame();
    while (pending.length) await complete();
    update(paged());
    window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0' } });
    await wait(() => document.querySelectorAll('.chat-history-page').length === 1, '采证分页未恢复');
    await upwardTo(384);
    await wait(() => Boolean(document.querySelector('.history-load-spinner')), '采证加载状态未出现');
    assert(offset(384) >= -2 && offset(384) < viewport().clientHeight, '采证丢失已载入正文');
  };
  report.status = 'passed';
}

declare global {
  interface Window { __historyScrollReport?: typeof report; __historyScrollCapture: (theme: 'dark' | 'light') => Promise<void> }
}
void run().catch(error => { report.status = 'failed'; report.errors.push(String(error)); })
  .finally(() => { window.__historyScrollReport = report; });
