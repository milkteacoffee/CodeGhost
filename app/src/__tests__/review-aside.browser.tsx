import './interaction-performance.browser';
import type { Message } from '../data/types';
import { measureContextUsage, contextUsageTotal, sessionContextUsage } from '../api/contextUsage';
import { createActivityStore } from '../api/agentActivity';
import { SubAgentScheduler } from '../api/subAgents';
import { createRoot } from 'react-dom/client';
import { ContextMeter } from '../components/ContextMeter';

const report = { status: 'running', checks: [] as string[], errors: [] as string[], scope: '真实Shell/Chat/Review/TaskChanges；合成快照、Git和剪贴板；不执行文件或Git写入，无付费模型调用' };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const wait = async (condition: () => unknown, message: string) => {
  const deadline = performance.now() + 10000;
  while (!condition()) { if (performance.now() > deadline) throw new Error(message); await delay(30); }
  await frame();
};
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const find = <T extends HTMLElement = HTMLElement>(selector: string) => {
  const value = document.querySelector<T>(selector); if (!value) throw new Error(`缺少元素：${selector}`); return value;
};
const click = async (selector: string) => { find(selector).click(); await frame(); };
const workspace = 'D:/fixture/interaction-project';
const files = [
  { path: 'frontend/src/features/really-long-folder-name/agent-export-interruption.test.tsx', status: 'modified', before: 'const value = 1;\n', after: 'const value = 2;\n', additions: 1, deletions: 1 },
  { path: 'frontend/electron/provider.ts', status: 'added', before: null, after: 'export const ready = true;\n', additions: 1, deletions: 0 },
  { path: 'config/settings.json', status: 'deleted', before: '{"enabled":true}\n', after: null, additions: 0, deletions: 1 },
  { path: 'LICENSE', status: 'unavailable', before: null, after: null, additions: null, deletions: null },
].map(file => ({ ...file, truncated: false, reason: file.status === 'unavailable' ? '合成文件无法比较' : null }));
const counts = { runId: 'aside-run', comparison: 'checkpoint-to-current', baselineStatus: 'available', files,
  recordedFiles: 4, comparedFiles: 3, unchangedFiles: 0, additions: 2, deletions: 2, countsExact: false, truncated: true,
  coverage: 'recorded-paths-only', limitation: '仅比较本轮记录文件，未知行数不能视为0', reason: null,
  reviewTargets: files.slice(0, 3).map(file => ({ path: file.path, beforeFingerprint: 'sha256:' + 'a'.repeat(64), currentFingerprint: 'sha256:' + 'b'.repeat(64) })) };
let copied = '', copyFailure = false;
const clipboard = { writeText: async (text: string) => { if (copyFailure) throw new Error('合成剪贴板失败'); copied = text; } };
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
let writes = 0;
const originalInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
  if (command === 'list_checkpoints') return [{ runId: 'aside-run', label: '本轮文件修改', createdAt: '2026-11-24T04:00:00Z', fileCount: 4, totalBytes: 300, paths: files.map(file => file.path) }];
  if (command === 'get_task_changes') return counts;
  if (command === 'git_status') return { success: true, data: { branch: 'main', files: files.slice(0, 3).map(file => ({ path: file.path, status: 'modified', staged: false, unstaged: true })), is_clean: false } };
  if (command === 'git_diff') return { success: true, data: '@@ -1 +1 @@\n-const value = 1;\n+const value = 2;\n' };
  if (command === 'git_diff_hunks') return { success: true, data: [] };
  if (command === 'review_checkpoint' || /git_(stage|discard|accept|reject|commit|push)/.test(command)) { writes++; throw new Error('视觉测试禁止文件/Git写入'); }
  return originalInvoke(command, args);
};
const chooseComparison = async (label: string) => {
  await click('.review-comparison [role="combobox"]');
  await wait(() => document.querySelector('[role="option"]'), '比较基准菜单未打开');
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === label);
  assert(option, '比较基准选项缺失'); option!.click(); await frame();
};
const layout = () => ({ chat: find('.chat').getBoundingClientRect().width, composer: find('.composer-box').getBoundingClientRect().width, scroll: find('.chat-scroll').scrollTop });
const stable = (before: ReturnType<typeof layout>) => {
  const after = layout();
  assert(Math.abs(after.chat - before.chat) <= 1 && Math.abs(after.composer - before.composer) <= 1, '打开Diff改变聊天或输入框宽度');
  assert(Math.abs(after.scroll - before.scroll) <= 2, '打开Diff抢走阅读位置');
  assert(find<HTMLTextAreaElement>('#chatInput').value === '保留未发送的任务草稿', '草稿丢失');
  assert(find('.sidebar-column').checkVisibility(), '打开Diff隐藏侧栏');
};
async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', 'Shell未载入');
  const compaction = { active: true, stage: 'measuring' as const, completed: 0, total: 3, indeterminate: false, droppedMessages: 0,
    beforeTokens: 544310, afterTokens: 0, startedAt: Date.now(), timeoutMs: 20000, degraded: false };
  const messages: Message[] = [
    { t: 'user', id: 'aside-user', text: '在右侧审查这次改动，保持我阅读中的对话与草稿。' },
    { t: 'agent', id: 'aside-agent', text: '实现说明与验证结果保留在聊天流。\n\n'.repeat(30), checkpointRunId: 'aside-run', taskWorkspacePath: workspace, runId: 'aside-task',
      verification: { status: 'failed', command: 'npm test', exitCode: 1 }, compaction },
  ];
  messages[1].usage = { inputTokens: 1000, outputTokens: 10, cacheReadTokens: 936 };
  const usageAt = (tokens: number) => {
    const usage = measureContextUsage([{ role: 'system', content: '合成系统开销' }], []);
    usage.categories.systemPrompt = tokens; usage.overhead!.systemPrompt = tokens;
    usage.estimatedTotal = Object.values(usage.categories).reduce((sum, count) => sum + count, 0);
    return usage;
  };
  window.__interaction.dispatch({ type: 'SET', payload: { ctxMax: 1000000 } });
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: { status: 'done', messages,
    contextUsage: usageAt(544310),
  } } });
  await wait(() => document.querySelectorAll('.task-change-open').length === 4, '任务文件列表未载入');
  assert(!document.querySelector('.ctx-summary,.context-usage,.compaction-progress'), '上下文指标或自动整理进度仍在普通对话显示');
  const meter = find('.ctrl-submit .context-meter');
  assert(!meter.textContent && meter.dataset.level === 'normal' && meter.getBoundingClientRect().width === 20, '上下文小环仍有常驻数值或尺寸错误');
  assert(!document.querySelector('.context-popover'), '未交互已显示用量浮层');
  meter.focus(); meter.click(); await wait(() => document.querySelector('.context-popover'), '键盘操作没有用量卡片');
  assert(find('.context-popover').textContent?.includes('100万') && find('.context-popover').textContent?.includes('93.6%'), '卡片未显示真实用量和缓存');
  assert(find('.context-popover').getBoundingClientRect().bottom <= find('.composer-box').getBoundingClientRect().top - 8, '卡片仍遮挡输入框');
  assert(document.querySelectorAll('.context-popover li').length === 6, '用量分类不完整');
  meter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frame();
  assert(!document.querySelector('.context-popover'), 'Escape未关闭用量浮层'); meter.blur();
  meter.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  await wait(() => document.querySelector('.context-popover'), '鼠标悬停没有用量提示');
  meter.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: find('.context-popover') }));
  find('.context-popover').dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: meter }));
  await delay(250); assert(document.querySelector('.context-popover'), '移入卡片后意外关闭');
  find('.context-popover').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
  await wait(() => !document.querySelector('.context-popover'), '离开卡片后未关闭');
  meter.click(); await wait(() => document.querySelector('.context-popover'), '点击未固定卡片');
  meter.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
  await delay(250); assert(document.querySelector('.context-popover'), '点击固定后仍随鼠标关闭');
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await frame();
  assert(!document.querySelector('.context-popover'), '外侧点击未关闭卡片');
  for (const [tokens, level] of [[810000, 'warning'], [960000, 'critical'], [544310, 'normal']] as const) {
    window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: { contextUsage: usageAt(tokens) } } });
    await wait(() => meter.dataset.level === level, '上下文阈值颜色未更新');
    assert(getComputedStyle(find('.context-meter-fill')).stroke !== getComputedStyle(find('.context-meter-track')).stroke, '进度颜色与轨道无法区分');
  }
  const session = window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')!;
  const total = contextUsageTotal(sessionContextUsage(session.contextUsage, session)!);
  assert(Number(meter.querySelector('svg')!.getAttribute('aria-valuenow')) === Math.round(total / 10000), '小环未复用现有会话计量');
  assert(!/自动.*压缩|上下文用量/.test(find('.chat-scroll').textContent || ''), '自动整理文字进入聊天流');
  assert(getComputedStyle(find('.task-result-warning')).borderLeftWidth === '2px', '验证提示缺少细状态线');
  assert(getComputedStyle(find('.task-result-warning')).fontSize === getComputedStyle(find('.review-file-directory')).fontSize, '验证提示未降为紧凑字号');
  const field = find<HTMLTextAreaElement>('#chatInput');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '保留未发送的任务草稿'); field.dispatchEvent(new Event('input', { bubbles: true })); await frame();
  const viewport = find('.chat-scroll'); viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); viewport.scrollTop = 80; await frame();
  for (const row of document.querySelectorAll<HTMLElement>('.task-change-open')) {
    assert(row.scrollWidth <= row.clientWidth + 1, '文件行横向溢出');
    const name = row.querySelector<HTMLElement>('.review-file-basename')!;
    assert(getComputedStyle(name).whiteSpace === 'nowrap', '文件名仍然换行');
    assert(name.getBoundingClientRect().width >= 180, '状态和行数仍挤占文件名');
    assert(name.title === workspace + '/' + row.getAttribute('aria-label'), '文件名悬停缺少绝对路径');
    const directory = row.querySelector<HTMLElement>('.review-file-directory')!;
    assert(getComputedStyle(directory).whiteSpace === 'normal', '目录仍被单行截断');
    assert(row.querySelector('.review-file-summary')!.getBoundingClientRect().top > directory.getBoundingClientRect().top, '状态和增删量没有独立一行');
    assert(parseFloat(getComputedStyle(row).paddingTop) === 6, '文件行未缩小内边距');
  }
  const provider = find<HTMLElement>('[aria-label="frontend/electron/provider.ts"] .review-file-basename');
  assert(provider.scrollWidth <= provider.clientWidth, 'provider.ts仍然显示不完整');
  assert(document.querySelector('[data-file-type="react"]') && document.querySelector('[data-file-type="typescript"]') && document.querySelector('[data-file-type="config"]') && document.querySelector('[data-file-type="file"]'), '后缀图标未区分');
  assert(find('[aria-label="LICENSE"] .review-file-summary').textContent?.includes('+?'), '未知行数冒充0');
  report.checks.push('上下文仅小环，悬停/聚焦/离开/Escape与80%/95%配色正确；压缩无聊天文字；文件名/完整目录/行数三行与绝对路径提示，验证警告细条');
  const before = layout();
  find('.task-change-open').focus();
  await click('.task-change-open');
  await wait(() => document.querySelector('.task-diff-code .add'), '任务差异未打开');
  assert(find('#file-review-window').closest('#right-review-view'), '任务Diff仍在聊天旁独立挂载'); stable(before);
  assert(getComputedStyle(find('.right-review-view > .review')).display === 'none', 'Diff未切换为右栏二级视图');
  assert(getComputedStyle(find('.task-diff-row.add')).borderLeftWidth === '2px', '新增行没有状态边线');
  await click('[aria-label="复制文件路径"]'); await wait(() => copied === files[0].path, '文件路径复制失败');
  copyFailure = true; await click('[aria-label="复制文件路径"]'); await wait(() => document.querySelector('.review-copy-notice')?.textContent?.includes('复制失败'), '剪贴板失败没有反馈'); copyFailure = false;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  await click('[aria-label="复制文件路径"]'); assert(find('.review-copy-notice').textContent?.includes('剪贴板不可用'), '缺少剪贴板没有反馈');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  await click('[aria-label="撤销此文件"]'); await wait(() => document.querySelector('[role="dialog"][aria-label="确认撤销改动"]'), '撤销没有确认保护');
  const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '取消'); cancel!.click(); await frame();
  assert(writes === 0, '取消审查仍发出写入');
  await click('[aria-label="返回变更文件列表"]'); await wait(() => !document.querySelector('#file-review-window'), '返回列表未关闭Diff'); stable(before);
  assert(document.activeElement?.getAttribute('aria-label') === files[0].path, '返回列表未恢复键盘焦点');
  report.checks.push('任务Diff限于右栏、返回后宽度/滚动/草稿/侧栏不变；复制失败反馈、撤销确认和取消保护');
  await chooseComparison('Git · 全部改动');
  await wait(() => document.querySelectorAll('.review-file-row').length === 3, 'Git列表未载入');
  const gitBefore = layout(); await click('.review-file-row');
  await wait(() => document.querySelector('.diff-code .dl.add'), 'Git差异未载入'); stable(gitBefore);
  assert(find('#git-diff-preview').closest('#right-review-view'), 'Git Diff仍挤占聊天');
  assert(getComputedStyle(find('.diff-code .dl.add')).borderLeftWidth === '2px', 'Git新增行缺少边线');
  find('#file-review-window').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => !document.querySelector('#file-review-window'), 'Escape不能返回文件列表'); stable(gitBefore);
  assert(!document.querySelector('.review-file-row .review-file-delta'), 'Git缺少行数却伪造计数');
  await chooseComparison('任务 · 修改前快照'); await wait(() => document.querySelector('.task-change-open'), '任务列表未恢复');
  await click('.task-change-open'); await wait(() => document.querySelector('.task-diff-code'), '任务Diff未恢复');
  report.checks.push('Git/任务二级审查一致、Escape返回；Git无行数不伪造，后台不发写入');
  for (const theme of ['dark', 'light', 'minimal'] as const) {
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }); await frame(); stable(before);
    const iconColor = (kind: string) => getComputedStyle(find(`.review-file-label [data-file-type="${kind}"]`)).color;
    assert(iconColor('react') !== iconColor('file') && iconColor('typescript') !== iconColor('file') && iconColor('react') !== iconColor('typescript'), 'React/TS后缀颜色被通用灰色覆盖');
    assert(find('.review-window-head').scrollWidth <= find('.review-window-head').clientWidth + 1, 'Diff工具栏溢出');
    assert(document.documentElement.scrollWidth <= innerWidth, '页面横向溢出');
  }
  assert(writes === 0, '视觉测试触发写入');
  report.checks.push('两种桌面尺寸三主题无页面/工具栏溢出，聊天持续可见');
  const activity = createActivityStore();
  const progress = activity.begin('parallel-grid', workspace, trace => {
    window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: {
      messages: [messages[0], { t: 'activity', id: 'parallel-activity', activity: trace }, messages[1]],
    } } });
  });
  let started = 0, release!: () => void, allStarted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { allStarted = resolve; });
  const scheduler = new SubAgentScheduler({ readOnly: true, maxParallelRuns: 3,
    onTaskUpdate: task => progress.subAgentUpdated('browser-batch', task),
    executor: async (_instruction, options) => {
      const number = ++started;
      const tool = { id: String(number), name: number === 1 ? 'read_file' : 'exec_command',
        arguments: number === 1 ? { path: 'src/provider.ts' } : { cmd: 'npm', args: ['run', number === 2 ? 'test' : 'typecheck'] } };
      options.onToolStart!(tool); if (started === 3) allStarted(); await gate;
      options.onToolCall!(tool, { success: number !== 3, result: { stdout: '合成检查输出', stderr: number === 3 ? '合成失败证据' : '' } });
      if (number === 3) throw new Error('合成环境检查失败');
      return { text: '已核对', thinking: '', providerId: 'fixture', model: 'fixture', usage: { inputTokens: 1, outputTokens: 1 },
        usageByRoute: [], contextTokens: 1, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };
    } });
  scheduler.addTasks(['代码调研', '测试生成', '环境检查'].map((title, index) => ({ id: String(index), title, instruction: '独立合成任务', workspacePath: workspace })));
  const run = scheduler.run(() => ({ providerId: 'fixture', model: 'fixture', maxIterations: 1 }));
  await ready; await wait(() => document.querySelectorAll('.parallel-agent-card[data-status="running"]').length === 3, '三个子任务未同时显示运行');
  assert(find('.parallel-agent-group').textContent?.includes('3 运行中'), '主控并发计数错误');
  assert(document.querySelectorAll('.parallel-agent-current').length === 3, '子任务独立动作未显示');
  const toggle = find('.development-activity .development-process-toggle'); toggle.click(); await frame();
  assert(find('.parallel-agent-group').checkVisibility(), '收起主过程隐藏了运行中的并发');
  release(); await run; progress.finish('attention', '部分子任务失败，保留证据');
  await wait(() => document.querySelectorAll('.parallel-agent-card[data-status="failed"]').length === 1, '子任务失败状态丢失');
  assert(!find<HTMLDetailsElement>('.parallel-agent-card').open, '子任务日志默认展开');
  find('.parallel-agent-card[data-status="failed"] summary').click(); await frame();
  assert(find('.parallel-agent-card[data-status="failed"] pre').checkVisibility(), '点击后无法查看失败日志');
  assert(getComputedStyle(find('.parallel-agent-grid')).gridTemplateColumns.split(' ').length === 2, '并行卡片未形成两列');
  const probe = document.createElement('div'); document.body.append(probe); const probeRoot = createRoot(probe); let compactions = 0;
  probeRoot.render(<ContextMeter messages={[]} limit={1000} onCompact={() => { compactions++; }} />); await frame();
  probe.querySelector('button')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await frame(); assert(compactions === 1, '双击没有触发单次整理回调');
  probeRoot.render(<ContextMeter messages={[]} limit={1000} compactReason="执行中" onCompact={() => { compactions++; }} />); await frame();
  probe.querySelector('button')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); assert(compactions === 1, '执行中仍触发整理');
  probeRoot.unmount(); probe.remove();
  report.checks.push('真实调度器与合成执行器三任务重叠，独立动作/失败/折叠日志和两列网格；手动整理单次回调、忙碌拒绝，不请求模型');
  (window as any).__reviewAsideCapture = async (view: string, theme: 'dark' | 'light') => {
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }); await frame();
    if (view === 'list' && document.querySelector('#file-review-window')) await click('[aria-label="返回变更文件列表"]');
    if (view === 'diff' && !document.querySelector('#file-review-window')) { await click('.task-change-open'); await wait(() => document.querySelector('.task-diff-code'), '采证差异未载入'); }
    if (view === 'meter') {
      if (document.querySelector('#file-review-window')) await click('[aria-label="返回变更文件列表"]');
      find('.task-result-warning').scrollIntoView({ block: 'center' });
      find('.context-meter').click(); await wait(() => document.querySelector('.context-popover'), '采证用量浮层未显示');
    } else { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await frame(); }
    if (view === 'parallel') {
      if (document.querySelector('#file-review-window')) await click('[aria-label="返回变更文件列表"]');
      const viewport = find('.chat-scroll');
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }));
      const group = find('.parallel-agent-group');
      viewport.scrollTop += group.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 30;
      await delay(150); await frame();
      const box = group.getBoundingClientRect(), scroll = viewport.getBoundingClientRect();
      assert(box.top >= scroll.top && box.top < scroll.bottom - 80, '并行网格不在采证可见区域');
    }
  };
}
run().then(() => { report.status = 'passed'; }).catch(error => { report.status = 'failed'; report.errors.push(String(error?.stack || error)); })
  .finally(() => { (window as any).__reviewAsideReport = report; });
