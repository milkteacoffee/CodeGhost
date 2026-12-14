import './interaction-performance.browser';
import { createRoot } from 'react-dom/client';
import { createActivityStore } from '../api/agentActivity';
import { I } from '../components/Icons';
import type { Message, Session } from '../data/types';

const report = { status: 'running', checks: [] as string[], errors: [] as string[], scope: '真实React/Shell/Chrome，合成会话、Git与IPC；停止按钮仅CSS探针，不发送模型请求或执行Git写入' };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const wait = async (condition: () => unknown, message: string) => {
  const deadline = performance.now() + 10000;
  while (!condition()) { if (performance.now() > deadline) throw new Error(message); await delay(30); }
  await frame();
};
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const find = <T extends HTMLElement = HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector); if (!element) throw new Error(`缺少元素：${selector}`); return element;
};
const click = async (selector: string) => { find(selector).click(); await frame(); };
const patch = async (value: Partial<Session>) => {
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: value } }); await frame();
};
const thought = '**Testing helper robustness****Refining request helper****Reviewing cleanup**\n\n'
  + '- 核对取消与超时的原始结果\n- **保留独立测试断言**，检查 `src/request.test.ts`\n\n'
  + '```text\n代码中的 a****b 保持原样\n```\n\n[危险](javascript:alert%281%29)\n\n<script>window.thoughtExecuted = true</script>\n\n![远程图片](https://example.invalid/tracker.png)';

async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', 'Shell未载入');
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
    if (command === 'git_list_commits') return { success: true, data: Array.from({ length: 10 }, (_, index) => ({
      hash: String(index + 1).repeat(40), shortHash: String(index + 1).repeat(8), author: '合成开发者',
      subject: '修复取消与超时边界，保留独立回归检查和原有测试断言，完整提交说明按需查看',
      date: '2026-11-24T01:28:00Z', refs: index === 0 ? 'HEAD -> main, origin/main, origin/HEAD' : '',
    })) };
    if (command === 'git_commit' || command === 'git_push') throw new Error('页面测试禁止Git写入');
    return invoke(command, args);
  };
  await click('[role="tab"][aria-selected="false"]:is(.review-tab):last-child');
  await wait(() => document.querySelectorAll('.commit-row').length === 10, '合成提交记录未载入');
  const input = find<HTMLInputElement>('.git-message');
  const actions = find('.commit-action-row').getBoundingClientRect();
  assert(input.getBoundingClientRect().bottom <= actions.top, '提交说明与动作仍挤在同一行');
  assert(!find<HTMLDetailsElement>('.commit-ref-details').open, '引用默认占用提交列表');
  await click('.commit-ref-details summary');
  assert(find('.commit-refs').textContent?.includes('origin/main'), '完整引用丢失');
  await click('.commit-ref-details summary');
  report.checks.push('提交说明全宽、动作独立右对齐，真实列表元信息分层且引用可展开');

  let now = Date.now() - 72000;
  const store = createActivityStore(() => now += 200);
  const run = store.begin('polish', 'D:/fixture/interaction-project');
  const edit = { name: 'replace_text', arguments: { path: 'frontend/src/request.test.ts' } };
  const command = { name: 'exec_command', arguments: { cmd: 'npm', args: ['run', 'test', '--', 'request.test.ts'], cwd: 'D:/fixture/interaction-project' } };
  const read = { name: 'read_file', arguments: { path: 'src/request.ts' } };
  run.toolStarted(edit); run.toolFinished(edit, { success: true, result: '合成修改结果' });
  run.toolStarted(command); run.toolFinished(command, { success: false, result: { success: false, exit_code: 1, stdout: '合成测试输出', stderr: '合成边界检查未通过' } });
  run.toolStarted(read);
  run.publish({ phase: 'thinking', detail: '正在等待模型响应' });
  run.modelOutput('<thinking> </thinking>提交前核对 **原断言** 与 `src/request.test.ts`。</thinking>提交成功：\n\n- 原文件保持\n- 等待人工确认');
  run.modelOutput('<think>逐项核对权限和代码。</think>推送完成：\n\n使用 `git status` 查看状态。');
  run.modelOutput('<thinking> </thinking>');
  const user: Message = { t: 'user', id: 'polish-user', text: '精修对话界面：检查思考摘要和执行轨迹，保留失败证据。' };
  const activity = (): Message => ({ t: 'activity', id: 'polish-activity', activity: store.get('polish') });
  await patch({ status: 'run', badge: ['run', '执行中'], messages: [user, activity()], streamThinking: `<thinking>${thought}</thinking>`, streamText: '' });
  await wait(() => document.querySelector('.reasoning-panel'), '思考摘要面板未挂载');
  assert(!document.querySelector('.reasoning-content') && !document.querySelector('.development-thinking-preview'), '收起时仍解析或展示原始Markdown');
  await click('.reasoning-panel > summary');
  assert(find('.reasoning-content strong').textContent === 'Testing helper robustness', '连续加粗标题未渲染');
  assert(!find('.reasoning-content').textContent?.includes('robustness****'), '原始星号仍泄露到摘要正文');
  assert(find('.reasoning-content code').textContent === 'src/request.test.ts', '摘要行内代码不正确');
  assert(find('.reasoning-content pre').textContent?.includes('a****b'), '代码中的星号被修改');
  assert(!document.querySelector('.reasoning-content img, .reasoning-content script, .reasoning-content a[href^="javascript:"]'), '思考渲染触发不安全内容');
  assert(!(window as any).thoughtExecuted, '模型HTML被执行');
  assert(!find<HTMLDetailsElement>('[data-tool="exec_command"] > details').open, '已结束命令没有自动收起');
  assert(find<HTMLDetailsElement>('[data-tool="read_file"] > details').open, '执行中指令没有展开');
  await click('[data-tool="exec_command"] > details > summary');
  assert(find('[data-tool="exec_command"] .activity-entry-detail').textContent?.includes('合成边界检查未通过'), '失败证据不可查看');
  report.checks.push('真实Markdown加粗/列表/代码，折叠不解析，危险HTML/链接/图片不执行，运行中展开与完成收起');

  const commentary = [...document.querySelectorAll<HTMLElement>('.development-commentary')];
  assert(commentary.length === 2, '空思考包装仍产生空白进展行');
  assert(commentary.every(el => !el.textContent?.includes('<thinking>') && !el.textContent?.includes('</thinking>') && !el.textContent?.includes('<think>')), '执行记录仍裸露模型标签');
  assert(commentary[0].querySelector('ul') && commentary[0].querySelector('.reasoning-panel'), '进展没有分开思考和Markdown正文');
  assert(!commentary[0].querySelector<HTMLDetailsElement>('.reasoning-panel')?.open, '进展思考默认没有收起');
  const commentarySummary = commentary[0].querySelector<HTMLElement>('.reasoning-panel > summary');
  commentarySummary?.click(); await frame();
  assert(commentary[0].querySelector('strong')?.textContent === '原断言', '重复关闭标签后的思考没有正确归类');
  assert(commentary[0].querySelector('code')?.textContent === 'src/request.test.ts', '进展思考代码未排版');
  commentarySummary?.click(); await frame();
  for (const text of ['<thi', '<thinking>**仅流式摘要**', '<thinking>**仅流式摘要**</think', '<thinking>**仅流式摘要**</thinking>正文完成：\n\n- 检查 `git status`']) {
    await patch({streamText:text});
    const stream = find('.streaming');
    assert(!stream.textContent?.includes('<thi') && !stream.textContent?.includes('</think') && !stream.textContent?.includes('仅流式摘要'), '流式分片泄漏标签或未展开摘要');
  }
  assert(find('.streaming').querySelector('ul') && find('.streaming').querySelector('code')?.textContent === 'git status', '流式正文未按Markdown展示');
  await patch({streamText:''});
  report.checks.push('截图空包装/重复闭合归类、两类标签、空行不占位；实时分片无泄漏，执行进展共用安全Markdown');

  // 同一输入框下的样式探针只检查停止按钮尺寸与间距，不伪造正在执行的原生请求。
  const probe = document.createElement('div'); probe.id = 'stop-style-probe'; probe.className = 'cg-tooltip';
  const submit = find('.ctrl-submit'); submit.insertBefore(probe, submit.lastElementChild);
  const probeRoot = createRoot(probe); probeRoot.render(<button className="stop-task-btn" aria-label="停止样式探针"><I name="i-stop" size={18} /></button>);
  await frame();
  for (const theme of ['dark', 'light', 'minimal'] as const) {
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }); await frame();
    const field = find<HTMLTextAreaElement>('#chatInput'); field.focus(); await delay(200);
    const composer = getComputedStyle(find('.composer-box'));
    assert(composer.borderTopWidth === '0px', `输入框仍有实线描边 ${theme}`);
    assert(composer.boxShadow.includes('1px'), `柔和焦点提示不可见 ${theme}`);
    const stop = find('.stop-task-btn').getBoundingClientRect(), send = find('.send-btn').getBoundingClientRect();
    assert(send.left - stop.right >= 7 && Math.abs(send.height - stop.height) <= 1, `按钮挤在一起或尺寸不齐 ${theme}`);
    const successStyle = getComputedStyle(find('.development-strip[data-status="completed"]'));
    const failureStyle = getComputedStyle(find('.development-strip[data-status="failed"]'));
    assert(successStyle.borderLeftWidth === '2px' && failureStyle.borderLeftWidth === '2px' && successStyle.borderLeftColor !== failureStyle.borderLeftColor, '状态边线缺失');
    assert(successStyle.borderTopWidth === '0px', '工具卡仍有全圈描边');
    assert(getComputedStyle(find('.development-failure')).backgroundColor !== 'rgba(0, 0, 0, 0)', '失败没有徽标底色');
    for (const selector of ['.development-heading', '.development-strip', '.ctrl-bar', '.commit-controls', '.commit-row']) {
      for (const element of document.querySelectorAll<HTMLElement>(selector)) assert(element.scrollWidth <= element.clientWidth + 1, `${selector}溢出 ${innerWidth} ${theme}`);
    }
    assert(document.documentElement.scrollWidth <= innerWidth, '页面横向溢出');
  }
  report.checks.push('深浅/极简主题：柔和焦点、停止发送间距、状态导轨/徽标和两栏内容无溢出');
  probeRoot.unmount(); probe.remove();
  run.finish('attention', '合成测试需检查');
  await patch({ status: 'done', streamThinking: '', messages: [user, activity(), { t: 'agent', text: '最终结论：合成测试有一项失败，证据可展开查看。', thinking: thought }] });
  assert(find('.development-process-toggle').getAttribute('aria-expanded') === 'false', '结束没有收起过程');
  assert(find('.development-heading').textContent?.includes('1 次失败'), '结束后失败被隐藏');
  assert(!document.querySelector('.reasoning-content'), '结束后仍挂载思考解析');
  await click('.development-process-toggle');
  if (!find<HTMLDetailsElement>('.reasoning-panel').open) await click('.reasoning-panel > summary');
  await wait(() => document.querySelector('.reasoning-content strong'), '展开历史后Markdown未挂载');
  assert(find('.reasoning-content strong').textContent === 'Testing helper robustness', '历史摘要不能重新查看');
  await click('[data-tool="exec_command"] > details > summary');
  await patch({ messages: [user, { t: 'agent', id: 'legacy-thinking', text: '历史回复', thinking: thought }] });
  assert(!document.querySelector('.reasoning-content'), '无执行轨迹的历史摘要默认被解析');
  await click('.reasoning-panel > summary');
  await wait(() => document.querySelector('.reasoning-content strong'), '历史回复备用摘要入口不能渲染Markdown');
  assert(find('.reasoning-content strong').textContent === 'Testing helper robustness', '历史备用摘要仍显示原始星号');
  await click('.reasoning-panel > summary');
  assert(!document.querySelector('.reasoning-content'), '备用摘要收起后仍挂载全文');
  await patch({ messages: [user, activity(), { t: 'agent', text: '最终结论：合成测试有一项失败，证据可展开查看。', thinking: thought }] });
  await click('.development-process-toggle');
  await click('.reasoning-panel > summary');
  await click('[data-tool="exec_command"] > details > summary');
  window.__interaction.dispatch({ type: 'SET', payload: { themeMode: 'dark' } }); await frame();
  find('.chat-scroll').scrollTop = 0; find<HTMLInputElement>('#chatInput').focus();
  report.checks.push('任务结束自动收起、失败保留在外、历史Markdown及命令证据可重新展开；无轨迹的备用摘要按需解析');
}
run().then(() => { report.status = 'passed'; }).catch(error => { report.status = 'failed'; report.errors.push(String(error?.stack || error)); })
  .finally(() => { (window as any).__conversationPolishReport = report; });
