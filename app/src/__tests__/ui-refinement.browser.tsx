import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import { promptHistoryKey } from '../api/promptHistory';
import { USAGE_LEDGER_KEY } from '../api/usageLedger';
import { getShortcutSettings } from '../api/shortcutSettings';
import { usePromptHistory } from '../components/usePromptHistory';
import '../design.css';

await hydratePersistentKv();
const workspace = 'D:/fixture/interaction-project';
saveProviderOverride('openai', { enabled: true, models: ['fixture-chat'], flagshipModel: 'fixture-chat' });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'polish', title: '界面交互验收', model: 'fixture-chat',
  time: '12:00', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], workspacePath: workspace,
  messages: [{ t: 'user', text: '合成项目，不调用真实模型' }, { t: 'agent', text: '界面与键盘交互验收。' }] }] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'openai', model: 'fixture-chat',
  sidebarCollapsed: true, reviewCollapsed: true, themeMode: 'dark', defaultWorkspacePath: workspace }));
persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify({ entries: [{ day: new Date().toISOString().slice(0, 10),
  purpose: 'development', providerId: 'openai', model: 'fixture-chat', requests: 1617, failures: 0, cancelledRequests: 0,
  inputTokens: 615064164, outputTokens: 725298, cost: 0, unpricedRequests: 1617, estimatedRequests: 0, sessionIds: ['polish'] }],
  expiredRequests: 0, omittedRequests: 0 }));
localStorage.setItem(promptHistoryKey(workspace), JSON.stringify(['继续完善界面', '继续修复测试', '第一行\n第二行', '检查项目']));
localStorage.setItem(promptHistoryKey('D:/fixture/hook'), '{synthetic-invalid-json');
setAutoUpdateCheck(false);
await flushPersistentKv();

const fixture = { ready: false, snapshot: () => ({}), dispatch: (_value: unknown) => {}, shortcuts: getShortcutSettings,
  remember: (_prompt: string, _scope?: string) => {}, storageAvailable: true, key: promptHistoryKey, checks: [] as string[], previewHistory: async () => {}, run: async () => {} };
Object.assign(window, { uiRefinement: fixture });
export function Controller() {
  const dispatch = useAppDispatch(); const snapshot = useAppSnapshot();
  const history = usePromptHistory('D:/fixture/hook');
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: 'polish', workspacePath: workspace } }); }, [dispatch]);
  useEffect(() => { fixture.ready = true; fixture.dispatch = dispatch; fixture.snapshot = snapshot;
    fixture.remember = history.remember; fixture.storageAvailable = history.storageAvailable; }, [dispatch, snapshot, history.remember]);
  return null;
}

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
async function wait(predicate: () => unknown, message: string) {
  const until = Date.now() + 15000;
  while (!predicate()) { if (Date.now() > until) throw Error(message); await new Promise(resolve => setTimeout(resolve, 25)); }
  await frame();
}
function el<T extends HTMLElement = HTMLElement>(selector: string): T {
  const result = document.querySelector<T>(selector); if (!result) throw Error('缺少 ' + selector); return result;
}
function assert(value: unknown, message: string): asserts value { if (!value) throw Error(message); }
async function input(value: string, selector = '#chatInput') {
  const target = el<HTMLInputElement | HTMLTextAreaElement>(selector);
  const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(target, value);
  target.dispatchEvent(new Event('input', { bubbles: true })); await frame();
}
async function key(name: string, options: KeyboardEventInit = {}) {
  el<HTMLTextAreaElement>('#chatInput').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }));
  await frame();
}
async function click(selector: string) { el(selector).click(); await frame(); }

fixture.previewHistory = async () => { el('#chatInput').focus(); await input('继'); };

fixture.run = async () => {
  fixture.checks.length = 0;
  await wait(() => document.querySelector('#chatInput'), '输入框未就绪');
  const text = () => el<HTMLTextAreaElement>('#chatInput').value;
  el('#chatInput').focus(); await input(''); await key('ArrowUp');
  assert(text() === '继续完善界面', '上键未取最新历史'); await key('ArrowUp');
  assert(text() === '继续修复测试', '历史倒序失败'); await key('ArrowDown'); await key('ArrowDown');
  assert(text() === '', '历史未恢复原草稿');
  await input('继'); await wait(() => document.querySelector('.prompt-history-popover'), '前缀提示未出现');
  await key('Tab'); assert(text() === '继续完善界面', 'Tab没有补全');
  await input('继'); await key('Escape'); assert(!document.querySelector('.prompt-history-popover'), 'Escape未关闭提示');
  await input('草稿'); await key('ArrowUp'); await key('ArrowDown'); assert(text() === '草稿', '非空草稿丢失');
  await input('第一行\n第二行'); el<HTMLTextAreaElement>('#chatInput').setSelectionRange(6, 6);
  await key('ArrowUp'); assert(text() === '第一行\n第二行', '多行光标被历史抢占');
  await input('继'); await key('Tab', { shiftKey: true }); assert(text() === '继', 'Shift Tab被补全抢占');
  await key('ArrowUp', { isComposing: true }); assert(text() === '继', 'IME被历史抢占');
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
    await key('ArrowUp', { [modifier]: true }); assert(text() === '继', '组合键被历史抢占');
  }
  el('#chatInput').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); await frame();
  assert(!document.querySelector('.prompt-history-popover'), '输入法组合中仍显示历史');
  el('#chatInput').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); await frame();
  fixture.remember(''); fixture.remember('另一个项目', 'D:/fixture/other'); await frame();
  assert(!localStorage.getItem(promptHistoryKey('D:/fixture/hook'))?.includes('另一个项目'), '跨项目历史混入');
  window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated-key' }));
  window.dispatchEvent(new StorageEvent('storage', { key: promptHistoryKey('D:/fixture/hook') })); await frame();
  fixture.remember('本机保存验证'); await frame();
  assert(JSON.parse(localStorage.getItem(promptHistoryKey('D:/fixture/hook'))!)[0] === '本机保存验证', 'Hook没有持久化');
  const originalSet = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (key.startsWith('codeghost.prompt-history.')) throw new DOMException('合成配额不足', 'QuotaExceededError');
    return originalSet.call(this, key, value);
  };
  try { fixture.remember('本次暂存验证'); await frame(); assert(!fixture.storageAvailable, '存储失败没有降级状态'); }
  finally { Storage.prototype.setItem = originalSet; }
  fixture.remember('恢复持久化'); await frame(); assert(fixture.storageAvailable, '存储恢复后状态未恢复');
  window.dispatchEvent(new StorageEvent('storage', { key: null })); await frame();
  fixture.checks.push('本地历史、草稿往返、前缀Tab、Esc、IME与多行边界');
  await input('');
  fixture.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'usage' } });
  await wait(() => document.querySelector('.usage-metrics'), '用量页未加载');
  assert(document.querySelectorAll('.settings-tabs [role="tab"]').length === 11, '全屏设置导航不是十一个入口');
  assert(!document.querySelector('.settings-advanced-control'), '高级功能开关仍在侧栏');
  assert(el('.usage-metrics').textContent?.includes('615.8M'), 'Token没有紧凑显示');
  assert(el('.usage-metrics strong[title="615,789,462"]'), '精确数字没有保留');
  fixture.checks.push('设置三组导航、紧凑用量与精确值保留');
  await click('#settings-tab-developer');
  await wait(() => document.querySelector('.developer-segments'), '开发者分类未加载');
  const shortcutTab = [...document.querySelectorAll<HTMLButtonElement>('.developer-segments button')].find(button => button.textContent?.includes('快捷键'))!;
  shortcutTab.click(); await wait(() => document.querySelector('.shortcut-capture'), '快捷键页未加载');
  const unbound = el<HTMLButtonElement>('.shortcut-capture.unbound'); unbound.click(); await frame();
  unbound.dispatchEvent(new KeyboardEvent('keydown', { key: '9', ctrlKey: true, altKey: true, bubbles: true, cancelable: true })); await frame();
  assert(fixture.shortcuts().focus === 'Ctrl+Alt+9', '快捷键未自动保存');
  const focusRow = [...document.querySelectorAll<HTMLElement>('.shortcut-row')].find(row => row.textContent?.includes('聚焦任务输入框'))!;
  focusRow.querySelector<HTMLButtonElement>('.shortcut-capture')!.click(); await frame();
  focusRow.querySelector<HTMLButtonElement>('.shortcut-capture')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await frame();
  assert(fixture.shortcuts().focus === 'Ctrl+Alt+9' && document.querySelector('.modal-settings'), '取消录入改变配置或关闭设置');
  focusRow.querySelector<HTMLButtonElement>('.shortcut-clear')!.click(); await frame();
  assert(fixture.shortcuts().focus === '', '清除快捷键失败');
  await input('新建', '[aria-label="搜索快捷键"]'); assert(document.querySelectorAll('.shortcut-row').length === 1, '快捷键搜索失败');
  await input('', '[aria-label="搜索快捷键"]');
  fixture.checks.push('开发者子页、键帽录入/取消/清除与搜索');
};

const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
