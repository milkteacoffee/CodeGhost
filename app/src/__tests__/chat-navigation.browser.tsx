import './interaction-performance.browser';
import { createActivityStore } from '../api/agentActivity';
import type { Message, Session } from '../data/types';

const report = { status: 'running', checks: [] as string[], errors: [] as string[], scope: '真实React/Shell/Chrome；合成IPC和会话，无真实模型请求' };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const delay = (duration: number) => new Promise<void>(resolve => setTimeout(resolve, duration));
const wait = async (condition: () => unknown, message: string) => {
  const deadline = performance.now() + 8000;
  while (!condition()) { if (performance.now() > deadline) throw new Error(message); await delay(30); }
  await frame();
};
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const element = <T extends HTMLElement = HTMLElement>(selector: string) => {
  const found = document.querySelector<T>(selector); if (!found) throw new Error(`缺少元素：${selector}`); return found;
};
const click = async (selector: string) => { element(selector).click(); await frame(); };
const openNavigation = async () => {
  if (!document.querySelector('.chat-task-nav.is-expanded')) await click('[aria-label="展开任务导航"]');
  await wait(() => document.querySelector('.chat-task-nav.is-expanded'), '无法展开查找对话');
};
const latest = async () => {
  await openNavigation();
  await click('[aria-label="返回最新对话"]');
  assert(!document.querySelector('.chat-task-nav'), '返回最新后目录仍展开');
  await openNavigation();
};
const input = async (selector: string, text: string) => {
  if (selector === '[aria-label="筛选历史任务标题"]') await openNavigation();
  const field = element<HTMLInputElement>(selector);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true })); await frame();
};
const check = async (name: string, operation: () => Promise<void>) => { await operation(); report.checks.push(name); };
const current = () => window.__interaction.read().sessions.work.find(session => session.id === 'interaction-session-0')!;
const patch = async (value: Partial<Session>) => {
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: value } }); await frame();
};

async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0'
    && document.querySelector('[aria-label="展开任务导航"]'), '真实会话未载入');
  const original = structuredClone(current().messages);
  const viewport = () => element('.chat-scroll');
  assert(!document.querySelector('.chat-task-nav'), '默认不应挂载任务目录');
  const before = viewport().getBoundingClientRect().left;
  await latest();
  await wait(() => viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop < 4
    && document.querySelector('.chat-task-list [aria-current="location"]')?.getAttribute('aria-label')?.startsWith('第80项'), '初始流式布局未完成最新位置恢复');
  await check('按需打开任务目录，悬停和聚焦显示标题，Escape关闭并恢复焦点，正文位置不变', async () => {
    assert(document.activeElement?.getAttribute('aria-label') === '筛选历史任务标题', '打开目录未聚焦筛选');
    const selected = element<HTMLButtonElement>('.chat-task-list [aria-current="location"]');
    const name = selected.getAttribute('aria-label')!;
    selected.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
    await wait(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('合成任务'), '悬停没有显示标题');
    assert(document.querySelectorAll('[role="tooltip"]').length === 1, '重复显示多个标题');
    assert(viewport().getBoundingClientRect().left === before, '悬停展开导致正文横移');
    assert(element('.chat-task-list [aria-current="location"]').getAttribute('aria-label') === name, '悬停改变阅读高亮');
    selected.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    await wait(() => !document.querySelector('[role="tooltip"]'), '移开后标题未隐藏');
    selected.focus({ preventScroll: true });
    assert(selected.isConnected && document.activeElement === selected,
      `键盘焦点未落在进度标记：connected=${selected.isConnected} active=${document.activeElement?.tagName}`);
    await wait(() => document.querySelector('[role="tooltip"]'), '键盘焦点不能查看标题');
    selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => !document.querySelector('[role="tooltip"]'), 'Escape不能收起标题');
    assert(!document.querySelector('.chat-task-nav') && document.activeElement?.getAttribute('aria-label') === '展开任务导航', '关闭后未返回入口');
    await openNavigation();
  });
  await check('弹出目录有界分页，标题筛选和锚点定位正确，回看时不抢滚动', async () => {
    assert(document.querySelectorAll('.chat-task-list li').length <= 60, '目录一次最多60项');
    if (document.querySelector('[aria-label="展开任务导航"]')) await click('[aria-label="展开任务导航"]');
    await click('[aria-label="收起任务导航"]');
    assert(!document.querySelector('.chat-task-nav'), '导航不能手动收起');
    await click('[aria-label="展开任务导航"]');
    await input('[aria-label="筛选历史任务标题"]', '合成任务 3：');
    await wait(() => document.querySelectorAll('.chat-task-list li').length === 1, '标题筛选没有生效');
    await click('.chat-task-list button');
    await wait(() => document.activeElement?.getAttribute('data-chat-message-index') === '6', '任务锚点未获得焦点');
    const before = viewport().scrollTop;
    await patch({ messages: [...current().messages, { t: 'text', text: '仅追加合成输出，不能抢回历史' }] });
    await delay(80); await frame();
    assert(Math.abs(viewport().scrollTop - before) <= 2, '追加输出抢回阅读位置');
    await input('[aria-label="筛选历史任务标题"]', '');
    await click('[aria-label="下一个历史任务"]');
    await wait(() => document.activeElement?.getAttribute('data-chat-message-index') === '8', '下一个任务定位失败');
    await openNavigation();
    await click('[aria-label="上一个历史任务"]');
    await wait(() => document.activeElement?.getAttribute('data-chat-message-index') === '6', '上一个任务定位失败');
    await latest(); await frame();
    assert(viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop < 4, '不能回到最新');
    const selected = element('.chat-task-list [aria-current="location"]').getBoundingClientRect();
    const navigation = element('.chat-task-nav-scroll').getBoundingClientRect();
    assert(selected.top >= navigation.top - 2 && selected.bottom <= navigation.bottom + 2, '当前轮次不在导航可见范围');
    await input('[aria-label="筛选历史任务标题"]', '');
    await click('[aria-label="更早的任务目录"]');
    assert(element('.chat-task-list button').getAttribute('aria-label')?.startsWith('第1项'), '较早目录不可达');
    await click('[aria-label="更晚的任务目录"]');
  });

  await check('新一轮位于阅读中线时不选上一轮，短末轮到底高亮，主动定位保留且回到最新可解除', async () => {
    if (document.querySelector('.chat-task-nav.is-expanded')) await click('[aria-label="收起任务导航"]');
    const old: Message = { t: 'user', id: 'reading-old', text: '上一轮任务', time: '17:32' };
    const next: Message = { t: 'user', id: 'reading-next', text: '当前任务', time: '20:02' };
    await patch({ status: 'run', messages: [old, { t: 'text', text: '上一轮的检查结果。\n\n'.repeat(50) },
      next, { t: 'text', text: '当前轮次正在执行，保留可见过程。\n\n'.repeat(60) }] });
    await openNavigation();
    const target = element('[data-chat-message-index="2"]');
    viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    const bounds = viewport().getBoundingClientRect();
    viewport().scrollTop += target.getBoundingClientRect().top - bounds.top - bounds.height * .4;
    await wait(() => element('.chat-task-list [aria-current="location"]').getAttribute('aria-label')?.startsWith('第2项'), '新轮次在画面中央仍高亮上一轮');
    assert(target.getBoundingClientRect().top > viewport().getBoundingClientRect().top + 56, '未复现旧顶部取点场景');
    await patch({ status: 'done', messages: [old, { t: 'text', text: '前段长回复。\n\n'.repeat(70) },
      next, { t: 'text', text: '前轮已回复。' }, { t: 'user', text: '最新的短任务', id: 'reading-last' }, { t: 'text', text: '短结论。' }] });
    await latest();
    await wait(() => element('.chat-task-list [aria-current="location"]').getAttribute('aria-label')?.startsWith('第3项'), '底部最新短任务未高亮');
    await patch({ messages: [old, { t: 'text', text: '一。' }, next, { t: 'text', text: '二。' }] });
    await click('.chat-task-list button');
    await openNavigation();
    await wait(() => element('.chat-task-list [aria-current="location"]').getAttribute('aria-label')?.startsWith('第1项'), '内容较短时主动定位被自动高亮覆盖');
    await click('[aria-label="回到最新消息"]');
    await openNavigation();
    await wait(() => element('.chat-task-list [aria-current="location"]').getAttribute('aria-label')?.startsWith('第2项'), '无需实际滚动时回到最新未解除旧高亮');
    await patch({ messages: original }); await click('[aria-label="返回最新对话"]');
  });

  const activityStore = createActivityStore();
  const run = activityStore.begin('navigation-fold', 'D:/fixture/interaction-project');
  const command = { name: 'exec_command', arguments: { cmd: 'npm', args: ['test'], cwd: 'D:/fixture/interaction-project' } };
  const activityMessage = (): Message => ({ id: 'fold-activity', t: 'activity', activity: activityStore.get('navigation-fold') });
  const task: Message = { t: 'user', id: 'fold-user', text: '合成任务：执行结束后只看结论' };
  await check('指令执行时按需展开、返回后收起，手动查看可用，等待状态不会伪装完成', async () => {
    run.toolStarted(command);
    await patch({ status: 'run', badge: ['run', '执行中'], messages: [task, activityMessage()] });
    await wait(() => document.querySelector('.activity-entry'), '未显示执行中指令');
    assert(!element<HTMLDetailsElement>('.activity-entry').open, '指令详情应默认折叠');
    await click('.activity-entry > summary');
    assert(element<HTMLDetailsElement>('.activity-entry').open, '执行中指令未展开');
    run.toolFinished(command, { success: false, result: { success: false, exit_code: 1,
      stdout: '合成标准输出：测试未通过', stderr: '合成标准错误：边界条件失败' } });
    await patch({ messages: [task, activityMessage()] });
    assert(!element<HTMLDetailsElement>('.activity-entry').open, '指令返回后仍然展开');
    assert(element('.development-heading').textContent?.includes('失败'), '折叠后失败状态不可见');
    await click('.activity-entry > summary');
    assert(element<HTMLDetailsElement>('.activity-entry').open, '不能手动查看指令详情');
    await click('.activity-entry > summary');
    assert(!element<HTMLDetailsElement>('.activity-entry').open, '不能手动收起指令详情');
    run.publish({ phase: 'waiting', detail: '等待用户检查' });
    await patch({ messages: [task, activityMessage()] });
    assert(element('.development-heading').textContent?.includes('待确认'), '等待确认状态丢失');
  });
  await check('整个任务结束后收起过程，最终结论和失败仍可见，历史证据可以重新展开', async () => {
    run.finish('attention', '需要用户检查');
    await patch({ status: 'done', badge: ['warning', '需检查'], messages: [task, activityMessage(),
      { t: 'agent', id: 'fold-conclusion', text: '最终结论：合成测试有一项失败，需要修复。', verification: { status: 'failed' } }] });
    assert(element('.development-process-toggle').getAttribute('aria-expanded') === 'false', '任务结束后过程未收起');
    assert(!document.querySelector('.development-timeline'), '折叠后仍挂载整个执行列表');
    assert(element('.assistant-conclusion').textContent?.includes('最终结论'), '最终结论不可见');
    assert(element('.development-heading').textContent?.includes('1 次失败'), '失败被折叠掩盖');
    await click('.development-process-toggle');
    assert(!element<HTMLDetailsElement>('.activity-entry').open, '手动展开过程不应自动展开大输出');
    await click('.activity-entry > summary');
    assert(element<HTMLDetailsElement>('.activity-entry').open, '历史详情不可重新展开');
    assert(element('.activity-entry-detail').textContent?.includes('合成标准错误'), '原始错误详情丢失');
    await click('.development-process-toggle');
  });

  const page = 'a'.repeat(64), digest = 'b'.repeat(64);
  const body = original.slice(0, 64);
  const archived = original.map((message, index): Message => index < 64 ? { t: message.t, id: message.id,
    historyRef: { sessionId: 'interaction-session-0', page, digest, index, position: index } } : message);
  const base = window.__TAURI_INTERNALS__.invoke;
  let pageReads = 0, searchReads = 0, failPage = false, failSearch = false, failSource = true;
  let releaseSearch: ((value: unknown) => void) | undefined;
  const invoke = async (command: string, args: any) => {
    if (command !== 'history_request') return base(command, args);
    if (args.operation === 'page') {
      pageReads++; if (failPage) throw new Error('合成坏页，不读取真实历史');
      return { items: body.map((message, position) => ({ position, message, digest })) };
    }
    if (args.operation === 'read') {
      if (failSource) throw new Error('合成来源已变化');
      return { sourceId: 'synthetic-source', content: '{}', offset: 0, totalChars: 2 };
    }
    if (args.operation === 'search') {
      searchReads++; if (failSearch) throw new Error('合成检索故障');
      if (args.args.query === '合成空结果') return { items: [] };
      if (args.args.query === '合成延迟') return new Promise(resolve => { releaseSearch = resolve; });
      return { items: [{ sourceId: 'synthetic-source', sessionId: 'interaction-session-0', position: 0,
        kind: 'user', excerpt: '合成任务 0：完整原文匹配', score: 1 }], nextCursor: searchReads === 1 ? 'synthetic-next' : undefined };
    }
    throw new Error('合成测试拒绝其他历史操作');
  };
  window.__TAURI_INTERNALS__.invoke = invoke;
  await check('完整原文搜索可续页，命中旧记录只读取一页并定位原文，坏页明确报错', async () => {
    await patch({ messages: archived, status: 'done', badge: ['done', '已回复'] });
    await input('[aria-label="筛选历史任务标题"]', '最早原文');
    element('form.chat-task-filter').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => document.querySelector('.chat-history-hits'), '原文搜索未完成');
    assert(searchReads === 1 && pageReads === 0, '搜索不应加载全部历史正文');
    await click('.chat-history-hits > button');
    await wait(() => document.querySelector('.chat-task-notice[role="alert"]'), '失效来源没有明确失败');
    assert(pageReads === 0, '失效来源不能按旧位置打开另一条正文');
    await click('.chat-history-hits > button:nth-last-child(2)');
    await wait(() => searchReads === 2, '搜索无法续页');
    failSource = false;
    await click('.chat-history-hits > button');
    await wait(() => document.activeElement?.getAttribute('data-chat-message-index') === '0', '旧页载入后未定位原文');
    assert(pageReads === 1 && current().messages[0].text === body[0].text, '未按页恢复原始内容');
    assert(!document.querySelector('.chat-task-nav'), '原文跳转未收起目录');
    await input('[aria-label="筛选历史任务标题"]', '最早原文');
    element('form.chat-task-filter').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => document.querySelector('.chat-history-hits'), '重新检索失败');
    await click('.chat-history-hits > button:last-child');
    assert(!document.querySelector('.chat-history-hits'), '不能返回任务目录');
    await input('[aria-label="筛选历史任务标题"]', '合成空结果');
    element('form.chat-task-filter').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => document.querySelector('.chat-history-hits')?.textContent?.includes('未找到匹配原文'), '原文空结果未显示');
    await input('[aria-label="筛选历史任务标题"]', '合成延迟');
    element('form.chat-task-filter').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => releaseSearch, '延迟检索未开始');
    const requests = searchReads;
    element('form.chat-task-filter').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    assert(searchReads === requests, '重复提交产生并行检索');
    await input('[aria-label="筛选历史任务标题"]', '新目录条件');
    releaseSearch!({ items: [] }); await frame();
    assert(!document.querySelector('.chat-history-hits'), '旧查询迟到结果覆盖新目录');
    await input('[aria-label="筛选历史任务标题"]', '查找故障');
    failSearch = true;
    element('form.chat-task-filter').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => document.querySelector('.chat-task-notice[role="alert"]'), '检索失败未提示');
    assert(element('.chat-task-notice[role="alert"]').textContent?.includes('历史检索失败'), '检索失败没有具体提示');
    failSearch = false;
    await input('[aria-label="筛选历史任务标题"]', '');
    failPage = true;
    await patch({ messages: archived });
    await click('[aria-label="更早的任务目录"]');
    await click('.chat-task-list button');
    await wait(() => document.querySelector('.chat-task-notice[role="alert"]'), '坏页未显示错误');
    assert(Boolean(current().messages[0].historyRef), '坏页不应覆盖历史引用');
    failPage = false;
  });

  await check('会话切换重置筛选和导航，适配桌面宽度，无付费请求', async () => {
    window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }); await frame();
    await openNavigation();
    await wait(() => document.querySelectorAll('.chat-task-list li').length === 1, '会话切换仍显示旧目录');
    assert(element<HTMLInputElement>('[aria-label="筛选历史任务标题"]').value === '', '会话切换未清空旧筛选');
    window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0' } }); await frame();
    await patch({ messages: [] });
    assert(!document.querySelector('.chat-task-nav-slot'), '空会话不应占用任务导航空间');
    await patch({ messages: original });
    await latest();
    const chat = element('.chat-body').getBoundingClientRect();
    const nav = element('.chat-task-nav').getBoundingClientRect();
    assert(nav.left >= chat.left - 1 && nav.right <= chat.right, '导航超出对话区');
    assert(viewport().clientWidth >= 300, '导航挤占了正文阅读区');
    assert(!window.__interactionBackend.calls.includes('plugin:http|fetch'), '测试错误地发送了模型或网络请求');
    if (document.querySelector('.chat-task-nav.is-expanded')) await click('[aria-label="收起任务导航"]');
    assert(element('.chat-task-nav-slot').getBoundingClientRect().width <= 34, '重新打开会话后仍展示宽目录');
  });
}

run().then(() => { report.status = 'passed'; }).catch(cause => {
  report.status = 'failed'; report.errors.push(String(cause?.stack || cause));
}).finally(() => { (window as any).__chatNavigationReport = report; });
