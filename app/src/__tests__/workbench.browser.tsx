import './interaction-performance.browser';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { useCompanionCalendar } from '../components/useCompanionCalendar';
import { appendUsage, USAGE_LEDGER_KEY } from '../api/usageLedger';
import { persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { calendarNotices } from '../api/workbenchCalendar';
import { addWorkbenchTodo, celebrateWithCompanion, parseWorkbench, setWorkbenchCelebrations, WORKBENCH_KEY } from '../api/workbenchState';

const report = { status: 'running', checks: [] as string[], errors: [] as string[],
  scope: '真实React/Shell/Chrome；合成年度记录、会话与原生KV，剪贴板显式离线Mock，无用户数据或真实模型请求' };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const assert = (condition: unknown, message: string) => { if (!condition) { throw new Error(message); } };
const wait = async (condition: () => unknown, message: string) => {
  const deadline = performance.now() + 10000;
  while (!condition()) { if (performance.now() > deadline) { throw new Error(message); } await delay(30); }
  await delay(60);
};
const find = <T extends HTMLElement>(selector: string, text = '') => {
  const item = [...document.querySelectorAll<T>(selector)].find(node => node.textContent?.includes(text));
  if (!item) { throw new Error('缺少元素：' + selector + ' ' + text); } return item;
};
let setProbe: (state: { busy: boolean; greetings: boolean }) => void;
export function CalendarProbe() {
  const [settings, update] = useState({ busy: true, greetings: true });
  setProbe = update;
  const cue = useCompanionCalendar(settings.busy, settings.greetings);
  return <output id="calendar-probe" onClick={cue.dismiss}>{cue.notice?.speech ?? ''}</output>;
}
async function run() {
  // 页面功能回归先载入完整动态模块，开发服务器冷编译单独留在启动证据中。
  await Promise.all([import('../components/PersonalWorkbench'), import('../components/Modals')]);
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', 'Shell未载入');
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host); root.render(<CalendarProbe />);
  await wait(() => !!setProbe, '精灵探针未载入');
  const festival = calendarNotices(new Date(2026, 9, 24), false)[0];
  celebrateWithCompanion(festival);
  await delay(80);
  assert(!find('#calendar-probe').textContent, '任务运行时精灵抢占展示');
  setProbe!({ busy: false, greetings: true });
  await wait(() => find('#calendar-probe').textContent?.includes('放放假'), '空闲时没有继续节日问候');
  find('#calendar-probe').click();
  setProbe!({ busy: false, greetings: false });
  await delay(80); celebrateWithCompanion(festival); await delay(80);
  assert(!find('#calendar-probe').textContent, '关闭主动问候后仍自动展示');
  celebrateWithCompanion(festival, true);
  await wait(() => find('#calendar-probe').textContent?.includes('1024'), '手动互动被主动问候开关禁止');
  root.unmount(); host.remove();
  report.checks.push('精灵忙碌排队、空闲续接、主动问候关闭和手动互动优先');

  assert(!document.querySelector('[aria-label="打开我的工作台"]'), '顶部仍有重复工作台入口');
  assert(!document.querySelector('.cg-workspace-navigation [aria-label="我的工作台"]'), '侧栏仍有重复工作台入口');
  let clipboard = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => { clipboard = text; },
  } });
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: { status: 'run' } } });
  await delay(100);

  const previousYear = new Date().getFullYear() - 1;
  const ledger = appendUsage({ entries: [], expiredRequests: 0, omittedRequests: 0 },
    { providerId: 'fixture', model: 'fixture', outcome: 'success', probe: false, durationMs: 1,
      usage: { inputTokens: 1000, outputTokens: 200 } }, 'development', undefined, null, +new Date(previousYear, 5, 10));
  persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify(ledger));
  await addWorkbenchTodo('合成旧待办：保留原有记录');
  await flushPersistentKv();
  await delay(100); window.dispatchEvent(new Event('focus')); await delay(100);
  assert(!document.querySelector('[aria-label="节日与年度提醒"]'), '运行任务时显示了年度提醒');
  window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'general' } });
  await wait(() => document.querySelector('[role="dialog"]'), '合成设置弹窗未打开');
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: { status: 'done' } } });
  await delay(120);
  assert(!document.querySelector('[aria-label="节日与年度提醒"]'), '已有弹窗时没有延后提醒');
  window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: false } });
  await wait(() => !document.querySelector('[role="dialog"]'), '合成设置弹窗未关闭');
  find<HTMLElement>('#chatInput').focus();
  await wait(() => document.querySelector('[aria-label="节日与年度提醒"]'), '有去年记录却没有补发年度回顾');
  find<HTMLButtonElement>('.workbench-notice button', '查看年度回顾').click();
  await wait(() => document.querySelector('.personal-workbench'), '年度入口未打开工作台');
  assert(find('#workbench-year-title').textContent?.includes(String(previousYear)), '没有打开正确年度');
  assert(document.querySelectorAll('.workbench-months > div').length === 12, '月度足迹不完整');
  assert(find('.workbench-year').textContent?.includes('部分本地记录'), '升级数据完整性没有明确标注');
  assert(!document.querySelector('.workbench-notice'), '工作台打开时提醒没有收起');
  assert(!document.querySelector('.workbench-todo-form, .workbench-recent, .workbench-shortcuts'), '仍有默认待办表单或重复会话/快捷入口');
  const legacy = find<HTMLDetailsElement>('.workbench-legacy');
  assert(!legacy.open, '旧待办没有默认折叠');
  legacy.querySelector<HTMLElement>('summary')!.click();
  find<HTMLButtonElement>('.workbench-legacy button', '复制旧待办').click();
  await wait(() => clipboard.includes('合成旧待办'), '旧待办没有完整复制');
  assert(JSON.parse(clipboard).todos[0].text === '合成旧待办：保留原有记录', '复制内容改变了旧待办');
  find<HTMLInputElement>('.workbench-todos input').click();
  await wait(() => document.querySelector('.workbench-todos .is-complete'), '完成状态未保存');
  assert(parseWorkbench(persistentStorage.getItem(WORKBENCH_KEY)).todos.length === 1, '旧记录被自动删除');
  persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify({ ...ledger, annualCoding: { privateMarker: 'do-not-render' } }));
  await flushPersistentKv();
  await wait(() => document.querySelector('.workbench-year [role="alert"]'), '年度损坏未显示独立错误');
  assert(find('.workbench-year [role="alert"]').textContent?.includes('合法用量明细和费用预算仍照常处理'), '未说明辅助故障边界');
  assert(!find('.workbench-year').textContent?.includes('do-not-render'), '原始损坏内容被直接展示');
  assert(!document.querySelector('.workbench-year .workbench-empty'), '年度损坏被展示成零记录');
  assert(find<HTMLButtonElement>('.workbench-year button').disabled, '年度损坏时仍可复制假报告');
  persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify(ledger));
  await flushPersistentKv();
  await wait(() => document.querySelectorAll('.workbench-months > div').length === 12, '修复数据后回顾没有恢复');
  report.checks.push('忙碌与弹窗期间延后并在返回时提示；旧待办默认收起、原样复制和保留；坏概要独立提示，修复后恢复');
  await setWorkbenchCelebrations(false);
  find<HTMLButtonElement>('[aria-label="关闭年度回顾"]').click();
  await delay(80); window.dispatchEvent(new Event('focus')); await delay(100);
  assert(!document.querySelector('.workbench-notice'), '停用后仍有提醒');
  window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'usage' } });
  await wait(() => document.querySelector('[aria-label="用量统计"]'), '用量页未打开');
  find<HTMLButtonElement>('.usage-overview button', '年度回顾与节日').click();
  await wait(() => document.querySelector('.personal-workbench'), '手动入口失效');
  assert(find<HTMLSelectElement>('[aria-label="年度回顾年份"]').value === String(new Date().getFullYear()), '手动打开没有展示当年进展');
  find<HTMLButtonElement>('[aria-label="关闭年度回顾"]').click();
  window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: false } });
  await wait(() => !document.querySelector('.usage-overview'), '设置未关闭');
  find<HTMLButtonElement>('[aria-label="精灵操作菜单"]').click();
  await wait(() => document.querySelector('[aria-label="精灵操作菜单"]')?.getAttribute('aria-expanded') === 'true', '精灵菜单未展开');
  const menuEntry = find<HTMLButtonElement>('[aria-label="编码精灵"] button', '年度与节日');
  assert(menuEntry.getBoundingClientRect().width > 0, '精灵菜单入口不可见');
  menuEntry.click();
  await wait(() => document.querySelector('.personal-workbench'), '精灵入口未打开回顾');
  report.checks.push('移除重复主导航；关闭自动提醒后，用量页和精灵菜单均可手动查看，原会话保持');
  await flushPersistentKv();
  assert(!window.__interactionBackend.calls.includes('plugin:http|fetch'), '错误发出模型请求');
}
run().then(() => { report.status = 'passed'; }).catch(cause => {
  report.status = 'failed'; report.errors.push(String(cause?.stack || cause));
}).finally(() => { (window as any).__workbenchReport = report; });
