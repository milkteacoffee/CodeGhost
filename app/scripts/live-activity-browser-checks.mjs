import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkLiveActivity({ page, check, output }) {
  const live = page.locator('.development-activity[data-live="true"]').last();
  await check('分段真实流：结束前可见供应商摘要和正文，不伪造思考，可手动收起', async () => {
    await page.evaluate(() => {
      const originalFetch = window.fetch.bind(window);
      const originalInvoke = window.__TAURI_INTERNALS__.invoke;
      const wire = window.__liveActivity = { streams: [], requests: [], originalFetch, originalInvoke };
      const encoder = new TextEncoder();
      wire.emit = (index, delta, finish = null) => wire.streams[index].enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finish }] }) + '\n\n'));
      wire.finish = index => { wire.streams[index].enqueue(encoder.encode('data: [DONE]\n\n')); wire.streams[index].close(); };
      window.fetch = async (input, init) => {
        if (String(input) === 'https://relay.example.test/v1/chat/completions') {
          wire.requests.push(JSON.parse(String(init.body)));
          return new Response(new ReadableStream({ start(controller) { wire.streams.push(controller); } }), { headers: { 'Content-Type': 'text/event-stream' } });
        }
        return originalFetch(input, init);
      };
      const invoke = async (command, args) => {
        if (command === 'capture_task_snapshot') return { workspaceIdentity: 'live-fixture-workspace', files: args.paths.map(path => ({ path, fingerprint: 'a'.repeat(64) })) };
        if (command === 'read_file' && args.path.endsWith('other-fixture.txt')) return { success: true, data: 'second fixture file' };
        if (command === 'read_file' && args.path.endsWith('live-fixture.txt')) return new Promise(resolve => { wire.readDone = () => resolve({ success: true, data: 'fixture file' }); });
        if (command === 'prepare_command') return { ticket: 'c'.repeat(64), directory: '.', environment: '测试宿主' };
        if (command === 'discard_command') return;
        if (command === 'exec_command' && args.cmd === 'node') return new Promise(resolve => { wire.command = args; wire.commandDone = () => resolve({ success: true, stdout: 'v24.fixture', stderr: '', exit_code: 0 }); });
        return originalInvoke(command, args);
      };
      window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
      window.__models.dispatch({ type: 'SET', payload: { exec: 'fullauto', providerId: 'oneapi-fixture', model: 'fixture-chat', thinking: true } });
    });
    const composer = page.getByRole('textbox', { name: '任务输入框', exact: true });
    await composer.fill('读取 live-fixture.txt，再运行 node --version，最后简短回复。'); await composer.press('Enter');
    await page.waitForFunction(() => window.__liveActivity.streams.length === 1);
    await page.waitForFunction(() => document.querySelector('.development-activity[data-live="true"]')?.getAttribute('data-quiet') === 'true');
    const alignment = await page.locator('.run-progress-notice').evaluate(element => {
      const notice = element.getBoundingClientRect(), chat = element.closest('main').getBoundingClientRect();
      return { offset: Math.abs(notice.x + notice.width / 2 - chat.x - chat.width / 2), align: getComputedStyle(element).justifyContent };
    });
    assert.ok(alignment.offset < 2, JSON.stringify(alignment)); assert.equal(alignment.align, 'center');
    await page.screenshot({ path: path.join(output, 'waiting-centered.png') });
    assert.equal(await live.getByRole('button', { name: '收起过程', exact: true }).isVisible(), true);
    await page.evaluate(() => {
      window.__liveActivity.emit(0, { reasoning_content: '这是合成摘要分段。'.repeat(65) + '先核对文件，再查看环境版本；只显示供应商实际返回的摘要。' });
      window.__liveActivity.emit(0, { content: '我先读取文件，然后检查本地运行环境。' });
    });
    await live.getByLabel('实时思考摘要', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.development-thinking-preview')?.innerText.includes('先核对文件'));
    const position = await live.boundingBox();
    const scrollArea = await page.locator('.chat-scroll').boundingBox();
    assert.ok(position && scrollArea && position.y < scrollArea.y + scrollArea.height, '主动发送后必须跟随到本轮实时输出');
    assert.ok((await live.innerText()).includes('先核对文件'));
    assert.ok((await live.getByLabel('实时思考摘要', { exact: true }).getAttribute('title')).includes('420 字符'));
    assert.ok((await live.getByLabel('实时思考摘要', { exact: true }).innerText()).startsWith('…'));
    assert.equal(await page.locator('.streaming').last().isVisible(), true);
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work[0].status), 'run');
    await live.getByRole('button', { name: '收起过程', exact: true }).click();
    assert.equal(await live.locator('.development-timeline').count(), 0);
    await page.evaluate(() => window.__liveActivity.emit(0, { content: '读取完成后会继续执行检查。' }));
    assert.equal(await live.getByRole('button', { name: '查看过程', exact: true }).isVisible(), true);
    await live.getByRole('button', { name: '查看过程', exact: true }).click();
    await live.locator('.reasoning-panel > summary').click();
    assert.equal(await live.locator('.reasoning-content').isVisible(), true);
    await live.locator('.reasoning-panel > summary').click();
    await page.screenshot({ path: path.join(output, 'live-model-stream.png') });
  });
  await check('真实工具回调：读取和命令运行期间行可见，中间模型说明跨请求保留', async () => {
    await page.evaluate(() => {
      window.__liveActivity.emit(0, { tool_calls: [{ index: 0, id: 'live-read', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'live-fixture.txt' }) } }, { index: 1, id: 'live-read-other', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'other-fixture.txt' }) } }] }, 'tool_calls');
      window.__liveActivity.finish(0);
    });
    await page.waitForFunction(() => Boolean(window.__liveActivity.readDone));
    const reading = live.locator('[data-tool="read_file"][data-status="running"]');
    assert.equal(await reading.isVisible(), true);
    const stop = page.getByRole('button', { name: '停止当前任务', exact: true });
    assert.equal(await stop.isVisible(), true);
    assert.equal(await stop.evaluate(element => getComputedStyle(element).borderTopWidth), '0px');
    assert.ok((await reading.innerText()).includes('live-fixture.txt'));
    assert.equal(await live.getByLabel('模型进展', { exact: true }).count(), 1);
    assert.ok((await live.innerText()).includes('我先读取文件'));
    await page.screenshot({ path: path.join(output, 'live-file-reading.png') });
    await page.evaluate(() => window.__liveActivity.readDone());
    await page.waitForFunction(() => window.__liveActivity.streams.length === 2);
    assert.ok((await live.innerText()).includes('我先读取文件'));
    await page.evaluate(() => {
      window.__liveActivity.emit(1, { content: '文件已读取，现在执行版本检查。' });
      window.__liveActivity.emit(1, { tool_calls: [{ index: 0, id: 'live-command', type: 'function', function: { name: 'exec_command', arguments: JSON.stringify({ cmd: 'node', args: ['--version'] }) } }] }, 'tool_calls');
      window.__liveActivity.finish(1);
    });
    await page.waitForFunction(() => Boolean(window.__liveActivity.commandDone));
    const command = live.locator('[data-tool="exec_command"][data-status="running"]');
    assert.equal(await command.isVisible(), true);
    const commandText = await command.innerText();
    assert.ok(commandText.includes('node') && commandText.includes('--version'), commandText);
    await command.locator('summary').click();
    assert.equal(await command.locator('[aria-label="执行命令"]').isVisible(), true);
    assert.equal(await live.getByLabel('模型进展', { exact: true }).count(), 2);
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work[0].status), 'run');
    await page.screenshot({ path: path.join(output, 'live-command-running.png') });
    await page.evaluate(() => window.__liveActivity.commandDone());
    await page.waitForFunction(() => window.__liveActivity.streams.length === 3);
    await page.locator('.run-progress-notice').getByText('操作已结束，等待模型继续', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, 'live-command-awaiting-model.png') });
    await page.evaluate(() => { window.__liveActivity.emit(2, { content: '文件和环境版本已检查，未修改项目。' }, 'stop'); window.__liveActivity.finish(2); });
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    assert.equal(await page.locator('.run-progress-notice').count(), 0);
    const ended = page.locator('.development-activity').last();
    assert.equal(await ended.getAttribute('data-live'), 'false');
    assert.equal(await ended.getByRole('button', { name: '收起过程', exact: true }).isVisible(), true);
    assert.equal(await page.getByText('最终答复', { exact: true }).count(), 0);
    assert.equal(await page.getByText('文件和环境版本已检查，未修改项目。', { exact: true }).count(), 1);
    assert.equal(await ended.getByLabel('模型进展', { exact: true }).count(), 2);
    const saved = await page.evaluate(() => window.__models.snapshot().sessions.work[0].messages.filter(message => message.t === 'activity').at(-1).activity);
    assert.equal(saved.completedTools, 3); assert.equal(saved.entries.filter(entry => entry.kind === 'commentary').length, 2);
    await page.screenshot({ path: path.join(output, 'live-completed-timeline.png') });
    await page.evaluate(() => {
      window.fetch = window.__liveActivity.originalFetch;
      window.__TAURI_INTERNALS__.invoke = window.__liveActivity.originalInvoke;
      window.__TAURI__.core.invoke = window.__liveActivity.originalInvoke;
    });
  });
  await check('历史中断和交付提醒仍可见，空执行态保留首屏提示，不恢复旧工具控制', async () => {
    const original = await page.evaluate(() => window.__models.snapshot().sessions.work[0]);
    await page.evaluate(() => {
      const session = window.__models.snapshot().sessions.work[0];
      window.__models.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: { messages: [
        { t: 'user', text: '中断历史夹具' },
        { t: 'agent', text: '已返回的片段', partialResponse: true },
        { t: 'agent', text: '尚待交付', delivery: { required: true, changedPaths: [] } },
      ] } } });
    });
    await page.getByText('中断回复', { exact: true }).waitFor();
    assert.equal(await page.getByText('内容不完整', { exact: true }).isVisible(), true);
    assert.equal(await page.getByText('尚未交付 · 本轮未确认文件变更', { exact: true }).isVisible(), true);
    await page.evaluate(() => {
      const session = window.__models.snapshot().sessions.work[0];
      window.__models.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: { status: 'run', messages: [] } } });
    });
    await page.getByText('今天想完成什么？', { exact: true }).waitFor();
    await page.evaluate(original => window.__models.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: original.id, patch: original } }), original);
  });
}
