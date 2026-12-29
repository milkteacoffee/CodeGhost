import './interaction-performance.browser';
import '../globals.css';
import { getAgentSettings, saveAgentSettings } from '../api/agentSettings';
import { persistentStorage } from '../api/persistentKv';

const report = { status: 'running', checks: [] as string[], errors: [] as string[], scope: 'PC真实Shell和原Agent循环、合成原生IPC与SSE；不访问个人模型或业务远端' };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const wait = async (condition: () => unknown, label: string) => {
  const deadline = Date.now() + 10000;
  while (!condition()) { if (Date.now() > deadline) throw new Error(label); await pause(20); }
};
const assert = (value: unknown, label: string) => { if (!value) throw new Error(label); };
function visibleAction(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('.cg-action-prompt-actions button:not(:disabled)')!;
  assert(button, '没有可用选项');
  button.scrollIntoView({ block: 'center' });
  const bounds = button.getBoundingClientRect();
  assert(bounds.width > 0 && bounds.height > 0 && !button.closest('details:not([open])'), '确认卡片被折叠或隐藏');
  const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
  assert(hit === button || button.contains(hit), '确认卡片无法被鼠标命中');
  return button;
}
let requests = 0, choiceTools = 0;
const bodies: any[] = [];
async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', 'Shell未就绪');
  window.__CODEGHOST_TEST__ = true;
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
    if (command === 'get_api_key') return 'fixture-only-key';
    if (command === 'path_exists') return { success: true, data: false };
    if (command === 'read_project_instructions') return [];
    if (command === 'history_request' && args?.operation === 'facts_active') return { items: [], snapshot: 'actions-fixture', nextOffset: null };
    return invoke(command, args);
  };
  window.__TAURI__!.core.invoke = window.__TAURI_INTERNALS__.invoke;
  const question = { name: 'action_prompt', arguments: { question: '要记下这个待办吗？', actions: [
    { label: '确认记下', value: 'yes', variant: 'primary' }, { label: '暂不处理', value: 'no', variant: 'ghost' }] } };
  window.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body); requests++;
    const first = choiceTools++ % 2 === 0;
    if (!first) await pause(400);
    const delta = first ? { reasoning_content: '合成思考摘要。'.repeat(300), tool_calls: [{ index: 0, id: 'action-' + requests, type: 'function', function: { name: question.name, arguments: JSON.stringify(question.arguments) } }] }
      : { content: '已收到回答。执行 `git clone`，路径 `src/main.ts`，EACCES：project could not be found。\n\ngit.inboyu.com\n\n- 第一层\n  - 第二层\n\n| 操作 | 状态 |\n| --- | --- |\n| 回答 | 已记录 |' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  saveAgentSettings({ ...getAgentSettings(), skillsEnabled: true, autoDiscoverSkills: false, autoVerifyAfterEdits: false });
  window.__interaction.dispatch({ type: 'SET', payload: { providerId: 'deepseek', model: 'DeepSeek V3.2', exec: 'autoedit', modalSettings: false, modalModels: false } });
  await pause(150);
  const send = async () => {
    const textarea = document.querySelector<HTMLTextAreaElement>('#chatInput')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '请通过交互卡片询问是否记下待办。');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(80);
    const button = document.querySelector<HTMLButtonElement>('.send-btn')!; assert(button && !button.disabled, '发送按钮不可用'); button.click();
  };
  const initialMessageCount = window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.messages.length ?? 0;
  await send();
  await wait(() => document.querySelector('.cg-action-prompt-actions button:not(:disabled)')
    || window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.messages.slice(initialMessageCount).some(item => item.t === 'error'),
  '提问或准备结果未返回');
  const promptReady = document.querySelector('.cg-action-prompt-actions button:not(:disabled)');
  assert(promptReady, '模型循环未产生交互卡片：' + JSON.stringify({ requests,
    status: window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.status,
    errors: window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.messages.filter(item => item.t === 'error').map(item => item.text),
    messages: window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.messages.slice(-3).map(item => ({ t: item.t, text: item.text?.slice(0, 200) })) }));
  document.querySelector<HTMLElement>('.reasoning-panel > summary')?.click();
  await pause(20);
  const selected = document.querySelector<HTMLButtonElement>('.cg-action-prompt-actions button.primary')!;
  visibleAction();
  selected.click(); selected.click();
  await wait(() => document.querySelector('.cg-action-prompt.is-resolved')?.textContent?.includes('已确认'), '点击未保存回答');
  assert(!document.querySelector('.cg-action-prompt.is-resolved button'), '确认卡片未收缩');
  assert(document.querySelectorAll('.reasoning-latest-text').length === 0, '确认后仍展示旧思考预览');
  await wait(() => document.querySelector('.assistant-turn-tail')?.textContent?.includes('正在等待模型处理您的选择'), '没有真实的选择处理状态');
  assert(document.querySelectorAll('.assistant-turn-tail').length === 1, '回答后重复展示了旧状态尾');
  const answers = window.__interaction.read().sessions.work[0].messages.filter(item => item.id?.startsWith('action-answer:'));
  assert(answers.length === 1 && answers[0].text === '我选择：确认记下', '没有持久化唯一用户选择消息');
  assert(window.__interaction.read().sessions.work[0].messages.some(message => message.actionPrompt?.status === 'answered' && message.thinking?.includes('合成思考摘要')), '折叠不能删除已收到的思考摘要');
  assert(!document.querySelector('.reasoning-content'), '确认后仍展开旧思考正文');
  await wait(() => window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.status !== 'run', 'Agent未接续完成');
  assert(requests === 2, '双击重复请求');
  assert(JSON.stringify(bodies[1]).includes('用户选择了：确认记下'), '选择未返回原模型循环');
  assert([...document.querySelectorAll<HTMLButtonElement>('.cg-action-prompt-actions button')].every(button => button.disabled), '历史卡片仍可执行');
  report.checks.push('真实输入发送、原生工具提问、内联卡片、双击单次结算、原循环收到回答、历史禁用');
  for (const theme of ['dark', 'light'] as const) {
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }); await pause(100);
    const markdown = document.querySelector('.chat-message-list .msg-agent .response-markdown.md-typography');
    assert(markdown, '正文未渲染');
    const container = document.querySelector<HTMLElement>('#app')!;
    const text = document.querySelector<HTMLElement>('.md-inline-command')!;
    const file = document.querySelector<HTMLElement>('.md-inline-path')!;
    const error = document.querySelector<HTMLElement>('.md-semantic-error')!;
    assert(text && file && error, '语义样式缺失');
    assert(getComputedStyle(text).color !== getComputedStyle(file).color, '指令和路径实际颜色相同');
    assert(getComputedStyle(error).backgroundColor !== 'rgba(0, 0, 0, 0)', '错误背景不可见');
    const prose = text.closest('.md-typography')!;
    const expected = document.createElement('span'); expected.style.color = getComputedStyle(container).getPropertyValue('--ink'); container.append(expected);
    await wait(() => getComputedStyle(prose).color === getComputedStyle(expected).color, '主题切换后正文颜色未收敛');
    assert(getComputedStyle(prose).color === getComputedStyle(expected).color, '正文仍被旧样式压暗：' + JSON.stringify({ theme,
      color: getComputedStyle(prose).color, expected: getComputedStyle(expected).color,
      ink: getComputedStyle(prose).getPropertyValue('--ink'), classes: prose.className })); expected.remove();
    assert(document.querySelector('a[href="https://git.inboyu.com"] .response-link-mark'), '裸域名链接缺失');
    const nested = document.querySelector('.md-typography ul ul'); assert(nested && getComputedStyle(nested).listStyleType === 'circle', '嵌套列表未分层');
  }
  report.checks.push('深浅主题正文亮度、指令/路径/错误实际颜色、裸域名和嵌套列表');
  await send();
  await wait(() => document.querySelectorAll('.cg-action-prompt-actions button:not(:disabled)').length > 0, '第二次提问未出现');
  visibleAction();
  const beforeStop = requests;
  document.querySelector<HTMLButtonElement>('.stop-task-btn')!.click();
  await wait(() => [...document.querySelectorAll<HTMLButtonElement>('.cg-action-prompt-actions button')].every(button => button.disabled), '停止未取消卡片');
  await pause(100); assert(requests === beforeStop, '停止后仍发起模型请求');
  assert(JSON.stringify(window.__interaction.read().sessions.work[0].messages).includes('"status":"cancelled"'), '取消状态未留档');
  assert((persistentStorage.getItem('codeghost.sessions') ?? '').includes('actionPrompt'), '交互记录未落盘');
  report.checks.push('停止取消等待、不发后续请求、确认和取消保留会话记录');
  window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }); await pause(100);
  assert(!document.querySelector('.cg-action-prompt'), '会话切换泄露上一会话卡片');
  window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0' } }); await pause(100);
  assert([...document.querySelectorAll<HTMLButtonElement>('.cg-action-prompt-actions button')].every(button => button.disabled), '返回会话恢复了旧回调');
  report.checks.push('切换会话后旧卡只读、不重放选择');
  window.__interaction.dispatch({ type: 'SET', payload: { exec: 'fullauto' } });
  await pause(100); choiceTools = 0;
  const beforeAuto = requests, firstAuto = window.__interaction.read().sessions.work[0].messages.length;
  await send();
  await wait(() => requests === beforeAuto + 2 && window.__interaction.read().sessions.work[0].status !== 'run', '完全控制未自主继续');
  const automatic = window.__interaction.read().sessions.work[0].messages.slice(firstAuto);
  assert(!automatic.some(item => item.actionPrompt || item.id?.startsWith('action-answer:')), '自动决策出现人工卡片或代答');
  assert(automatic.some(item => item.activity?.entries.some(entry => entry.label === '模型自主决策' && entry.status === 'completed')), '执行记录未标明模型决策');
  assert(!automatic.some(item => item.activity?.phase === 'waiting'), '自动决策留下待确认状态');
  assert(JSON.stringify(bodies[beforeAuto + 1]).includes('模型自动选择：确认记下'), '推荐未返回模型');
  report.checks.push('完全控制零点击接续，执行记录区分模型判断与人工回答');
  window.__interaction.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'interaction-session-0', patch: { interactionMode: 'chat' } } });
  await pause(100); choiceTools = 0;
  const beforeChat = requests;
  await send();
  await wait(() => document.querySelector('.cg-action-prompt-actions button:not(:disabled)'), '纯对话模式提问被项目目录匹配错误禁用');
  const chatBody = bodies[beforeChat];
  assert(chatBody.tools.length === 1 && chatBody.tools[0].function.name === 'action_prompt', '纯对话模式暴露了执行工具');
  visibleAction().click();
  await wait(() => window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0')?.status !== 'run', '纯对话选择后未接续');
  assert(requests === beforeChat + 2, '纯对话选择重复或丢失模型请求');
  report.checks.push('纯对话卡片可选择、不依赖项目目录、不暴露执行工具、原循环接续');
  report.status = 'passed';
}
void run().catch(error => { report.status = 'failed'; report.errors.push(String(error.stack ?? error)); }).finally(() => {
  (window as any).__executionActionsReport = report;
});
