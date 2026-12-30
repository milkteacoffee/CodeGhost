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
  let wishScenario: 'unverified' | 'verify' | undefined;
  let checks = 0;
  const codeVersion = { fingerprint: 'd'.repeat(64), files: 1, scope: 'non-ignored-workspace', capturedAt: 1,
    runtimeId: 'a'.repeat(64), environmentFingerprint: 'b'.repeat(64), mutationRevision: 'c'.repeat(64) };
  window.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
    if (wishScenario === 'verify' && command === 'workspace_code_version') return codeVersion;
    if (wishScenario === 'verify' && command === 'prepare_command') {
      return { ticket: 'c'.repeat(64), directory: args.request.cwd, environment: '合成检查' };
    }
    if (wishScenario === 'verify' && command === 'discard_command') return;
    if (wishScenario === 'verify' && command === 'exec_command') {
      assert(args.cmd === 'node' && args.args?.join(' ') === '--check solution.js', '检查指令与期望目标不符');
      checks++;
      return { success: true, stdout: '', stderr: '', exit_code: 0,
        workspace_changes: { complete: true, total: 0, paths: [], entries: [], code_version: codeVersion } };
    }
    if (command === 'get_api_key') return 'fixture-only-key';
    if (command === 'path_exists') return { success: true, data: false };
    if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
    if (command === 'history_request' && args?.operation === 'facts_active') return { items: [], snapshot: 'actions-fixture', nextOffset: null };
    return invoke(command, args);
  };
  window.__TAURI__!.core.invoke = window.__TAURI_INTERNALS__.invoke;
  const question = { name: 'action_prompt', arguments: { question: '要记下这个待办吗？', actions: [
    { label: '确认记下', value: 'yes', variant: 'primary' }, { label: '暂不处理', value: 'no', variant: 'ghost' }] } };
  window.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body); requests++;
    if (wishScenario) {
      const delta = wishScenario === 'verify' && !checks ? { tool_calls: [{ index: 0, id: 'verify-' + requests, type: 'function',
        function: { name: 'exec_command', arguments: JSON.stringify({ cmd: 'node', args: ['--check', 'solution.js'], verification: true }) } }] }
        : { content: '语法检查通过。' };
      return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 2500, completion_tokens: 500 } }) + '\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    }
    const first = choiceTools++ % 2 === 0;
    if (!first) await pause(400);
    const delta = first ? { reasoning_content: '合成思考摘要。'.repeat(300), tool_calls: [{ index: 0, id: 'action-' + requests, type: 'function', function: { name: question.name, arguments: JSON.stringify(question.arguments) } }] }
      : { content: '已收到回答。执行 `git clone`，路径 `src/main.ts`，EACCES：project could not be found。\n\ngit.inboyu.com\n\n- 第一层\n  - 第二层\n\n| 操作 | 状态 |\n| --- | --- |\n| 回答 | 已记录 |' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 2500, completion_tokens: 500 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  saveAgentSettings({ ...getAgentSettings(), skillsEnabled: true, autoDiscoverSkills: false, autoVerifyAfterEdits: false });
  window.__interaction.dispatch({ type: 'SET', payload: { providerId: 'deepseek', model: 'DeepSeek V3.2', exec: 'autoedit', modalSettings: false, modalModels: false } });
  await pause(150);
  const send = async (text = '请通过交互卡片询问是否记下待办。') => {
    const textarea = document.querySelector<HTMLTextAreaElement>('#chatInput')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text);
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
  await wait(() => requests === beforeAuto + 2 && window.__interaction.read().sessions.work[0].status !== 'run', '放手去做未自主继续');
  const automatic = window.__interaction.read().sessions.work[0].messages.slice(firstAuto);
  assert(!automatic.some(item => item.actionPrompt || item.id?.startsWith('action-answer:')), '自动决策出现人工卡片或代答');
  assert(automatic.some(item => item.activity?.entries.some(entry => entry.label === '模型自主决策' && entry.status === 'completed')), '执行记录未标明模型决策');
  assert(!automatic.some(item => item.activity?.phase === 'waiting'), '自动决策留下待确认状态');
  assert(JSON.stringify(bodies[beforeAuto + 1]).includes('模型自动选择：确认记下'), '推荐未返回模型');
  report.checks.push('放手去做零点击接续，执行记录区分模型判断与人工回答');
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
  assert(document.querySelector('.cg-execution-trigger')?.textContent === '纯对话', '历史纯对话被误标为先出计划');
  document.querySelector<HTMLButtonElement>('.cg-execution-trigger')!.click();
  await wait(() => document.querySelector('.cg-execution-menu'), '纯对话执行菜单未展开');
  const chatWish = document.querySelector<HTMLButtonElement>('.cg-execution-menu [role=menuitemcheckbox]')!;
  assert(chatWish.disabled, '纯对话不能通过许愿直接启用工具');
  chatWish.click();
  assert(!document.querySelector('.cg-wish-controls') && document.querySelector('.cg-execution-trigger')?.textContent === '纯对话', '许愿意外改变了历史会话权限');
  document.querySelector<HTMLButtonElement>('.cg-execution-trigger')!.click(); await pause(80);
  window.__interaction.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'interaction-session-0', patch: { interactionMode: 'execute' } } });
  window.__interaction.dispatch({ type: 'SET', payload: { exec: 'autoedit' } });
  await pause(100);
  const trigger = () => document.querySelector<HTMLButtonElement>('.cg-execution-trigger')!;
  const openModes = async () => {
    trigger().click();
    await wait(() => document.querySelector('.cg-execution-menu'), '执行方式未展开');
    const items = [...document.querySelectorAll<HTMLButtonElement>('.cg-execution-menu [role^=menuitem]')];
    assert(items[3].getAttribute('role') === 'menuitemcheckbox', '许愿必须独立于权限组');
    assert(items.map(item => item.querySelector('strong')?.textContent).join('/') === '边问边审/先出计划/放手去做/许愿模式', '执行方式名称或顺序不符');
    for (const item of items) {
      const box = item.getBoundingClientRect();
      assert(box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth, '菜单选项超出视口');
    }
    return items;
  };
  const enterWish = async (auto = false) => {
    const items = await openModes();
    assert(items[auto ? 2 : 0].getAttribute('aria-checked') === 'true', '原模式未勾选');
    items[3].click();
    await wait(() => document.querySelector('.cg-wish-controls') && !document.querySelector('.cg-execution-menu'), '许愿设置缺失');
    assert(window.__interaction.read().exec === (auto ? 'fullauto' : 'autoedit') && trigger().textContent === (auto ? '放手去做' : '边问边审'), '许愿权限覆盖全局');
    assert(document.querySelector('#chatInput')?.getAttribute('aria-label') === '期望目标', '没有提示输入验收目标');
    const [duration, tokens] = document.querySelectorAll<HTMLInputElement>('.cg-wish-fields input');
    const unit = document.querySelector<HTMLSelectElement>('.cg-wish-fields select')!;
    assert(duration.value === '0.5' && unit.value === 'hours' && tokens.value === '200000', '新任务未载入默认值');
    return { duration, unit, tokens };
  };
  const change = async (field: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true })); await pause(40);
  };
  const { duration, unit, tokens } = await enterWish();
  await wait(() => document.activeElement?.id === 'chatInput', '选择许愿后焦点没有回到目标输入框');
  await change(duration, '0');
  assert(document.querySelector('.cg-wish-controls [role=alert]') && document.querySelector<HTMLButtonElement>('.send-btn')?.disabled, '无效时长未拦截');
  await change(duration, '2');
  unit.value = 'minutes'; unit.dispatchEvent(new Event('change', { bubbles: true })); await pause(40);
  assert(duration.value === '120', '两小时切换到分钟后时长错误');
  await change(duration, '7'); await change(tokens, '10');
  const beforeWish = requests;
  const session = () => window.__interaction.read().sessions.work.find(s => s.id === 'interaction-session-0')!;
  await send('修复登录超时并通过回归');
  await wait(() => session().status !== 'run' && session().messages.some(item => item.text?.includes('剩余 Token 不足')), '余额不足没有明确告知暂停原因');
  assert(session().messages.some(item => /本次请求未发出，预计至少需要 [0-9,]+ Token，剩余 10 Token/.test(item.text ?? '')), '未告知预计最低预算');
  assert(session().status === 'pending' && session().badge[1] === '许愿暂停', '额度不足被误报为执行失败');
  assert(requests === beforeWish && !document.querySelector('.cg-wish-controls') && trigger().textContent === '边问边审', '预算不足仍外发请求或遗留本次权限');
  report.checks.push('四种方式、许愿设置与校验、额度不足零发送、单次权限恢复');
  (await openModes())[2].click(); await pause(100);
  const second = await enterWish(true);
  await change(second.tokens, '45000');
  const goal = '改进列表排序并补齐回归测试';
  choiceTools = 0;
  await send(goal);
  await wait(() => document.querySelector('.cg-wish-progress') && requests >= beforeWish + 2, '未展示许愿进度或没有自主继续');
  const firstRequest = bodies[beforeWish];
  assert(JSON.stringify(firstRequest).includes(goal) && JSON.stringify(firstRequest).includes('许愿模式'), '模型未收到目标和执行约定');
  assert(firstRequest.max_tokens > 0 && firstRequest.max_tokens < 45000, '请求未设置可用输出上限');
  assert(JSON.stringify(bodies[beforeWish + 1]).includes('模型自动选择：确认记下'), '许愿模式要求手动选择');
  document.querySelector<HTMLButtonElement>('.stop-task-btn')!.click();
  await wait(() => session().status !== 'run' && !document.querySelector('.cg-wish-progress'), '停止后运行未结束');
  await pause(450);
  assert(requests === beforeWish + 2 && session().messages.some(item => item.text?.includes('已手动停止')), '停止后仍继续或缺少停止说明');
  (await openModes())[0].click(); await pause(100);
  await enterWish();
  window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }); await pause(120);
  assert(!document.querySelector('.cg-wish-controls') && window.__interaction.read().exec === 'autoedit', '许愿配置泄漏到其他会话');
  window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0' } }); await pause(120);
  document.querySelector<HTMLButtonElement>('[aria-label="退出许愿模式"]')?.click();
  await pause(80);
  assert(trigger().textContent === '边问边审', '退出后没有恢复上一次执行方式');
  report.checks.push('期望目标和上限送达、自动选择、运行中剩余额度、停止、跨会话隔离与退出');
  const checkGoal = '用 node --check 检查 solution.js 的语法并报告结果。';
  (await openModes())[2].click(); await pause(100);
  for (const scenario of ['unverified', 'verify'] as const) {
    wishScenario = scenario;
    const start = requests;
    await enterWish(true);
    await send(checkGoal);
    await wait(() => requests > start && session().status !== 'run' && !document.querySelector('.cg-wish-progress'), '许愿检查没有结束');
    const result = session().messages.findLast(item => item.longDevelopment?.wish);
    assert(result?.longDevelopment?.wish?.usedTokens === (requests - start) * 3000, '任务用量未独立结算');
    if (scenario === 'unverified') {
      assert(requests === start + 3 && session().status === 'pending' && result?.longDevelopment?.pause === 'no-progress',
        '口头报喜没有按无进展暂停');
    } else {
      assert(checks === 1 && requests === start + 2 && result?.verification?.status === 'passed' && session().status === 'done'
        && !result.longDevelopment?.pause, '验证通过后没有及时交付 ' + JSON.stringify({ checks, requests: requests - start,
        status: session().status, verification: result?.verification?.status }));
    }
    assert(trigger().textContent === '放手去做', '许愿结束后未保留授权方式');
  }
  wishScenario = undefined;
  report.checks.push('模型口头报喜不能通过，检查回执通过后复核交付、用量独立结算、恢复常规模式');
  (window as any).__wishCapture = async (view: string, themeMode: 'dark' | 'light') => {
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode } });
    await pause(120);
    if (view === 'menu') {
      document.querySelector<HTMLButtonElement>('[aria-label="退出许愿模式"]')?.click();
      await pause(50);
      await openModes();
    }
    else document.querySelector<HTMLButtonElement>('.cg-execution-menu [role=menuitemcheckbox]')!.click();
    await pause(160);
    if (view !== 'menu') {
      const fields = document.querySelector<HTMLElement>('.cg-wish-controls')!;
      assert(fields.scrollWidth <= fields.clientWidth, '预算设置溢出');
      document.querySelector<HTMLButtonElement>('[aria-label="退出许愿模式"]')!.blur();
    }
  };
  report.status = 'passed';
}
void run().catch(error => { report.status = 'failed'; report.errors.push(String(error.stack ?? error)); }).finally(() => {
  (window as any).__executionActionsReport = report;
});
