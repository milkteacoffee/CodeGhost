// Real Chat/reducer/storage/React UI; Agent execution and native boundaries are explicit fixtures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_BROWSER_OUTPUT || '../output/desktop-stop');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CODEGHOST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
try {
  const previewOrigin = new URL(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1437').origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === previewOrigin ? route.continue() : route.abort());
  await page.route(/\/src\/components\/WindowControls\.tsx(?:\?|$)/, route => route.fulfill({ contentType: 'text/javascript', body: 'export function WindowControls() { return null; }' }));
  if (process.env.CODEGHOST_MARKDOWN_MIGRATION === '1') {
    // 保存/打开对话框与文件IO为显式边界夹具；真实Chat导出、Sidebar导入、存储和渲染不替换。
    await page.route(/@tauri-apps_plugin-dialog\.js(?:\?|$)/, route => route.fulfill({ contentType: 'text/javascript', body:
      'export async function save(){return "D:/fixture/session.md";} export async function open(){return "D:/fixture/session.md";}' }));
  }
  await page.route(/\/src\/api\/[^/]+\.ts(?:\?|$)/, async route => {
    const response = await route.fetch();
    let body = await response.text();
    const name = new URL(route.request().url()).pathname.split('/').pop();
    if (name === 'agent.ts') {
      assert.ok(body.includes('async function runAgent(userMessage, options) {'));
      body = body.replace('async function runAgent(userMessage, options) {', 'async function runAgent(userMessage, options) { return window.desktopStopAgent(userMessage, options);');
    }
    if (name === 'agentActivity.ts') {
      const marker = /finish: \(phase, detail\) => apply\(\{\s*phase,\s*detail\s*\}, true\)/;
      assert.ok(marker.test(body));
      body = body.replace(marker, `finish: (phase, detail) => {
        if (phase === "error" && ["activity", "both"].includes(window.desktopCloseoutFault)) {
          window.desktopCloseoutAttempts.activity++;
          throw new Error("明确注入活动终态观察失败");
        }
        return apply({ phase, detail }, true);
      }`);
    }
    if (name === 'planLifecycle.ts') {
      const marker = 'function interruptPlan(plan, note) {';
      assert.ok(body.includes(marker));
      body = body.replace(marker, `${marker}
        if (note.startsWith("停止未确认") && ["plan", "both"].includes(window.desktopCloseoutFault)) {
          window.desktopCloseoutAttempts.plan++;
          throw new Error("明确注入计划中断观察失败");
        }`);
    }
    if (name === 'sessionExport.ts' && process.env.CODEGHOST_MARKDOWN_MIGRATION === '1') {
      const save = 'function exportSessionMarkdown(path, content) {';
      const read = 'function readSessionFile(path) {';
      assert.ok(body.includes(save) && body.includes(read));
      body = body.replace(save, `${save} window.markdownExported = content; return Promise.resolve();`)
        .replace(read, `${read} return Promise.resolve(window.markdownExported);`);
    }
    if (name === 'keyring.ts') {
      body = body.replace('async function getApiKey(providerId) {', 'async function getApiKey(providerId) { return "fixture-key";');
      body = body.replace('async function listConfiguredProviders(providerIds) {', 'async function listConfiguredProviders(providerIds) { return ["qwen"];');
    }
    if (name === 'projectConfig.ts') body = body.replace('async function loadProjectAgentConfig(workspacePath) {', 'async function loadProjectAgentConfig(workspacePath) { return null;');
    if (name === 'workspace.ts') body = body.replace(/async function (setWorkspaceRoot|authorizeWorkspace)\(path\) \{/g, '$& return {path, name:"fixture", has_git:false};');
    await route.fulfill({ response, body });
  });
  await page.addInitScript(() => {
    window.desktopCalls = 0;
    window.desktopStopMode = 'stop';
    window.desktopCloseoutFault = '';
    window.desktopCloseoutAttempts = { activity: 0, plan: 0 };
    window.desktopStopAgent = async (_text, options) => {
      window.desktopCalls++;
      options.onModelRequest?.();
      for (let position = 0; position < 500; position++) {
        options.onStream?.('合成流式回复 ' + position);
        options.onThinking?.('合成思考摘要 ' + position);
      }
      const { markStopUnconfirmed } = await import('/src/api/executionFailure.ts');
      const fact = { kind: 'git_stop_unconfirmed', operation: '状态', cleanup_timeout_ms: 2000,
        process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: '返回false' };
      const context = { sourceTaskId: 'writer', tasks: [{ id: 'writer', title: '隔离写任务', status: 'failed', stopFailure: fact,
        isolationRecovery: { id: 'desktop-retained', path: 'D:/fixture/保留候选', workspacePath: 'D:/fixture', cleanup: 'deferred' },
        nested: { sourceTaskId: 'leaf', tasks: [{ id: 'leaf', title: '嵌套来源', status: 'failed', stopFailure: { ...fact, operation: '差异' } }] } }] };
      const tool = { name: 'git_status', arguments: { repo_path: '.' } };
      if (['plan', 'both'].includes(window.desktopCloseoutFault)) {
        // 只建立实际Chat计划卡/待审批resolver，不模拟真人批准或实际计划执行。
        void options.onPlanReady?.({ summary: '收尾故障计划夹具', steps: ['读取状态'] });
      }
      options.onToolStart?.(tool);
      return new Promise((resolve, reject) => {
        const fail = () => {
          options.onToolCall?.(tool, { success: false, error: '桌面夹具停止未确认', stopFailure: fact, stopContext: context });
          reject(markStopUnconfirmed(new Error('桌面夹具停止未确认'), fact, context,
            [{ stage: 'tool_observer', message: '明确注入工具观察失败' }]));
        };
        window.desktopFail = fail;
        window.desktopComplete = () => resolve({ text: window.desktopReply ?? '正常完成，无停止事实', thinking: '', model: options.model, providerId: options.providerId,
          usage: { inputTokens: 1, outputTokens: 1 }, toolCalls: 0, rejectedCalls: 0, contextTokens: 2, switched: false, mutated: false });
        options.signal.addEventListener('abort', () => window.desktopStopMode === 'ordinary'
          ? reject(new DOMException('用户取消', 'AbortError')) : fail(), { once: true });
      });
    };
    if (!localStorage.getItem('codeghost.sessions')) localStorage.setItem('codeghost.sessions', JSON.stringify({ work: [
      { id: 'desktop-stop-fixture', title: '停止事实桌面验证', workspacePath: 'D:/fixture', workspaceKind: 'project', model: 'fixture', time: '12:00', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], messages: [{ t: 'user', text: '合成历史，不执行模型' }] },
      { id: 'desktop-other', title: '独立后台对照会话', workspacePath: 'D:/fixture-other', workspaceKind: 'project', model: 'fixture', time: '11:00', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], messages: [{ t: 'user', text: '后台对照历史，不执行模型' }] },
    ] }));
    if (!localStorage.getItem('codeghost.prefs.v1')) localStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: true }));
  });
  await page.goto(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1437');
  await page.locator('.composer textarea').last().waitFor();
  await page.locator('.sidebar-column .session-item').filter({ hasText: '停止事实桌面验证' }).click();
  await page.evaluate(async () => {
    const config = await import('/src/api/providerConfig.ts');
    config.saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
    const agents = await import('/src/api/agentSettings.ts');
    agents.saveAgentSettings({ ...agents.getAgentSettings(), customAgents: [{ ...agents.newCustomAgent(), id: 'desktop-stop-agent', name: '停止事实夹具', providerId: 'qwen', model: 'fixture' }] });
  });
  await page.getByText('停止事实桌面验证', { exact: true }).first().click();
  await page.getByLabel('选择自定义 Agent').click();
  await page.getByRole('option', { name: '停止事实夹具', exact: true }).click();
  const input = page.locator('.composer textarea').last();
  const start = async (text, count) => {
    await input.fill(text);
    await page.getByRole('button', { name: '发送任务', exact: true }).click();
    await page.waitForFunction(count => window.desktopCalls === count && typeof window.desktopFail === 'function', count);
  };
  const session = id => page.evaluate(id => JSON.parse(localStorage.getItem('codeghost.sessions')).work.find(item => item.id === id), id);
  await start('前台停止未确认', 1);
  await page.getByRole('button', { name: '停止当前任务', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.stop-task-btn'));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('codeghost.sessions')).work.find(s => s.id === 'desktop-stop-fixture').badge[1] === '停止未确认');
  let saved = await session('desktop-stop-fixture');
  assert.equal(saved.badge[1], '停止未确认');
  assert.equal(saved.messages.at(-1).stopRecord.stopFailure.process_exited, false);
  assert.equal(saved.messages.at(-1).text, '桌面夹具停止未确认');
  assert.equal(saved.messages.findLast(message => message.t === 'activity').activity.phase, 'error');
  await page.getByText('停止观测与恢复位置', { exact: true }).click();
  assert.match(await page.locator('.stop-failure-evidence').innerText(), /desktop-retained/);
  assert.match(await page.locator('.stop-failure-evidence').innerText(), /嵌套来源/);
  await page.screenshot({ path: path.join(output, 'foreground.png'), fullPage: true });
  await page.reload();
  await page.locator('.sidebar-column .session-item').filter({ hasText: '停止事实桌面验证' }).click();
  await page.getByText('停止观测与恢复位置', { exact: true }).waitFor();
  saved = await session('desktop-stop-fixture');
  assert.equal(saved.badge[1], '停止未确认');
  assert.equal(saved.messages.at(-1).stopRecord.stopContext.tasks[0].isolationRecovery.path, 'D:/fixture/保留候选');
  assert.equal(await page.evaluate(() => window.desktopCalls), 0, '重启不重放任务');
  await start('后台停止未确认', 1);
  await page.getByText('独立后台对照会话', { exact: true }).first().click();
  await page.evaluate(() => window.desktopFail());
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('codeghost.sessions')).work.find(s => s.id === 'desktop-stop-fixture').badge[1] === '停止未确认');
  saved = await session('desktop-stop-fixture');
  assert.equal(saved.attention, true);
  assert.deepEqual((await session('desktop-other')).messages.map(message => ({ t: message.t, text: message.text })), [{ t: 'user', text: '后台对照历史，不执行模型' }], '旧任务错误不写入当前会话');
  await page.getByText('停止事实桌面验证', { exact: true }).first().click();
  await page.evaluate(() => { window.desktopStopMode = 'ordinary'; });
  await start('普通取消对照', 2);
  const before = (await session('desktop-stop-fixture')).messages.filter(message => message.t === 'error').length;
  await page.getByRole('button', { name: '停止当前任务', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.stop-task-btn'));
  saved = await session('desktop-stop-fixture');
  assert.equal(saved.badge[1], '已中断');
  assert.equal(saved.messages.filter(message => message.t === 'error').length, before);
  await start('下一任务正常完成', 3);
  await page.evaluate(() => window.desktopComplete());
  await page.waitForFunction(() => !document.querySelector('.stop-task-btn'));
  saved = await session('desktop-stop-fixture');
  assert.equal(saved.status, 'done');
  assert.equal(saved.messages.at(-1).stopRecord, undefined);
  assert.equal(saved.messages.at(-1).text, '正常完成，无停止事实');
  const closeoutProofs = [];
  for (const [index, fault] of ['activity', 'plan', 'both'].entries()) {
    await page.evaluate(fault => { window.desktopStopMode = 'stop'; window.desktopCloseoutFault = fault; window.desktopCloseoutAttempts = { activity: 0, plan: 0 }; }, fault);
    await start(`收尾异常-${fault}`, index + 4);
    await page.getByRole('button', { name: '停止当前任务', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.stop-task-btn'));
    saved = await session('desktop-stop-fixture');
    assert.equal(saved.badge[1], '停止未确认');
    assert.equal(saved.messages.at(-1).text, '桌面夹具停止未确认');
    const record = saved.messages.at(-1).stopRecord;
    assert.equal(record.stopContext.tasks[0].isolationRecovery.id, 'desktop-retained');
    const stages = record.stopFollowupFailures.map(item => item.stage);
    assert.deepEqual(stages, ['tool_observer', ...(fault !== 'plan' ? ['activity_observer'] : []), ...(fault !== 'activity' ? ['plan_observer'] : [])]);
    const attempts = await page.evaluate(() => window.desktopCloseoutAttempts);
    assert.deepEqual(attempts, { activity: fault !== 'plan' ? 1 : 0, plan: fault !== 'activity' ? 1 : 0 });
    closeoutProofs.push({ fault, stages, attempts });
  }
  await page.locator('.stop-failure-evidence').last().locator('summary').click();
  assert.match(await page.locator('.stop-failure-evidence').last().innerText(), /活动终态观察/);
  assert.match(await page.locator('.stop-failure-evidence').last().innerText(), /计划中断观察失败/);
  await page.screenshot({ path: path.join(output, 'closeout-failures.png'), fullPage: true });
  await page.reload();
  await page.locator('.sidebar-column .session-item').filter({ hasText: '停止事实桌面验证' }).click();
  await page.locator('.stop-failure-evidence').last().waitFor();
  saved = await session('desktop-stop-fixture');
  assert.equal(saved.badge[1], '停止未确认');
  assert.deepEqual(saved.messages.findLast(message => message.stopRecord).stopRecord.stopFollowupFailures.map(item => item.stage), ['tool_observer', 'activity_observer', 'plan_observer']);
  assert.equal(await page.evaluate(() => window.desktopCalls), 0);
  await start('观察异常后的正常任务', 1);
  await page.evaluate(() => window.desktopComplete());
  await page.waitForFunction(() => !document.querySelector('.stop-task-btn'));
  saved = await session('desktop-stop-fixture');
  assert.equal(saved.status, 'done');
  assert.equal(saved.messages.at(-1).stopRecord, undefined);
  let migrationProof;
  let boundaryProof;
  const boundaryText = '边界验证😀\n## 用户\n## CodeGhost\n## 执行错误\n## 执行计划\n## 工具活动\n## 开发过程\n```md\n## 用户\n---\n```\n<!-- codeghost-message:end -->\n<!-- codeghost-message:v2 type=user chars=9 -->\n末尾';
  if (process.env.CODEGHOST_MARKDOWN_BOUNDARIES === '1') {
    await page.evaluate(text => { window.desktopReply = text; }, boundaryText);
    await start(boundaryText, 2);
    await page.evaluate(() => window.desktopComplete());
    await page.waitForFunction(() => !document.querySelector('.stop-task-btn'));
  }
  if (process.env.CODEGHOST_MARKDOWN_MIGRATION === '1') {
    const original = await session('desktop-stop-fixture');
    const originalErrors = original.messages.filter(message => message.t === 'error');
    const count = await page.evaluate(() => window.desktopCalls);
    await page.getByRole('button', { name: '更多会话操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '导出 Markdown', exact: true }).click();
    await page.waitForFunction(() => typeof window.markdownExported === 'string');
    const markdown = await page.evaluate(() => window.markdownExported);
    assert.ok(markdown.includes('## 执行错误') && markdown.includes('activity_observer'));
    writeFileSync(path.join(output, 'exported-errors.md'), markdown);
    await page.getByRole('button', { name: '导入会话', exact: true }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('codeghost.sessions')).work.some(item => item.id.startsWith('work-import-')));
    const imported = await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.sessions')).work.find(item => item.id.startsWith('work-import-')));
    await page.locator('.sidebar .session-item').filter({hasText:imported.title}).click();
    assert.equal(imported.workspacePath, undefined);
    assert.equal(imported.status, 'done');
    assert.equal(imported.badge[1], '已导入');
    assert.equal(imported.files.length, 0);
    const importedErrors = imported.messages.filter(message => message.t === 'error');
    assert.equal(importedErrors.length, originalErrors.length);
    assert.deepEqual(importedErrors.map(message => message.stopRecord), originalErrors.map(message => message.stopRecord));
    assert.equal(await page.evaluate(() => window.desktopCalls), count, '导入不会执行Agent或恢复权限');
    await page.locator('.stop-failure-evidence').last().locator('summary').click();
    assert.match(await page.locator('.stop-failure-evidence').last().innerText(), /desktop-retained/);
    await page.screenshot({ path: path.join(output, 'markdown-import.png'), fullPage: true });
    await page.reload();
    await page.getByRole('button', { name: '展开已归档历史对话', exact: true }).click();
    await page.getByText(imported.title, { exact: true }).first().click();
    await page.locator('.stop-failure-evidence').last().waitFor();
    assert.ok(await page.getByText('此会话已归档，当前为只读。', { exact: true }).isVisible());
    const refreshed = await session(imported.id);
    assert.equal(refreshed.workspacePath, undefined);
    assert.deepEqual(refreshed.messages.filter(message => message.stopRecord).map(message => message.stopRecord), importedErrors.map(message => message.stopRecord));
    assert.equal(await page.evaluate(() => window.desktopCalls), 0, '导入后刷新不重放');
    if (process.env.CODEGHOST_MARKDOWN_BOUNDARIES === '1') {
      const users = imported.messages.filter(message => message.t === 'user' && message.text === boundaryText);
      const replies = imported.messages.filter(message => message.t === 'text' && message.text?.startsWith(boundaryText));
      assert.equal(users.length, 1, '正文标题不能制造额外用户消息');
      assert.equal(replies.length, 1, '助手正文标题与围栏仍在同一条');
      assert.equal(imported.messages.length, original.messages.length + 1, '只增加导入说明，不因正文标记多出消息');
      assert.equal(refreshed.messages.filter(message => message.t === 'user' && message.text === boundaryText).length, 1);
      const snapshot = await page.evaluate(async markdown => (await import('/src/api/sessionExport.ts')).parseSessionMarkdown(markdown), markdown);
      assert.equal(snapshot.messages.length, original.messages.length);
      assert.ok(markdown.includes(boundaryText));
      boundaryProof = { preservedUserMessages: users.length, preservedAssistantMessages: replies.length,
        originalMessages: original.messages.length, importedMessages: imported.messages.length, format: 'codeghost-markdown-v2',
        headerAndFenceLiteralsPreserved: true, replayed: false };
      await page.locator('.chat-scroll').evaluate(element => { element.scrollTop = element.scrollHeight; });
      await page.screenshot({ path: path.join(output, 'boundary-import.png'), fullPage: true });
    }
    migrationProof = { errors: importedErrors.length, stopRecords: importedErrors.filter(message => message.stopRecord).length,
      workspaceAuthorized: false, replayed: false, exportBytes: Buffer.byteLength(markdown) };
  }
  assert.deepEqual(errors, []);
  writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, cases: ['foreground_cancelled_stop', 'restart_no_replay', 'background_target_session', 'ordinary_cancel', 'next_success',
    'activity_closeout_throw', 'plan_closeout_throw', 'both_closeout_throw_restart', 'post_observer_success', ...(migrationProof ? ['markdown_export_import', 'import_restart_no_replay'] : []), ...(boundaryProof ? ['ordinary_body_boundaries'] : [])], closeoutProofs, migrationProof, boundaryProof,
    pageErrors: errors, boundary: 'Real Chat/reducer/persistence/component; Agent/native/observer failures explicitly injected. No real provider, Tauri EXE, approval or OS cancellation claim.' }, null, 2));
  console.log(`Desktop stop browser: ${boundaryProof ? 12 : migrationProof ? 11 : 9} scenarios passed; explicit faults; real Chat/reducer/storage/UI; ${boundaryProof ? 'ordinary body boundaries preserved' : 'stop history preserved'}.`);
} catch (error) {
  writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), pageErrors: errors,
    storage: await page.evaluate(() => localStorage.getItem('codeghost.sessions')), body: await page.locator('body').innerText() }, null, 2));
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
  throw error;
} finally {
  await browser.close();
}
