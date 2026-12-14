import './interaction-performance.browser';
import { getAgentSettings, saveAgentSettings, newMcpServer } from '../api/agentSettings';
import { saveProviderOverride } from '../api/providerConfigStore';
import { recordMcpAuditEntry, listMcpAuditEntries } from '../api/mcpAudit';
import { CURRENT_VERSION } from '@generated/version-history';

const report = { status: 'running', checks: [] as string[], errors: [] as string[], scope: '真实 Shell 设置界面，独立合成 IPC；不发模型请求，不修改个人配置' };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
async function wait(predicate: () => unknown, message: string) {
  const deadline = performance.now() + 10000;
  while (!predicate()) { if (performance.now() > deadline) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 25)); }
  await frame();
}
const visible = (element: Element) => (element as HTMLElement).getClientRects().length > 0;
function button(text: string) {
  const element = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item =>
    (item.textContent?.trim() === text || item.classList.contains('settings-disclosure-trigger') && item.querySelector('span')?.textContent?.trim() === text) && visible(item));
  if (!element) throw new Error('缺少可见按钮：' + text);
  return element;
}
async function page(tab: string) {
  console.info('[settings-test] page ' + tab);
  window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: tab as 'general' } });
  await wait(() => document.querySelector('.settings-workspace'), '设置未打开');
  await frame();
}
async function open(text: string) {
  const trigger = button(text);
  if (trigger.getAttribute('aria-expanded') !== 'true') { trigger.click(); await frame(); }
  return trigger;
}
async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', 'Shell 未就绪');
  console.info('[settings-test] Shell ready');
  saveProviderOverride('openai', { models: ['fixture-model'], flagshipModel: 'fixture-model',
    modelCapabilities: { 'fixture-model': { outputTypes: ['image'] } } });
  window.__interaction.dispatch({ type: 'SET', payload: { mmProvider: 'openai' } });
  await page('models');
  await wait(() => [...document.querySelectorAll('button')].some(element => element.textContent?.includes('高级配置（可选）') && visible(element)), '高级配置入口未显示');
  const advanced = [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.includes('高级配置（可选）') && visible(element))!;
  advanced.click(); await frame();
  console.info('[settings-test] advanced opened');
  const labels = ['模型能力与协议', '价格、倍率与余额', '失败计数', '连接诊断与自动路由'];
  const rows = labels.map(label => [...document.querySelectorAll<HTMLButtonElement>('.settings-disclosure-trigger')].find(element => element.textContent?.trim() === label && visible(element))).filter(Boolean) as HTMLButtonElement[];
  assert(rows.length >= 3, '同级配置入口缺失');
  assert(rows.every(element => Math.abs(element.getBoundingClientRect().height - 48) < 1), '同级设置卡片行高不一致');
  await open('模型能力与协议');
  const reset = button('恢复自动识别'); reset.click(); await frame();
  assert(document.querySelector('.model-generation-settings [role="status"]')?.textContent?.includes('已恢复自动识别'), '恢复自动识别缺少反馈');
  assert(document.querySelector('[aria-label="模型输出能力"]')?.textContent === '文本', '恢复后手工输出声明没有清除');
  const modelTrigger = button('模型能力与协议'); modelTrigger.click(); await frame();
  assert(modelTrigger.getAttribute('aria-expanded') === 'false', '卡片未折叠');
  await open('模型能力与协议');
  assert(document.querySelector('.model-generation-settings [role="status"]')?.textContent?.includes('已恢复自动识别'), '折叠丢失表单状态');
  report.checks.push('模型同级卡片高度统一，恢复自动识别可点击且反馈准确，折叠不丢草稿');
  // 合成配置清理草稿后切页，沿用生产取消行为。
  button('取消').click(); await frame();
  await page('general');
  assert(!document.querySelector('.developer-options'), '仍显示更多专业选项');
  const general = await open('专业配置');
  general.focus();
  assert(Boolean(document.getElementById(general.getAttribute('aria-controls')!)), '折叠按钮缺少关联内容');
  await page('search'); assert(document.querySelector('.settings-state')?.textContent === '当前使用', '当前使用仍是按钮');
  await page('language'); assert(!document.body.textContent?.includes('更多专业选项'), '开发者仍有多余外层');
  const synthetic = { ...newMcpServer(), id: 'fixture-merged-mcp', name: '合成 MCP 服务', endpoint: 'fixture-server', enabled: true };
  saveAgentSettings({ ...getAgentSettings(), mcpServers: [synthetic] });
  recordMcpAuditEntry({ serverId: synthetic.id, serverName: synthetic.name, toolName: 'fixture-tool', durationMs: 4, outcome: 'failed', detail: '合成失败摘要' });
  const calls: Array<{ command: string; args: Record<string, any> }> = [];
  const original = window.__TAURI_INTERNALS__.invoke;
  let connected = false;
  // 连接与导出只回合成回执，禁止启动外部程序或写真实文件。
  window.__TAURI_INTERNALS__.invoke = (async (command: string, args: Record<string, any> = {}) => {
    if (['mcp_connect', 'mcp_disconnect', 'export_mcp_audit'].includes(command)) calls.push({ command, args });
    if (command === 'plugin:dialog|save') return 'D:/fixture/mcp-audit.json';
    if (command === 'codeghost_recovery_status') return { supported: true, reason: '', points: [
      { schemaVersion: 1, version: '0.0.5.7', sha256: 'a'.repeat(64), bytes: 53778944, createdAt: 1795773600000 },
      { schemaVersion: 1, version: '0.0.5.6', sha256: 'b'.repeat(64), bytes: 53772800, createdAt: 1795763600000 },
    ], unavailable: 0, retention: 2, currentSha256: 'a'.repeat(64) };
    if (command === 'model_trace_status') return { mode: 'off', retentionDays: 30, directory: 'D:/fixture/model-trace', fileCount: 0,
      totalBytes: 0, maxTotalBytes: 134217728, maxFiles: 4000 };
    if (command === 'export_mcp_audit') return null;
    if (command === 'mcp_connect') { connected = true; return { server_id: synthetic.id, name: synthetic.name, connected: true, pid: 0, tools: [], capabilities: { tools: true, resources: false, prompts: false } }; }
    if (command === 'mcp_disconnect') { connected = false; return null; }
    if (command === 'mcp_list_servers') return connected ? [{ server_id: synthetic.id, connected: true, tools: [] }] : [];
    return original(command, args);
  }) as typeof original;
  await page('mcp'); assert(!document.querySelector('.developer-options'), 'MCP 仍有多余外层');
  assert(document.querySelector('#settings-title')?.textContent === '技能与连接器', '旧 MCP 入口未归并技能仓库');
  assert(document.querySelector('#capability-tab-mcp')?.getAttribute('aria-selected') === 'true', '旧 MCP 入口未定位 MCP 分类');
  assert(!document.querySelector('.developer-segments'), 'MCP 仍然作为开发者页面');
  assert(!document.querySelector('.skills-catalog-options'), 'MCP 分类仍显示无关技能开关');
  const serverButton = [...document.querySelectorAll<HTMLButtonElement>('.skills-card-open')].find(element => element.textContent?.includes(synthetic.name));
  assert(serverButton, '现有 MCP 配置迁移丢失'); serverButton!.click(); await frame();
  assert(calls.length === 0, '选择详情触发连接或执行');
  button('连接测试').click(); await wait(() => document.querySelector('.skill-detail-form [role="status"]')?.textContent?.includes('已连接'), '连接状态未更新');
  assert(calls.find(item => item.command === 'mcp_connect')?.args.request.cwd === 'D:/fixture/interaction-project', '合并丢失工作区 cwd');
  button('断开连接').click(); await frame(); assert(calls.some(item => item.command === 'mcp_disconnect'), '断开入口丢失');
  button('浏览目录').click(); await frame();
  assert(document.querySelector('.preset-category'), '连接器目录迁移丢失');
  assert(calls.filter(item => item.command === 'mcp_connect').length === 1, '浏览目录自动启动服务');
  const addPreset = [...document.querySelectorAll<HTMLButtonElement>('.preset-category button')].find(element => !element.disabled);
  assert(addPreset, '目录不能添加预设'); addPreset!.click(); await frame();
  assert(getAgentSettings().mcpServers.length === 2 && getAgentSettings().mcpServers[1].enabled === false, '目录添加丢配置或自动启用');
  button('收起目录').click(); await frame();
  button('添加 Server').click(); await frame();
  assert(getAgentSettings().mcpServers.length === 3, '添加 Server 丢失已有配置');
  assert(document.querySelector('[aria-label="MCP 名称"]'), '新增配置未显示在详情');
  await open('调用审计');
  assert(document.querySelector('.mcp-audit-settings')?.textContent?.includes('合成失败摘要'), '审计摘要迁移丢失');
  button('导出 MCP 审计').click(); await wait(() => calls.some(item => item.command === 'export_mcp_audit'), '审计导出未执行');
  assert(!JSON.stringify(calls.find(item => item.command === 'export_mcp_audit')?.args).includes('serverId'), '审计导出泄漏配置ID');
  button('清空审计').click(); await frame();
  assert(listMcpAuditEntries().length === 0 && getAgentSettings().mcpServers.length === 3, '清空审计影响服务配置');
  report.checks.push('MCP 唯一入口、旧跳转兼容、目录和添加、显式连接 cwd、审计导出清空及停用边界');
  report.checks.push('常规、搜索、代码智能与 MCP 的分组和状态保持一致');
  await page('about');
  assert(document.querySelector('.about-hero .about-check-update'), '检查更新未置于版本标题旁');
  assert(!document.querySelector('.about-latest'), '关于页重复版本卡片未移除');
  assert(!document.querySelector('.about-update-head h3'), '仍有巨大更新信息标题');
  assert(document.querySelector('.version-history'), '更新历史时间线丢失');
  assert(document.querySelectorAll('.about-version-update.settings-card').length === 1, '关于页没有唯一信息卡');
  assert(![...document.querySelectorAll('.settings-disclosure-trigger')].some(element => element.textContent?.trim() === '构建信息'), '构建信息仍是独立卡片');
  assert(document.querySelector('.about-release-timeline code')?.textContent?.length, '版本来源信息丢失');
  assert(![...document.querySelectorAll('.version-history .version-meta strong')].some(element => element.textContent === CURRENT_VERSION), '历史列表重复当前版本号');
  report.checks.push('关于页合并版本操作并保留时间线');
  saveAgentSettings({ ...getAgentSettings(), webSearchProvider: 'official' });
  for (const theme of ['dark', 'light', 'minimal'] as const) {
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }); await frame();
    await page('diagnostics');
    const selects = [...document.querySelectorAll<HTMLElement>('.trace-settings-fields .cg-select-trigger')];
    assert(document.querySelectorAll('.support-pane > .settings-card').length === 5, '诊断页面未统一五个卡片区块');
    assert(document.querySelector('[aria-label="诊断与沙箱"] .settings-disclosure-trigger'), '沙箱未并入诊断卡片');
    assert(document.querySelector('[aria-label="恢复与回退"] > header')?.textContent?.includes('创建恢复点'), '创建恢复点未移到卡片标题栏');
    assert(document.querySelectorAll('.recovery-point-row').length === 2, '恢复点列表丢失');
    assert(document.querySelector<HTMLButtonElement>('.recovery-point-row .danger')?.disabled, '当前运行版本不应可回退到自身');
    assert(selects.length === 2, 'Trace 下拉框缺失');
    const boxes = selects.map(element => element.getBoundingClientRect());
    assert(Math.abs(boxes[0].width - boxes[1].width) < 1 && Math.abs(boxes[0].top - boxes[1].top) < 1, 'Trace 控件未等宽并排');
    assert(selects.every(element => getComputedStyle(element).borderTopWidth === '0px'), 'Trace 下拉残留黑边');
    assert(document.querySelector('.settings-content')!.scrollWidth <= document.querySelector('.settings-content')!.clientWidth + 1, '设置产生横向溢出');
    report.checks.push(`${theme}：Trace 等宽、无黑边、设置内容无横向溢出`);
  }
  report.status = 'passed';
}
Object.assign(window, { __settingsStandardCapture: async (tab: string, theme: 'dark' | 'light') => {
  window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } });
  await page(tab === 'recovery' ? 'diagnostics' : tab);
  if (tab === 'models') {
    const advanced = [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.includes('高级配置（可选）') && visible(element));
    if (advanced?.getAttribute('aria-expanded') === 'false') { advanced.click(); await frame(); }
  }
  if (tab === 'diagnostics') document.querySelector('.trace-settings-fields')?.scrollIntoView({ block: 'center' });
  else document.querySelector('.settings-content')?.scrollTo(0, 0);
  await frame();
} });
run().catch(error => { report.status = 'failed'; report.errors.push(String(error?.stack || error)); }).finally(() => {
  Object.assign(window, { __settingsStandardReport: report });
});
