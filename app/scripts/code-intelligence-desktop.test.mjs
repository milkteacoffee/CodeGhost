import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const REQUIRED_TOOLS = ['project_overview', 'search_code', 'find_references', 'call_hierarchy'];
const SESSION_ID = 'task-e-native-acceptance';

function createSources(workspace) {
  const files = new Map();
  mkdirSync(join(workspace, 'src/auth'), { recursive: true });
  for (let position = 0; position < 220; position += 1) {
    files.set(`src/feature${position}.ts`, `export function feature${position}() { return ${position}; }\n`);
  }
  files.set('src/auth/login.ts', '// 用户登录校验\nexport function validateLogin(token: string) { return token.length > 10; }\nexport function openSession(token: string) { return validateLogin(token); }\nconst example = "validateLogin"; // validateLogin\n');
  for (const [path, content] of files) { writeFileSync(join(workspace, path), content); }
  return files;
}

async function waitFor(evaluate, expression, label, timeout = 30000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await evaluate(expression)) { return; }
    await pause(250);
  }
  throw new Error(`桌面代码理解验收超时：${label}`);
}

async function setInput(evaluate, text) {
  await evaluate(`(() => {
    const input = document.querySelector('#chatInput');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await pause(250);
}

async function configureLive(invoke, workspace) {
  const configured = await invoke('get_api_key', { providerId: 'qwen' });
  assert.ok(typeof configured === 'string' && configured.length > 10, '真实桌面验收需要原生凭据库已有的百炼密钥；不修改或输出密钥');
  const entries = {
    'codeghost.provider-config.v1': { providers: { qwen: { enabled: true, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen3.7-plus'], flagshipModel: 'qwen3.7-plus' } } },
    'codeghost.model-routing.v1': { strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: { qwen: ['qwen3.7-plus'] } },
    'codeghost.prefs.v1': { providerId: 'qwen', model: 'qwen3.7-plus', exec: 'autoedit', thinking: false, power: '低', ctxMax: 64000, workspacePath: workspace, defaultWorkspacePath: workspace, recentWorkspacePaths: [workspace], sidebarCollapsed: false, reviewCollapsed: false },
    'codeghost.agent-settings.v1': { executionRoundBudget: 8, hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false, webSearchEnabled: false, autoVerifyAfterEdits: false, customAgents: [], languageServers: [], mcpServers: [] },
    'codeghost.sessions': { work: [{ id: SESSION_ID, title: '任务 E 真实百炼代码库导航', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), workspacePath: workspace, workspaceKind: 'project', model: 'qwen3.7-plus', status: 'done', badge: ['done', '待验收'], time: '', meta: '合成工程，只读导航', chips: [], files: [], messages: [] }] },
  };
  for (const [key, value] of Object.entries(entries)) {
    await invoke('persistent_kv_set', { key, value: JSON.stringify(value) });
  }
}

async function liveNavigation(context, invoke) {
  const { evaluate, click, screenshot, send, workspace } = context;
  await evaluate('window.__codeghostFlushPersistentKv()');
  await configureLive(invoke, workspace);
  await send('Page.reload');
  await waitFor(evaluate, 'Boolean(document.querySelector("#chatInput"))', '重载完成');
  await setInput(evaluate, '仅对当前合成工作区做只读导航验收。必须先调用 project_overview，再用 search_code 检索“用户登录校验在哪”，根据真实结果调用 find_references 和 call_hierarchy（incoming）查 validateLogin。四种工具必须真实调用，不要用文本搜索替代。只准调用这四种只读工具，不准写文件、运行命令或访问其他工作区。最后写出实现文件、函数、调用者、引用数量，并说明 syntactic 不是语义作用域分析。');
  await click('[aria-label="发送任务"]');
  await waitFor(evaluate, 'Boolean(document.querySelector(".stop-task-btn"))', '任务启动');
  await waitFor(evaluate, '!document.querySelector(".stop-task-btn")', '四工具模型循环', 150000);
  assert.equal(await evaluate('Boolean(document.querySelector(".approval-modal"))'), false);
  await evaluate('window.__codeghostFlushPersistentKv()');
  const sessions = JSON.parse(await invoke('persistent_kv_get', { key: 'codeghost.sessions' }));
  const session = sessions.work.find(item => item.id === SESSION_ID);
  assert.ok(session);
  const tools = session.messages.flatMap(message => message.activity?.entries ?? []).filter(entry => entry.kind === 'tool');
  for (const tool of REQUIRED_TOOLS) {
    assert.ok(tools.some(entry => entry.tool === tool && entry.status === 'completed'), `没有完成真实工具：${tool}`);
  }
  assert.ok(tools.every(entry => REQUIRED_TOOLS.includes(entry.tool) && entry.status === 'completed'));
  const answer = session.messages.filter(message => ['text', 'agent', 'done'].includes(message.t)).map(message => message.text ?? '').join('\n');
  for (const expected of ['src/auth/login.ts', 'validateLogin', 'openSession']) { assert.ok(answer.includes(expected)); }
  assert.match(answer, /syntactic|语法/);
  await screenshot('E-live-navigation');
  return { tools, answer, model: 'qwen3.7-plus', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1' };
}

export async function runCodeIntelligenceJourney(context) {
  const { evaluate, screenshot, workspace, evidence } = context;
  const invoke = (command, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
  const sources = createSources(workspace);
  const report = { at: new Date().toISOString(), status: 'partial', boundary: '真实嵌入EXE、桌面WebView、原生代码索引；仅操作合成工程，不能外推到全部语言或任意仓库。' };
  try {
    const inspect = request => invoke('code_intelligence', { workspacePath: workspace, request });
    report.overview = await inspect({ operation: 'project_overview' });
    report.search = await inspect({ operation: 'search_code', query: '用户登录校验在哪' });
    assert.ok(report.search.items.slice(0, 5).some(item => item.relative_path === 'src/auth/login.ts'));
    report.references = await inspect({ operation: 'find_references', symbol: 'validateLogin' });
    assert.equal(report.references.total, 2);
    report.calls = await inspect({ operation: 'call_hierarchy', symbol: 'validateLogin', direction: 'incoming' });
    assert.equal(report.calls.edges[0].caller, 'openSession');
    const denied = await evaluate(`window.__TAURI_INTERNALS__.invoke('code_intelligence', {
      workspacePath: ${JSON.stringify(workspace)}, request: { operation: 'search_code', query: 'login', path_prefix: '../' }
    }).then(() => ({ accepted: true }), error => ({ accepted: false, error: String(error) }))`);
    assert.equal(denied.accepted, false);
    assert.match(denied.error, /工作区/);
    await setInput(evaluate, '@login');
    await waitFor(evaluate, '[...document.querySelectorAll(".autocomplete-item")].some(item => item.textContent.includes("login.ts"))', '文件候选');
    await screenshot('E-reference-navigation');
    if (process.argv.includes('--code-intelligence-live')) { report.live = await liveNavigation(context, invoke); }
    for (const [path, content] of sources) { assert.equal(readFileSync(join(workspace, path), 'utf8'), content); }
    report.status = 'passed';
  } catch (error) {
    report.error = String(error);
    throw error;
  } finally {
    writeFileSync(join(evidence, 'desktop-code-intelligence.json'), JSON.stringify(report, null, 2));
  }
}
