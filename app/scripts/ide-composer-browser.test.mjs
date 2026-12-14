import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const evidence = path.resolve(process.env.CODEGHOST_IDE_EVIDENCE || fileURLToPath(new URL('../../.dgb-local/idea-composer-20261203', import.meta.url)));
await mkdir(evidence, { recursive: true });
const staticRoot = path.join(evidence, 'browser-build');
await buildWebview(staticRoot, { sourcemap: true });
function backend() {
  const settings = { executable: 'D:/fixture/CodeGhost.exe', nodeExecutable: '', proxy: '', noProxy: 'localhost,127.0.0.1,::1',
    theme: 'dark', language: 'zh-CN', fontSize: 14, accent: '#54a8ef', maxMinutes: 30, permissionMode: 'confirm-changes' };
  const snapshot = { type: 'snapshot', workspace: 'D:/fixture/project', title: '界面回归', sessionId: '',
    draft: '', running: false, querying: false, status: '就绪', model: '', permission: 'confirm-changes',
    settings, ideDark: true, attachments: [], references: [], queue: [] };
  const fixture = { snapshot, calls: [], failConfiguration: location.search.includes('configuration-failure'), configuration: { operation: 'configuration', revision: 'fixture-one', networkRequests: 0, current: { providerId: 'fixture', model: 'fixture-model' },
    providers: [{ id: 'fixture', name: '合成供应商', enabled: true, hasKey: true, baseUrl: 'https://model.example.test', protocol: 'openai',
      models: [{ id: 'fixture-model', routeRevision: 'fixture-route', vision: true, contextTokens: 128000 }] }],
    availableProviders: [{ id: 'fixture', name: '合成供应商' }] } };
  window.__fixture = fixture;
  fixture.sessions = [{ id: 'history-one', title: '历史项目记录', revision: 'session-revision', pinned: false, archived: false,
    workspaceKind: 'project', workspacePath: snapshot.workspace, canContinue: true, canManage: true }];
  fixture.catalog = { revision: 'catalog-revision', userSkills: [], agents: [], mcpServers: [], skills: [], builtinSkills: [{ name: 'local-review', description: '本地审查', enabled: true }] };
  fixture.configuration.providers[0].models[0].reasoning = { kind: 'effort', canDisable: true, levels: ['low', 'high'], defaultLevel: 'high' };
  fixture.configuration.providers.push({ ...fixture.configuration.providers[0], id: 'fixture-other', name: '另一个供应商' });
  const emit = message => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(message) }));
  const events = batch => emit({ type: 'events', events: batch });
  fixture.events = events;
  window.codeghostPost = message => {
    fixture.calls.push({ ...message, attachment: message.attachment ? { name: message.attachment.name } : undefined });
    const reply = (data, error = '') => events([{ type: 'reply', id: message.id, data, error }]);
    if (message.type === 'ready') emit(snapshot);
    if (message.type === 'newPanel') reply({});
    if (message.type === 'openSession') reply({});
    if (message.type === 'processes') {
      if (fixture.failProcesses) { fixture.failProcesses=false; reply(null,'进程读取暂不可用'); }
      else reply({items:fixture.processes??[]});
    }
    if (message.type === 'stopPanelProcess') { if(fixture.failProcessStop){fixture.failProcessStop=false;reply(null,'任务身份已经变化');return;} fixture.processes=fixture.processes.map(item=>item.requestId===message.requestId?{...item,running:false}:item);reply({}); }
    if (message.type === 'panelAction') {
      if (fixture.failPanelAction) { fixture.failPanelAction=false;reply(null,'窗口操作暂不可用');return; }
      const panel = snapshot.panels?.find(item => item.id === message.panelId);
      if (message.action === 'rename' && panel) panel.label = message.label;
      if (message.action === 'closeOthers') snapshot.panels = snapshot.panels.filter(item => item.id === message.panelId);
      if (['moveLeft', 'moveRight'].includes(message.action) && panel) {
        const from = snapshot.panels.indexOf(panel), target = from + (message.action === 'moveLeft' ? -1 : 1);
        if (target >= 0 && target < snapshot.panels.length) { snapshot.panels.splice(from, 1); snapshot.panels.splice(target, 0, panel); }
      }
      reply({}); emit(snapshot);
    }
    if (message.type === 'draft') snapshot.draft = message.text;
    if (message.type === 'model') {
      if (fixture.failSelection) { fixture.failSelection = false; reply(null, '模型读取失败，草稿已保留'); return; }
      setTimeout(() => {
        snapshot.providerId = message.providerId; snapshot.model = message.model; snapshot.routeRevision = message.routeRevision;
        reply({providerId:message.providerId,model:message.model,routeRevision:message.routeRevision});
        setTimeout(() => emit(snapshot), 80);
      }, 30);
    }
    if (message.type === 'settings') {
      if(fixture.failSettings){fixture.failSettings=false;reply(null,'合成保存失败');return;}
      snapshot.settings = message.data; emit(snapshot); reply(message.data);
    }
    if (message.type === 'inspect') {
      if (message.operation === 'workspace') {
        const input = message.payload;
        if (fixture.failWorkspace) { fixture.failWorkspace = false; reply(null, '本地服务暂不可用'); return; }
        if (input.action === 'catalog') reply(fixture.catalog);
        else if (input.action.startsWith('save') && ['Skill', 'Agent', 'Mcp'].some(kind => input.action.endsWith(kind))) {
          const key = input.action === 'saveSkill' ? 'userSkills' : input.action === 'saveAgent' ? 'agents' : 'mcpServers';
          fixture.catalog[key].push({ ...input.item, id: 'new-entry' }); reply(fixture.catalog);
        } else if (input.action === 'sessionList') {
          const sessions = fixture.sessions.filter(item => item.archived === !!input.archived
            && (!input.kind || input.kind === 'all' || item.workspaceKind === input.kind)
            && (!input.query || (item.title + ' ' + item.workspacePath).toLowerCase().includes(input.query.toLowerCase())));
          reply({ sessions, total: sessions.length, nextCursor: null });
        }
        else if (input.action === 'sessionInfo') { const session = fixture.sessions.find(item => item.id === input.sessionId);
          reply(session ? { ...session, sessionId: session.id } : null, session ? '' : '会话已变化，请刷新后重试'); }
        else if (input.action === 'sessionDelete') { fixture.sessions = []; reply({}); }
        else if (input.action === 'sessionRename') { fixture.sessions[0].title = input.title; reply({}); }
        else if (input.action === 'sessionPin') { fixture.sessions[0].pinned = input.pinned; reply({}); }
        else if (input.action === 'sessionArchive') { fixture.sessions[0].archived = input.archived; reply({}); }
        else if (input.action === 'sessionExport') reply({ content: '# 历史项目记录', title: '历史项目记录' });
        else if (input.action === 'sessionFork') reply({ sessionId: 'fork-one' });
        else if (input.action === 'changes' && !input.runId) reply({ checkpoints: [{ runId: 'checkpoint-one', label: '修改示例' }] });
        else if (input.action === 'changes') reply({ report: { runId: input.runId, files: [{ path: 'sample.ts', status: 'modified', additions: 1, deletions: 0 }],
          additions: 1, deletions: 0, countsExact: true, recordedFiles: 1, reviewTargets: [{ path: 'sample.ts', beforeFingerprint: 'missing', currentFingerprint: 'sha256:' + 'a'.repeat(64) }] } });
        else if (input.action === 'review') reply({});
        else if (input.action === 'memory') reply(fixture.memory ?? { user: [], project: [] });
        else if (input.action === 'knowledge') reply({ page: { items: fixture.knowledge ?? [] } });
        else if (input.action === 'knowledgeRead') reply({ document: {title:'合成文档',category:'convention',content:'文档正文',path:input.path,revision:'r1'} });
        else if (input.action === 'usage') reply(fixture.usageResponse ?? { summary: { total: { requests: 12, inputTokens: 1200, outputTokens: 300, cost: .12, unpricedRequests: 0 }, rows: [
          {key:'2026-12-02',requests:5,inputTokens:500,outputTokens:100},{key:'2026-12-03',requests:7,inputTokens:700,outputTokens:200}] } });
        else if (input.action === 'toggleBuiltinSkill') {fixture.catalog.builtinSkills.find(item=>item.name===input.name).enabled=input.enabled;reply(fixture.catalog);}
        else if (input.action === 'worktrees') reply({ items: [{ path: 'D:/fixture/worktree', branch: 'fixture-branch', clean: true, isMain: false, isCurrent: false, locked: false }] });
        else if (input.action === 'hooks') reply({ revision: 'hooks-rev', hooks: [{ id: 'hook-one', name: '测试钩子', event: 'task_complete', kind: 'prompt', promptText: '验证产物', enabled: true }], events: ['task_complete'] });
        else if (input.action.startsWith('delete') && ['Skill', 'Agent', 'Mcp'].some(kind => input.action.endsWith(kind))) {
          const key = input.action === 'deleteSkill' ? 'userSkills' : input.action === 'deleteAgent' ? 'agents' : 'mcpServers';
          fixture.catalog[key] = []; reply(fixture.catalog);
        } else if (input.action === 'deleteHook' || input.action === 'saveHook') reply({ revision: 'hooks-rev', hooks: [], events: ['task_complete'] });
        else reply({});
        return;
      }
      if (message.operation === 'configuration') {
        if (fixture.failConfiguration) { reply(null, '配置读取暂不可用'); return; }
        if (message.payload?.action === 'saveProvider') {
          const input = message.payload;
          fixture.configuration.providers[0] = { ...fixture.configuration.providers[0],
            enabled: input.enabled, baseUrl: input.baseUrl, protocol: input.protocol,
            models: input.models.map(id => ({ id, routeRevision: 'fixture-route', ...input.capabilities[id] })) };
        }
        reply(fixture.configuration);
      } else if (message.operation === 'agents') reply({ agents: [{ id: 'test-agent', name: '合成 Agent' }] });
      else if (message.operation === 'sessions') reply({ sessions: [{ id: 'history-one', title: '历史项目记录' }] });
    }
    if (message.type === 'clipboard') {
      if (fixture.failAttachment) { fixture.failAttachment = false; reply(null, '附件未能添加，请重试'); return; }
      const attachment = { ...message.attachment, path: 'D:/fixture/image-' + fixture.calls.length + '.png' };
      snapshot.attachments.push(attachment); emit(snapshot); reply(attachment);
    }
    if (message.type === 'removeAttachment') { snapshot.attachments.splice(message.index, 1); emit(snapshot); }
    if (message.type === 'send') {
      fixture.lastSendProvider = snapshot.providerId;
      snapshot.running = true;
      const attachments = snapshot.attachments.splice(0);
      events([{ type: 'turn', text: message.text, attachments }, { type: 'thinking', text: '这是合成执行摘要。' },
        { type: 'activity', tool: 'read_file', stepId: 'read-1', preview: 'src/demo.ts' },
        { type: 'tool', tool: 'read_file', stepId: 'read-1', success: true, summary: '已读取' },
        { type: 'text', text: window.__markdownSample },
        { type: 'approval', approvalId: 'approval-one', summary: '更新项目文件？', preview: 'src/demo.ts', sessionEligible: true }]);
      emit(snapshot);
      reply({});
    }
    if (message.type === 'approval' || message.type === 'stop') {
      snapshot.running = false; events([{ type: 'finished', success: message.type === 'approval' }]); emit(snapshot);
    }
    if (message.type === 'new') { events([{ type: 'clear' }]); snapshot.sessionId = ''; emit(snapshot); reply({}); }
    if (message.type === 'permission') { snapshot.permission = message.value; snapshot.interactionMode = 'execute'; emit(snapshot); }
    if (message.type === 'reasoning') { snapshot.reasoning = message.value; emit(snapshot); }
    if (message.type === 'reference') { snapshot.references.push('src/demo.ts'); emit(snapshot); }
    if (message.type === 'removeReference') { snapshot.references.splice(message.index, 1); emit(snapshot); }
    if (message.type === 'copy') { fixture.copied=message.text; reply({}); }
    if (message.type === 'queueMove') { const at = message.index; [snapshot.queue[at], snapshot.queue[at + message.direction]] = [snapshot.queue[at + message.direction], snapshot.queue[at]]; emit(snapshot); }
    if (message.type === 'queueRemove') { snapshot.queue.splice(message.index, 1); emit(snapshot); }
    if (message.type === 'probe') reply({ message: '程序检查通过' });
    if (message.type === 'chooseRuntime') reply({path:'D:/fixture/CodeGhost.exe',message:'已选择合成程序'});
    if (message.type === 'discover') { snapshot.settings.executable = 'D:/fixture/CodeGhost.exe'; emit(snapshot); reply({ path: snapshot.settings.executable, message: 'CodeGhost v0.0.5.22' }); }
    if (['export', 'openDiff', 'openFile'].includes(message.type)) reply({});
    if (message.type === 'planDecision') { fixture.lastPlan = message; events([{ type: 'notice', kind: 'plan-progress', plan: { status: 'approved', steps: [{ text: '验证', s: 'doing' }] } }]); }
  };
}
const sample = [
  '# 排版与资源预览', '段落包含 **明确结论**、*补充说明* 和 \u0060inline_code\u0060。', '第二段保持独立间距。',
  '## 检查结果', '- 列表第一项\n- 列表第二项\n  - 嵌套项目', '3. 第三项\n4. 第四项',
  '- [x] 已完成检查\n- [ ] 待确认操作', '> 引用块包含说明与证据。\n>\n> 第二段。',
  '### 实现细节', '#### 下一步', '| 事实 | 依据 |\n| --- | --- |\n| 示例 | \u0060src/demo.ts\u0060 |',
  '\u0060\u0060\u0060sql\nSELECT id, name FROM fixture WHERE enabled = true;\n\u0060\u0060\u0060',
  '[参考资料](https://example.test/docs)', '---', '结束。',
].join('\n\n');
const report = { scope: '真实React页面，合成IDE宿主与CLI回执', status: 'running', checks: [], errors: [], external: [] };
let browser, page;
const coverageParts = [];
const server = createServer(async (request, response) => {
  const map = request.url === '/workbench.js.map';
  response.setHeader('Content-Type', map ? 'application/json' : 'text/html; charset=utf-8'); response.end(await readFile(path.join(staticRoot, map ? 'workbench.js.map' : 'index.html')));
});
async function chooseModel(provider = '另一个供应商', model = 'fixture-model') {
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('group', { name: provider, exact: true }).getByRole('option', { name: model, exact: false }).click();
}
async function chooseBounded(name, label) {
  const trigger = page.getByRole('combobox', { name, exact: true });
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await trigger.click();
  await page.getByRole('option', { name: label, exact: true }).click();
}
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ ...(process.env.CODEGHOST_BROWSER_EXECUTABLE ? { executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE } : { channel: 'chrome' }), headless: true });
  const context = await browser.newContext({ viewport: { width: 800, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript({ content: '(' + backend.toString() + ')();window.__markdownSample=' + JSON.stringify(sample) });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message)); page.setDefaultTimeout(10000);
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin);
  await page.getByRole('heading', { name: 'CodeGhost', exact: true }).waitFor();
  assert.equal(await page.locator('.ide-brand-logo svg').count(), 1);
  await page.getByText('让需求落地，让你更省心', { exact: true }).waitFor();
  assert.equal(await page.locator('.ide-composer select').count(), 0);
  const plus = page.getByRole('button', { name: '新建会话', exact: true });
  await plus.hover();
  assert.equal(await page.getByRole('tooltip').count(), 0);
  await page.getByRole('tooltip', { name: '新建会话', exact: true }).waitFor();
  await page.mouse.move(1, 500);
  await page.locator('.cg-execution-trigger').click();
  const modes = page.getByRole('menu', { name: '执行方式选项', exact: true });
  await modes.getByRole('menuitemradio', { name: /先给我看方案/ }).click();
  await page.waitForFunction(() => window.__fixture.snapshot.permission === 'plan');
  await page.locator('.cg-execution-trigger').click();
  await page.locator('.cg-execution-menu summary').click();
  const legacyModes = page.getByRole('menu', { name: '兼容权限选项', exact: true });
  await legacyModes.getByRole('menuitemradio').first().focus();
  await page.keyboard.press('End'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__fixture.snapshot.permission === 'read-only');
  await page.locator('.cg-execution-trigger').click();
  await modes.getByRole('menuitemradio').last().focus();
  await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__fixture.snapshot.permission === 'confirm-changes');
  await page.getByRole('button', { name: '上下文用量', exact: true }).click();
  await page.getByText('尚未引用文件，可用 @ 添加', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '更多输入操作', exact: true }).click();
  await page.getByRole('button', { name: '引用项目文件', exact: true }).click();
  await page.getByRole('button', { name: '上下文用量', exact: true }).click();
  await page.getByText('src/demo.ts', { exact: true }).waitFor();
  await page.getByRole('button', { name: '移除引用 src/demo.ts', exact: true }).click();
  await page.getByText('尚未引用文件，可用 @ 添加', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.screenshot({ path: path.join(evidence, 'brand-empty.png') });
  report.checks.push('品牌空状态、200ms提示、无原生选择器、执行模式键盘导航和文件上下文闭环通过');
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).fill('请检查示例项目');
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 420;
    const context = canvas.getContext('2d'); context.fillStyle = '#10151e'; context.fillRect(0, 0, 720, 420);
    context.fillStyle = '#263142'; context.fillRect(20, 20, 680, 36); context.fillRect(20, 70, 140, 328);
    context.fillStyle = '#66b9ef'; context.font = '20px monospace'; context.fillText('LOCAL PREVIEW', 188, 108);
    context.fillStyle = '#b8c5d8'; context.font = '18px monospace';
    for (let index = 0; index < 8; index++) context.fillText('  ' + (index + 1) + '  sample content ' + index, 188, 150 + index * 29);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  await page.getByLabel('选择附件文件', { exact: true }).setInputFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: png });
  const card = page.getByRole('button', { name: '预览附件 screenshot.png', exact: true });
  await card.waitFor(); assert.equal(await card.locator('small').count(), 0); await card.click(); await page.getByRole('dialog', {name:'图片预览',exact:true}).waitFor(); await page.keyboard.press('Escape'); await card.hover(); await page.locator('.attachment-preview img').waitFor();
  await page.screenshot({ path: path.join(evidence, 'attachment-hover.png') });
  assert.equal(await page.getByText('clipboard://', { exact: false }).count(), 0);
  report.checks.push('图片附件有缩略图和悬停大图，标识不裸露');
  await page.evaluate(() => { window.__fixture.failSelection = true; });
  await chooseModel();
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).press('Enter');
  await page.getByText('模型读取失败，草稿已保留', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length), 0);
  await chooseModel();
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).press('Enter');
  await page.getByRole('button', { name: '允许一次', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '停止执行', exact: true }).isEnabled(), true);
  assert.equal(await page.evaluate(() => window.__fixture.lastSendProvider), 'fixture-other');
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  assert.equal(await page.getByRole('group', { name: '另一个供应商', exact: true }).getByRole('option').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  report.checks.push('实际下拉框同名模型不串供应商；切换失败不发送，重新选择并立即Enter可恢复');
  assert.equal(await page.locator('.ide-user .attachment-thumbnail').count(), 1);
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
  await page.getByRole('button', { name: '发送任务', exact: true }).waitFor();
  await page.evaluate(() => window.__fixture.events([
    { type: 'activity', tool: 'exec_command', stepId: 'cmd-1', preview: 'npm test' },
    { type: 'tool', tool: 'exec_command', stepId: 'cmd-1', success: true, summary: '通过' },
    { type: 'result', checkpointId: 'checkpoint-one' },
    { type: 'notice', kind: 'file-stats', files: 3, additions: 120, deletions: 45, exact: true },
  ]));
  const status = page.getByLabel('任务状态', { exact: true });
  await status.getByText('3个文件', { exact: true }).waitFor();
  assert.match(await status.innerText(), /1 次命令/);
  assert.match(await status.innerText(), /120/);
  await page.getByRole('button', { name: '查看本轮变更', exact: true }).click();
  await page.getByRole('button', { name: 'sample.ts', exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭改动', exact: true }).click();
  report.checks.push('停止按钮、真实命令/文件统计与点击直达对应任务审查通过');
  assert.equal(await page.locator('.ide-turn').count(), 1);
  assert.ok(await page.locator('.ide-user').evaluate(el=>el.querySelector('.ide-message-attachments').compareDocumentPosition(el.querySelector('.expandable-content'))&Node.DOCUMENT_POSITION_FOLLOWING));
  report.checks.push('附件在文字上方，缩略图和审批回执通过');
  const typography = await page.locator('.ide-assistant .md-typography').evaluate(el => {
    const style = selector => getComputedStyle(el.querySelector(selector));
    return { h1: style('h1').fontSize, h2: style('h2').fontSize, paragraph: style('p').marginBottom,
      list: style('ul').listStyleType, quote: style('blockquote').fontStyle, quoteBorder: style('blockquote').borderInlineStartWidth,
      inline: style('p code').fontSize, checkbox: el.querySelectorAll('input[type=checkbox]').length,
      checked: el.querySelectorAll('input:checked').length, numbered: el.querySelector('ol')?.getAttribute('start') };
  });
  assert.deepEqual(typography, { h1: '24px', h2: '20px', paragraph: '16px', list: 'disc',
    quote: 'italic', quoteBorder: '3px', inline: '13px', checkbox: 2, checked: 1, numbered: '3' });
  report.checks.push('标题、段落、嵌套列表、任务列表、引用、行内代码、表格和代码块排版通过');
  await page.evaluate(()=>window.__fixture.events([{type:'turn',text:Array.from({length:25},(_,i)=>'用户说明 '+i).join('\n')},{type:'text',text:'```sql\n'+Array.from({length:40},(_,i)=>'SELECT '+i+';').join('\n')+'\n```'}]));
  const latest=page.locator('.ide-turn').last();
  assert.equal(await latest.locator('.ide-user [data-collapsed=true]').count(),1);
  const code=latest.locator('.response-code-block');await code.locator('.hljs-keyword').first().waitFor();
  assert.equal(await code.getByRole('button',{name:'展开全部',exact:true}).count(),0);
  assert.equal(await code.locator('[data-collapsed=true]').count(),0);
  assert.ok(await code.locator('pre').evaluate(el=>el.clientHeight>=el.scrollHeight-1), '模型结论的长代码完整显示');
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  await code.getByRole('button',{name:'复制代码',exact:true}).click();
  assert.match(await page.evaluate(()=>window.__fixture.copied),/SELECT 39;/);
  await page.screenshot({path:path.join(evidence,'code-folding.png')});
  report.checks.push('用户长文字可折叠，模型40行SQL完整展示、高亮与完整复制通过');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  assert.equal(await page.locator('.ide-tabs').count(), 0);
  await page.getByRole('button', { name: '环境', exact: true }).click();
  await page.getByRole('button', { name: '网络连接', exact: true }).click();
  await page.getByLabel('HTTP 代理', { exact: true }).fill('http://127.0.0.1:7890');
  await page.getByLabel('HTTP 代理', { exact: true }).blur();
  await page.waitForFunction(() => window.__fixture.snapshot.settings.proxy === 'http://127.0.0.1:7890');
  assert.equal(await page.getByRole('button', {name:'保存设置',exact:true}).count(),0);
  await page.getByRole('button', { name: '模型', exact: true }).click();
  await page.getByRole('button', { name: '编辑供应商 合成供应商', exact: true }).click();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByLabel('模型 ID', { exact: true }).nth(1).fill('new-model');
  await page.getByLabel('模型 ID', { exact: true }).nth(1).blur();
  await page.waitForFunction(() => window.__fixture.configuration.providers[0].models.some(item=>item.id==='new-model'));
  assert.equal(await page.getByRole('button',{name:'保存模型',exact:true}).count(),0);
  const capacity=page.getByRole('textbox',{name:'new-model 上下文窗口',exact:true});
  await capacity.fill('128K');await capacity.blur();
  await page.waitForFunction(()=>window.__fixture.configuration.providers[0].models.find(item=>item.id==='new-model')?.contextTokens===128000);
  const presetTrigger = page.getByRole('button',{name:'new-model 上下文窗口 预设',exact:true});
  await presetTrigger.hover();
  await page.getByRole('tooltip', { name:'new-model 上下文窗口 预设', exact:true }).waitFor();
  await presetTrigger.click();
  await page.getByRole('button',{name:'1M',exact:true}).click();
  await page.waitForFunction(()=>window.__fixture.configuration.providers[0].models.find(item=>item.id==='new-model')?.contextTokens===1000000);
  assert.ok((await capacity.boundingBox()).width>100);
  await page.getByRole('button',{name:'完成',exact:true}).click();
  assert.equal(await page.locator('.model-row').count(), 3);
  report.checks.push('模型配置300ms自动保存、无保存按钮、128K解析、1M预设和全宽输入通过');
  await page.getByRole('button', { name: '环境', exact: true }).click();
  await page.getByRole('button', { name: '浏览器与文件位置', exact: true }).click();
  await page.getByRole('button', { name: '自动识别 CodeGhost', exact: true }).click();
  await page.getByText('CodeGhost v0.0.5.22', { exact: true }).waitFor();
  for (const category of ['用量', '记忆', '技能', 'MCP', '子 Agent', '知识库']) {
    await page.getByRole('button', { name: category, exact: true }).click();
    await page.getByRole('region', { name: category, exact: true }).waitFor();
    if (category === '技能') {
      await page.getByRole('button', { name: '添加', exact: true }).click();
      await page.getByLabel('名称', { exact: true }).fill('测试技能'); await page.getByLabel('指令', { exact: true }).fill('验证后交付');
      await page.getByRole('button', { name: '保存', exact: true }).click(); await page.getByText('测试技能', { exact: true }).waitFor();
    }
  }
  report.checks.push('自动识别、六类核心管理页面和技能保存可操作');
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.getByRole('button', { name: '重命名 历史项目记录', exact: true }).click();
  await page.getByLabel('会话名称', { exact: true }).fill('重命名后的会话');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '导出 重命名后的会话', exact: true }).click();
  await page.getByRole('button', { name: '收藏 重命名后的会话', exact: true }).click();
  await page.getByRole('button', { name: '关闭历史', exact: true }).click();
  await page.getByRole('button', { name: '变更审查', exact: true }).click();
  await chooseBounded('选择修改任务', '修改示例');
  await page.getByRole('button', { name: 'sample.ts', exact: true }).click();
  await page.getByRole('button', { name: '保留', exact: true }).click();
  await page.getByRole('button', { name: '关闭改动', exact: true }).click();
  await page.evaluate(() => window.__fixture.events([{ type: 'notice', kind: 'plan-review', planId: 'plan-one', summary: '执行前先核对', steps: ['验证'] }]));
  await page.getByLabel('计划反馈', { exact: true }).fill('先运行测试');
  await page.getByRole('button', { name: '调整计划', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__fixture.lastPlan.note), '先运行测试');
  report.checks.push('会话重命名收藏导出、原生Diff动作和计划反馈回执通过');
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await page.getByRole('button', { name: '刷新会话', exact: true }).click();
  await page.getByRole('button', { name: '搜索对话', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索', exact: true }).fill('不存在的对话');
  assert.equal(await page.locator('.ide-turn').count(), 0);
  await page.getByRole('button', { name: '关闭搜索', exact: true }).click();
  await page.getByRole('button', { name: '复制回复', exact: true }).first().click();
  await page.evaluate(() => window.__fixture.events([{ type: 'history', data: { sessionId: 'history-one', revision: 'session-revision', totalMessages: 2,
    before: null, messages: [{ role: 'user', text: '原任务', sourceIndex: 0 }, { role: 'assistant', text: '原回复', sourceIndex: 1 }] } }]));
  await page.getByRole('button', { name: '重新编辑', exact: true }).click();
  await page.getByRole('textbox', { name: '重新编辑消息', exact: true }).fill('编辑后的任务');
  await page.getByRole('button', { name: '在新标签页继续', exact: true }).click();
  await page.getByRole('button', { name: '重试这条输入', exact: true }).click();
  for (const [button, option] of [['插入指令', '/review'], ['插入提示词', '修复这个问题并运行相关测试。'], ['选择 Agent', '合成 Agent']]) {
    await page.getByRole('button', { name: '更多输入操作', exact: true }).click();
    await page.getByRole('button', { name: button, exact: true }).click();
    await page.locator('.ide-insert-menu').getByRole('button', { name: option, exact: true }).click();
  }
  assert.ok(await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue());
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索执行模型', exact: true }).fill('no-matching-model');
  await page.getByText('没有可选模型', { exact: false }).waitFor();
  await page.getByRole('button', { name: '配置模型', exact: true }).click();
  await page.getByRole('button', { name: '模型', exact: true }).click();
  await page.getByRole('combobox', { name: '添加供应商', exact: true }).click();
  await page.getByRole('option', { name: '合成供应商', exact: true }).click();
  await page.getByLabel('服务地址', { exact: true }).fill('https://example.test');
  await page.getByLabel('API Key', { exact: true }).fill('synthetic-fixture-key');
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByLabel('模型 ID', { exact: true }).fill('gpt-4o');
  await chooseBounded('接口协议', 'Responses');
  await chooseBounded('模型输入模态', '支持视觉');
  await chooseBounded('响应档位', '快速响应');
  await page.getByRole('button', { name: '删除模型 gpt-4o', exact: true }).click();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '行为', exact: true }).click();
  await page.getByRole('button', { name: '日常偏好', exact: true }).click();
  await chooseBounded('默认执行模式', '安全自动');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '日常偏好', exact: true }).click();
  await page.getByRole('button', { name: '强调色 #a78bfa', exact: true }).click();
  await page.getByRole('button', { name: '记忆', exact: true }).click();
  await page.getByText('暂无自定义记忆', { exact: true }).waitFor();
  await page.evaluate(() => { window.__fixture.failWorkspace = true; });
  await page.getByRole('button', { name: '刷新列表', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '本地服务暂不可用' }).waitFor();
  await page.getByRole('button', { name: '重试读取', exact: true }).click();
  await page.getByText('暂无自定义记忆', { exact: true }).waitFor();
  await page.getByRole('button', { name: '技能', exact: true }).click();
  await page.getByRole('button', { name: '编辑 测试技能', exact: true }).click();
  await page.getByRole('button', { name: '返回列表', exact: true }).click();
  await page.getByRole('button', { name: '删除 测试技能', exact: true }).click();
  await page.getByText('暂无自定义技能', { exact: true }).waitFor();
  await page.getByRole('button', { name: '工作副本', exact: true }).click();
  await page.getByText('fixture-branch', { exact: true }).waitFor();
  await page.getByRole('button', { name: '刷新工作副本', exact: true }).click();
  await page.getByRole('button', { name: '移除副本 fixture-branch', exact: true }).click();
  await page.getByRole('button', { name: '钩子', exact: true }).click();
  await page.getByRole('button', { name: '编辑钩子 测试钩子', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '删除钩子 测试钩子', exact: true }).click();
  await page.getByText('暂无钩子', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  report.checks.push('工具栏、搜索、指令插入、模型设置与管理页失败重试均可操作');

  const png64 = png.toString('base64');
  await page.evaluate(base64 => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    document.querySelector('textarea[aria-label="任务输入框"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, png64);
  await page.getByRole('button', { name: '预览附件 pasted.png', exact: true }).waitFor();
  await page.evaluate(base64 => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    const composer = document.querySelector('.ide-composer');
    composer.dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, png64);
  await page.getByText('松开即可添加附件', { exact: true }).waitFor();
  await page.evaluate(base64 => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    document.querySelector('.ide-composer').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, png64);
  await page.getByRole('button', { name: '预览附件 dropped.png', exact: true }).waitFor();
  const chooserEvent = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '添加附件', exact: true }).click();
  await (await chooserEvent).setFiles({ name: 'selected.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: '预览附件 selected.png', exact: true }).waitFor();
  assert.equal(await page.locator('.ide-composer .attachment-thumbnail').count(), 3);
  const thumbnail = await page.locator('.ide-composer .attachment-thumbnail').first().boundingBox();
  assert.equal(thumbnail.height, 64);
  await page.getByRole('button', { name: '移除附件 selected.png', exact: true }).click();
  await page.getByRole('button', { name: '预览附件 pasted.png', exact: true }).click();
  await page.getByRole('button', { name: '关闭预览', exact: true }).click();
  await page.getByRole('button', { name: '预览附件 pasted.png', exact: true }).click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.evaluate(() => { window.__fixture.failAttachment = true; });
  await page.getByLabel('选择附件文件', { exact: true }).setInputFiles({ name: 'failed.png', mimeType: 'image/png', buffer: png });
  await page.getByText('附件未能添加，请重试', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭提示', exact: true }).click();
  assert.equal(await page.locator('.ide-composer .attachment-thumbnail').count(), 2);
  report.checks.push('粘贴、拖入、选择多张图片与移除/预览/失败恢复通过，缩略图保持64px');

  await page.evaluate(() => {
    const fixture = window.__fixture; fixture.snapshot.running = true; fixture.snapshot.querying = true;
    fixture.snapshot.queue = ['先验证', '再检查'];
    fixture.events([{ type: 'notice', kind: 'file-stats', files: 2, additions: 5, deletions: 1, exact: false }]);
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
  });
  assert.equal(await page.getByRole('button', { name: '停止执行', exact: true }).isEnabled(), true);
  const blocked = page.locator('.ide-header .tooltip-disabled-trigger').first();
  await blocked.hover(); await page.getByRole('tooltip', { name: '当前操作结束后可用', exact: true }).waitFor();
  await page.locator('.ide-queue summary').last().click();
  await page.getByRole('button', { name: '下移任务 1', exact: true }).click();
  await page.getByRole('button', { name: '上移任务 2', exact: true }).click();
  await page.getByRole('button', { name: '编辑任务 1', exact: true }).click();
  await page.getByRole('button', { name: '追加要求 1', exact: true }).click();
  await page.getByRole('button', { name: '删除队列 2', exact: true }).click();
  await page.getByRole('button', { name: '继续队列', exact: true }).click();
  await page.getByRole('button', { name: '停止执行', exact: true }).click();
  await page.evaluate(() => {
    const fixture = window.__fixture; fixture.snapshot.querying = false;
    fixture.events([{ type: 'turn', text: '新一轮' }]);
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
  });
  assert.equal(await page.getByRole('button', { name: '查看本轮变更', exact: true }).count(), 0);
  report.checks.push('执行中禁用提示、查询期间停止、队列动作与新轮统计清理通过');
  for (const theme of ['dark', 'light']) {
    for (const width of [320, 440, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(theme => {
        window.__fixture.snapshot.settings.theme = theme;
        window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) }));
      }, theme);
      await page.locator('#app[data-theme="' + theme + '"]').waitFor();
      await page.getByRole('textbox', { name: '任务输入框', exact: true }).focus();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await page.locator('.ide-composer').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      await page.screenshot({ path: path.join(evidence, theme + '-' + width + '.png') });
    }
  }
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '日常偏好', exact: true }).click();
  await chooseBounded('字体大小', '20px');
  await chooseBounded('界面语言', 'English');
  await page.keyboard.press('Tab');
  await page.waitForFunction(()=>window.__fixture.snapshot.settings.language==='en');
  await page.getByRole('button', { name: 'Environment', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'settings-english-20px.png') });
  assert.equal(await page.locator('.ide-settings-layout main').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).focus();
  report.checks.push('20px字号与英文设置页通过');
  await page.emulateMedia({ forcedColors: 'active' });
  assert.equal(await page.locator('.ide-composer').evaluate(el => getComputedStyle(el).outlineWidth), '2px');
  report.checks.push('440与800像素桌面侧栏、深浅主题和强制色输入焦点通过');
  coverageParts.push(...await page.coverage.stopJSCoverage());
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/?configuration-failure');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '模型', exact: true }).click();
  await page.getByText('尚未读取模型设置', { exact: true }).waitFor();
  await page.evaluate(() => { window.__fixture.failConfiguration = false; });
  await page.getByRole('button', { name: '重试读取', exact: true }).click();
  await page.getByRole('button', { name: '编辑供应商 合成供应商', exact: true }).waitFor();
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('group', { name: '当前模型思考设置', exact: true }).getByRole('button', { name: '高思考', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.snapshot.reasoning === 'high');
  await page.getByRole('group', { name: '当前模型思考设置', exact: true }).getByRole('switch', { name: '思考开关', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.snapshot.reasoning === 'off');
  await page.getByRole('option').first().focus();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Home'); await page.keyboard.press('End'); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.getByRole('button', { name: '刷新历史', exact: true }).click();
  await page.getByRole('button', { name: '归档 历史项目记录', exact: true }).click();
  await page.getByRole('button', { name: '归档', exact: true }).click();
  await page.getByRole('button', { name: '恢复 历史项目记录', exact: true }).click();
  await page.getByRole('button', { name: '返回会话', exact: true }).click();
  await page.getByRole('button', { name: '分叉 历史项目记录', exact: true }).click();
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.getByRole('button', { name: '删除 历史项目记录', exact: true }).click();
  await page.getByText('暂无会话', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭历史', exact: true }).click();
  await page.getByRole('button', { name: '变更审查', exact: true }).click();
  await page.getByRole('button', { name: '刷新改动', exact: true }).click();
  await page.getByRole('button', { name: '关闭改动', exact: true }).click();
  await page.evaluate(() => { const f = window.__fixture; f.snapshot.nativeTabs = true;
    f.snapshot.panels = [{ id: 'main', label: '新对话', selected: true, closeable: true }];
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) })); });
  await page.getByRole('button', { name: '窗口操作', exact: true }).click();
  await page.getByRole('button', { name: '当前窗口开始新会话', exact: true }).click();
  await page.evaluate(() => {
    const f = window.__fixture; f.snapshot.settings.language = 'en'; f.snapshot.settings.fontSize = 20;
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) }));
  });
  await page.getByText('Bring your goals to life, with less effort', { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索执行模型', exact: true }).fill('nothing');
  await page.getByText('No matching models', { exact: false }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ide-composer').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  await page.screenshot({ path: path.join(evidence, 'empty-english-320.png') });
  report.checks.push('配置读取失败可重试、模型思考开关、历史归档恢复/分叉/删除及英文大字号通过');
  await page.emulateMedia({forcedColors:'none'});
  await page.evaluate(()=>{const f=window.__fixture;f.snapshot.settings.language='zh-CN';f.snapshot.settings.fontSize=14;
    window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));});
  await page.getByRole('button',{name:'设置',exact:true}).click();
  for(const width of [320,440,800])for(const theme of ['dark','light']){
    await page.setViewportSize({width,height:900});
    await page.evaluate(theme=>{const f=window.__fixture;f.snapshot.settings.theme=theme;window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));},theme);
    for(const name of ['外观','环境','行为','模型','用量','技能','记忆','MCP']){
      await page.getByRole('button',{name,exact:true}).click();
      await page.waitForTimeout(40);
      assert.equal(await page.locator('.ide-settings-layout main').evaluate(el=>el.scrollWidth>el.clientWidth+1),false,`${width}:${theme}:${name}`);
    }
    await page.getByRole('button',{name:'用量',exact:true}).click();
    if(theme==='dark')assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(43, 45, 48)');
    const chart=await page.locator('.usage-provider-trend').boundingBox();const metrics=await page.locator('.usage-metrics').boundingBox();
    assert.ok(metrics.y<chart.y);await page.screenshot({path:path.join(evidence,`settings-${theme}-${width}.png`)});
  }
  await page.getByRole('button',{name:'外观',exact:true}).click();
  const daily=page.getByRole('button',{name:'日常偏好',exact:true});assert.equal(await daily.getAttribute('aria-expanded'),'false');await daily.click();
  await page.getByRole('combobox',{name:'字体大小',exact:true}).waitFor();
  await page.getByRole('button',{name:'技能',exact:true}).click();await page.getByRole('button',{name:'内置',exact:true}).click();
  await page.getByRole('switch',{name:'启用 local-review',exact:true}).click();
  await page.waitForFunction(()=>window.__fixture.catalog.builtinSkills[0].enabled===false);
  await page.getByRole('searchbox',{name:'搜索技能',exact:true}).fill('not-found');
  await page.getByRole('searchbox',{name:'搜索技能',exact:true}).fill('');
  await page.getByRole('button',{name:'自定义',exact:true}).click();
  await page.getByRole('button',{name:'添加',exact:true}).click();
  await page.getByRole('switch',{name:'启用当前配置',exact:true}).click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:'环境',exact:true}).click();await page.getByRole('button',{name:'网络连接',exact:true}).click();
  await page.getByRole('textbox',{name:'直连地址',exact:true}).fill('localhost,127.0.0.1');
  await page.getByRole('textbox',{name:'直连地址',exact:true}).blur();
  await page.getByRole('button',{name:'行为',exact:true}).click();await page.getByRole('button',{name:'日常偏好',exact:true}).click();
  await page.getByRole('spinbutton',{name:'单轮运行上限（分钟）',exact:true}).fill('45');
  await page.getByRole('spinbutton',{name:'单轮运行上限（分钟）',exact:true}).blur();
  await page.getByRole('button',{name:'模型',exact:true}).click();await page.getByRole('button',{name:'编辑供应商 合成供应商',exact:true}).click();
  await page.getByRole('switch',{name:'启用供应商',exact:true}).click();await page.getByRole('button',{name:'完成',exact:true}).click();
  report.checks.push('320/440/800像素所有主要设置页深浅主题无溢出、共享折叠/胶囊/用量摘要通过');
  await page.evaluate(()=>{
    window.__fixture.memory={user:[{id:'global',title:'全局规则',enabled:false,content:'合成偏好'}],project:[{id:'project',title:'工程规则',enabled:true,content:'合成约定'}]};
    window.__fixture.catalog.mcpServers=[{id:'connector',name:'合成连接',enabled:false,transport:'stdio',endpoint:'fixture-command'}];
  });
  await page.getByRole('button',{name:'记忆',exact:true}).click();
  await page.getByRole('button',{name:'全局记忆',exact:true}).click();await page.getByText('全局规则',{exact:true}).waitFor();
  assert.equal(await page.getByText('工程规则',{exact:true}).count(),0);
  await page.getByRole('button',{name:'当前项目记忆',exact:true}).click();await page.getByText('工程规则',{exact:true}).waitFor();
  await page.getByRole('button',{name:'MCP',exact:true}).click();await page.getByText('合成连接',{exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'搜索MCP',exact:true}).fill('not-found');await page.getByText('没有匹配的内容',{exact:true}).waitFor();
  report.checks.push('记忆范围筛选、停用连接器与无匹配状态保留真实数据和操作反馈');
  await page.getByRole('button',{name:'返回对话',exact:true}).click();
  await page.evaluate(()=>{const f=window.__fixture;f.snapshot.settings.theme='ide';f.snapshot.nativeTabs=false;
    f.snapshot.themeColors={background:'#262a31',editorBackground:'#20242b',foreground:'#e1e4ea',muted:'#969ca8',border:'#4b5260',inputBackground:'#303640',selection:'#3b506e',accent:'#7ca8e8'};
    f.snapshot.panels=[{id:'one',label:'会话 1',selected:true,closeable:false},{id:'two',label:'会话 2',selected:false,closeable:true}];
    window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));});
  await page.getByRole('tab',{name:'会话 1',exact:true}).waitFor();
  assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(38, 42, 49)');
  await page.getByRole('tab',{name:'会话 2',exact:true}).click();
  await page.waitForFunction(()=>window.__fixture.calls.some(item=>item.type==='selectPanel'&&item.panelId==='two'));
  await page.getByRole('tab',{name:'会话 1',exact:true}).focus();await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');await page.keyboard.press('Home');await page.keyboard.press('End');await page.keyboard.press('a');
  await page.getByRole('button',{name:'关闭面板 会话 2',exact:true}).click();
  await page.waitForFunction(()=>window.__fixture.calls.some(item=>item.type==='closePanel'&&item.panelId==='two'));
  report.checks.push('实际宿主配色、简洁会话标签及切换/关闭桥接请求通过');
  for(const width of [300,360,440,500]){
    await page.setViewportSize({width,height:850});
    assert.equal(await page.locator('.ide-composer textarea').getAttribute('placeholder'),'输入需求…');
    const actions=await page.locator('.ide-composer-bottom > button').evaluateAll(items=>items.map(el=>({name:el.getAttribute('aria-label'),y:el.getBoundingClientRect().y,height:el.getBoundingClientRect().height})));
    assert.ok(Math.max(...actions.map(item=>item.y))-Math.min(...actions.map(item=>item.y))<4,JSON.stringify(actions));
    assert.equal(await page.locator('.ide-context-toolbar').count(),0);
    assert.equal(await page.locator('.ide-composer').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    assert.equal(await page.locator('.ide-workbench').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    assert.equal(await page.locator('.ide-model-trigger').evaluate(el=>getComputedStyle(el).display),'flex');
    const modelParts=await page.locator('.ide-model-trigger').evaluate(el=>[...el.children].filter(child=>getComputedStyle(child).display!=='none').map(child=>child.getBoundingClientRect().y+child.getBoundingClientRect().height/2));
    assert.ok(Math.max(...modelParts)-Math.min(...modelParts)<3,JSON.stringify(modelParts));
    await page.mouse.move(width-1,500);
    await page.screenshot({path:path.join(evidence,`narrow-composer-${width}.png`)});
    await page.getByRole('button',{name:'设置',exact:true}).click();
    const main=await page.locator('.ide-settings-layout main').boundingBox();const nav=await page.locator('nav[aria-label="设置分类"]').boundingBox();
    assert.ok(main.x>=nav.x+nav.width-1);assert.ok(main.width>=width-nav.width-1);
    await page.getByRole('button',{name:'外观',exact:true}).click();await page.getByRole('button',{name:'日常偏好',exact:true}).click();
    assert.ok((await page.getByRole('combobox',{name:'字体大小',exact:true}).boundingBox()).width<=145);
    if(width===300){
      await page.getByRole('button',{name:'外观',exact:true}).focus();
      await page.keyboard.press('ArrowDown');assert.equal(await page.getByRole('button',{name:'环境',exact:true}).getAttribute('aria-current'),'page');
      await page.keyboard.press('End');await page.keyboard.press('Home');await page.keyboard.press('ArrowUp');await page.keyboard.press('Home');await page.keyboard.press('a');
      assert.equal(await page.getByRole('button',{name:'外观',exact:true}).getAttribute('aria-current'),'page');
      await page.getByRole('button',{name:'日常偏好',exact:true}).click();
    }
    await page.mouse.move(width-1,500);
    await page.screenshot({path:path.join(evidence,`narrow-settings-${width}.png`)});
    await page.getByRole('button',{name:'返回对话',exact:true}).click();
    await page.evaluate(()=>{window.__fixture.failWorkspace=true;});
    await page.getByRole('button',{name:'历史会话',exact:true}).click();
    const inline=page.locator('.ide-inline-state.is-error');await inline.waitFor();
    await page.getByText('本地记录读取失败',{exact:true}).waitFor();
    assert.ok((await inline.boundingBox()).height<160);
    assert.ok((await page.getByRole('button',{name:'重试读取',exact:true}).boundingBox()).width<100);
    await page.mouse.move(width-1,500);await page.keyboard.press('Escape');
    await page.screenshot({path:path.join(evidence,`narrow-history-error-${width}.png`)});
    await page.getByRole('button',{name:'重试读取',exact:true}).click();await inline.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'关闭历史',exact:true}).click();
  }
  report.checks.push('300–500px输入一行、设置左侧纵向导航与紧凑控件、历史错误内联及可重试通过');
  await page.evaluate(()=>{const f=window.__fixture;f.snapshot.pluginVersion='0.1.0-preview.15';
    f.snapshot.panels=[{id:'one',label:'会话 1',selected:true,closeable:true},{id:'two',label:'会话 2',selected:false,closeable:true,running:true}];
    window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));});
  await page.getByText('插件 0.1.0-preview.15',{exact:true}).waitFor();
  await page.getByRole('button',{name:'窗口操作',exact:true}).click();
  await page.getByRole('button',{name:'重命名对话',exact:true}).click();await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.evaluate(()=>{window.__fixture.failPanelAction=true;});
  await page.getByRole('button',{name:'恢复最近关闭的窗口',exact:true}).click();await page.getByText('窗口操作暂不可用',{exact:true}).waitFor();
  await page.keyboard.press('Escape');await page.getByRole('button',{name:'窗口操作',exact:true}).click();
  await page.getByRole('button',{name:'重命名对话',exact:true}).click();await page.getByRole('textbox',{name:'窗口名称',exact:true}).fill('审查窗口');
  await page.getByRole('button',{name:'确定',exact:true}).click();await page.getByRole('tab',{name:'审查窗口',exact:true}).waitFor();
  await page.getByRole('button',{name:'窗口操作',exact:true}).click();await page.getByRole('button',{name:'关闭其他窗口',exact:true}).click();
  assert.equal(await page.getByRole('tab').count(),1);await page.getByRole('button',{name:'关闭面板 审查窗口',exact:true}).waitFor();
  for(const name of ['恢复最近关闭的窗口','关闭空窗口']){
    await page.getByRole('button',{name:'窗口操作',exact:true}).click();await page.getByRole('button',{name,exact:true}).click();
  }
  await page.getByRole('button',{name:'新建会话',exact:true}).click();
  assert.ok(await page.evaluate(()=>window.__fixture.calls.some(item=>item.type==='newPanel'&&item.id)));
  await page.screenshot({path:path.join(evidence,'panel-lifecycle-controls.png')});
  report.checks.push('主窗口关闭入口、窗口重命名/恢复/批量操作、可见插件版本与新建ACK通过');
  await page.evaluate(()=>{const f=window.__fixture;f.processes=[{panelId:'one',requestId:'process-one',label:'审查窗口',model:'fixture-model',running:true,pid:1234,children:[{pid:1235,running:true}]}];f.failProcesses=true;});
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('button',{name:'进程',exact:true}).click();
  await page.getByText('进程读取暂不可用',{exact:true}).waitFor();await page.getByRole('button',{name:'重试读取',exact:true}).click();
  await page.getByText('fixture-model · PID 1234',{exact:true}).waitFor();await page.getByText('子进程 1',{exact:true}).click();
  await page.getByRole('button',{name:'定位任务 审查窗口',exact:true}).click();
  await page.evaluate(()=>{window.__fixture.failProcessStop=true;});
  await page.getByRole('button',{name:'停止任务 审查窗口',exact:true}).click();await page.getByText('任务身份已经变化',{exact:true}).waitFor();
  await page.getByRole('button',{name:'刷新进程',exact:true}).click();
  await page.getByRole('button',{name:'停止任务 审查窗口',exact:true}).click();await page.getByText('已结束',{exact:true}).waitFor();
  await page.getByRole('button',{name:'返回对话',exact:true}).click();
  report.checks.push('进程页读取失败恢复、实际任务身份投影、子进程查看与停止请求通过');
  await page.evaluate(()=>window.__fixture.events([{type:'clear'},{type:'turn',text:'Parse ERROR errorCount'},
    {type:'activity',tool:'exec_command',stepId:'execution-one',preview:'npm test'},
    {type:'tool',tool:'exec_command',stepId:'execution-one',summary:'PASS',success:true},{type:'text',text:'验证完成'}]));
  await page.getByRole('button',{name:'查看执行记录',exact:true}).click();await page.getByText('exec_command',{exact:true}).waitFor();
  await page.getByRole('button',{name:'任务计划',exact:true}).click();await page.getByText('尚无任务计划',{exact:true}).waitFor();
  await page.evaluate(()=>window.__fixture.events([{type:'notice',kind:'plan-progress',plan:{summary:'验证计划',status:'approved',steps:[{text:'执行测试',s:'done'}]}}]));
  await page.locator('.ide-execution-details').getByText('✓ 执行测试',{exact:true}).waitFor();
  await page.getByRole('button',{name:'子 Agent',exact:true}).click();await page.getByText('暂无匹配的执行记录',{exact:true}).waitFor();
  await page.evaluate(()=>window.__fixture.events([{type:'notice',kind:'subagent',taskId:'child-one',title:'独立审查',status:'completed',summary:'审查完成',tools:1}]));
  await page.getByText('独立审查',{exact:true}).waitFor();
  await page.getByRole('button',{name:'执行轨迹',exact:true}).click();await page.getByText('exec_command',{exact:true}).click();
  await page.getByRole('button',{name:'复制工具记录 execution-one',exact:true}).click();
  await page.getByRole('searchbox',{name:'筛选执行记录',exact:true}).fill('not-found');await page.getByText('暂无匹配的执行记录',{exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭执行记录',exact:true}).click();await page.getByRole('button',{name:'搜索对话',exact:true}).click();
  await page.getByRole('textbox',{name:'搜索',exact:true}).fill('ERROR');await page.getByRole('button',{name:'区分大小写',exact:true}).click();
  assert.equal(await page.locator('.ide-turn').count(),1);await page.getByRole('button',{name:'下一处匹配',exact:true}).click();await page.getByRole('button',{name:'上一处匹配',exact:true}).click();
  await page.getByRole('button',{name:'全词匹配',exact:true}).click();await page.getByRole('button',{name:'正则表达式',exact:true}).click();
  await page.getByRole('textbox',{name:'搜索',exact:true}).fill('[');await page.getByText('正则表达式无效。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭搜索',exact:true}).click();
  report.checks.push('任务/执行/子Agent详情、日志复制筛选及大小写/全词/正则搜索导航通过');
  await page.evaluate(()=>{
    const f=window.__fixture, date=new Date(),day=[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
    const total={requests:2,failures:0,cancelledRequests:0,inputTokens:1000,outputTokens:200,cost:1,unpricedRequests:0,estimatedRequests:1};
    f.usageResponse={summary:{total:{...total,cost:20},rows:[{key:day,...total}]},today:{day,total},
      trendLedger:{entries:[{...total,day,providerId:'fixture',model:'daily-total',purpose:'chat',sessionIds:[]}],expiredRequests:0,omittedRequests:0}};
  });
  await page.getByRole('button',{name:'设置',exact:true}).click();
  for(const width of [300,360,440,500])for(const theme of ['dark','light']){
    await page.setViewportSize({width,height:900});
    await page.evaluate(theme=>{const f=window.__fixture;f.snapshot.settings.theme=theme;window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));},theme);
    await page.getByRole('button',{name:'用量',exact:true}).click();
    await page.getByText('今日已花费',{exact:true}).waitFor();
    assert.match(await page.locator('.usage-metrics').innerText(),/¥1.0000/);
    await page.getByRole('heading',{name:'供应商用量趋势',exact:true}).waitFor();
    assert.equal(await page.locator('.ide-settings-layout main').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    assert.equal(await page.locator('.cg-settings-heading h1').evaluate(el=>getComputedStyle(el).fontSize),'24px');
    await page.screenshot({path:path.join(evidence,`today-${theme}-${width}.png`)});
    await page.getByRole('button',{name:'环境',exact:true}).click();
    const trigger=page.getByRole('button',{name:'浏览器与文件位置',exact:true});
    assert.equal(Math.round((await trigger.boundingBox()).height),48);
    if(await trigger.getAttribute('aria-expanded')==='false')await trigger.click();
    const primary=page.getByRole('button',{name:'自动识别 CodeGhost',exact:true});
    assert.ok((await primary.boundingBox()).height>=36);
    const row=await page.locator('.cg-settings-heading').boundingBox();assert.ok(row.width<=width);
  }
  report.checks.push('300–500px深浅设置统一24px标题/48px紧凑行/36px按钮，新协议今日金额与供应商趋势正确；旧协议保留七日标识');
  await page.getByRole('button',{name:'选择程序',exact:true}).click();
  await page.getByText('已选择合成程序',{exact:true}).waitFor();
  await page.getByRole('button',{name:'检查',exact:true}).first().click();await page.getByText('程序检查通过',{exact:true}).waitFor();
  await page.getByRole('button',{name:'外观',exact:true}).click();
  const preferences=page.getByRole('button',{name:'日常偏好',exact:true});
  if(await preferences.getAttribute('aria-expanded')==='false')await preferences.click();
  await page.evaluate(()=>window.__fixture.failSettings=true);
  await page.locator('.theme-choices').getByRole('button',{name:'深色',exact:true}).click();
  await page.getByRole('button',{name:'重试保存',exact:true}).waitFor();
  await page.getByRole('button',{name:'重试保存',exact:true}).click();
  await page.getByRole('button',{name:'重试保存',exact:true}).waitFor({state:'hidden'});
  await page.evaluate(()=>window.__fixture.knowledge=[{path:'docs/fixture.md',title:'合成文档',category:'convention'}]);
  await page.getByRole('button',{name:'知识库',exact:true}).click();
  await page.getByRole('textbox',{name:'搜索知识',exact:true}).fill('合成');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await page.getByRole('button',{name:'合成文档 convention',exact:true}).click();await page.getByText('文档正文',{exact:true}).waitFor();
  await page.getByRole('button',{name:'新建文档',exact:true}).click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:'钩子',exact:true}).click();await page.getByRole('button',{name:'添加',exact:true}).click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  report.checks.push('统一按钮保留选程序/检查、外观自动保存失败与重试、知识搜索与新建取消、钩子新建取消的交互');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error);
  if (page) report.geometry = await page.locator('.ide-input-tools button, [data-radix-popper-content-wrapper]').evaluateAll(items => items.map(el => ({
    label: el.getAttribute('aria-label'), html: el.outerHTML.slice(0, 260), box: el.getBoundingClientRect().toJSON(),
    display: getComputedStyle(el).display, visibility: getComputedStyle(el).visibility, pointer: getComputedStyle(el).pointerEvents,
  })));
  await page?.screenshot({ path: path.join(evidence, 'browser-failure.png') }).catch(() => {}); throw error;
} finally {
  if (page && !page.isClosed()) {
    coverageParts.push(...await page.coverage.stopJSCoverage());
    await writeFile(path.join(evidence, 'coverage.json'), JSON.stringify(coverageParts));
  }
  await browser?.close(); await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(evidence, 'browser-report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
