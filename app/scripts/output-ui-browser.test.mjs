import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.CODEGHOST_PLAYWRIGHT_PACKAGE || new URL('../../.dgb-local/browser-runtime/package.json', import.meta.url));
const { chromium } = require('playwright');
const output = fileURLToPath(new URL('../../.dgb-local/output-ui/', import.meta.url));
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
try {
  await page.goto(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420');
  await page.locator('#chatInput').waitFor();
  await page.evaluate(async () => {
    const { createActivityStore } = await import('/src/api/agentActivity.ts');
    let time = 1000;
    const store = createActivityStore(() => time += 100);
    const trace = store.begin('ui', 'D:/project');
    const read = { name: 'read_file', arguments: { path: 'src/example.ts' } };
    trace.toolStarted(read); trace.toolFinished(read, { success: true });
    const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['--test'], cwd: 'D:/project' } };
    trace.toolStarted(command); trace.toolFinished(command, { success: false, result: { exit_code: 1, stdout: 'tests 3\npass 2\nfail 1', stderr: 'Expected 4, received 5' } });
    trace.finish('attention', '测试未通过');
    const fixture = { id: 'output-ui', title: '修复计算结果', model: 'fixture', time: '12:00', status: 'done', badge: ['idle', '待验证'], meta: '', chips: [], files: [], messages: [
      { t: 'user', text: '检查计算函数，并运行测试。' },
      { t: 'activity', activity: store.get('ui') },
      { t: 'plan', plan: { summary: '检查计算函数并验证结果', status: 'interrupted', steps: [{ id: 'step-1', text: '修复边界条件', s: 'todo', failureReason: '测试未通过' }] } },
      { t: 'text', text: '已检查 `src/example.ts` 和对应测试。**有一项边界测试失败**，需要继续修复。\n\n| 检查项 | 结果 | 下一步 |\n| --- | --- | --- |\n| 整数相加 | 通过 | 保留现有实现 |\n| 空数组 | 通过 | 返回初始值 |\n| 小数精度 | 失败 | 改用整数分计算 |\n\n建议将金额转换为整数分，再进行运算：\n\n```ts\nconst cents = Math.round(amount * 100);\n```\n\n- 已读取实现和测试。\n- 下一步修复小数精度，并再次运行 `node --test`。', thinking: '先读取函数实现，再检查对应的测试结果。', verification: { status: 'failed', command: 'node --test', exitCode: 1, attempts: 1, repairRounds: 0 }, usage: { inputTokens: 19110, outputTokens: 9840 }, durationMs: 552000, usageByRoute: [{ phase: 'architect', providerId: 'openai', model: 'fixture-long-model-name', inputTokens: 1390, outputTokens: 662 }, { phase: 'execute', providerId: 'openai', model: 'fixture-long-model-name', inputTokens: 17720, outputTokens: 9180 }] },
    ] };
    fixture.messages.at(-1).verification.checks = [
      { status: 'failed', command: 'node --test', cwd: 'D:/project', exitCode: 1 },
      { status: 'passed', command: 'npm run typecheck', cwd: 'D:/project', exitCode: 0 },
      { status: 'not-run', command: 'npm run lint', cwd: 'D:/project' },
    ];
    localStorage.setItem('codeghost.sessions', JSON.stringify({ work: [fixture] }));
  });
  await page.reload();
  await page.locator('.command-evidence').waitFor();
  assert.equal(await page.locator('.command-evidence').getAttribute('open'), '');
  assert.match(await page.locator('.command-evidence').innerText(), /Expected 4, received 5/);
  assert.match(await page.locator('.verification-next-step').innerText(), /项目检查没通过，还不能确认能正常使用/);
  assert.equal(await page.locator('.verification-evidence details').getAttribute('open'), null, 'Technical check details fold by default');
  assert.equal(await page.getByRole('button', { name: '准备继续处理', exact: true }).isEnabled(), false, 'Legacy result without a task identity cannot prepare a new task');
  await page.locator('.verification-evidence summary').click();
  assert.match(await page.locator('.verification-evidence').innerText(), /验证失败：node --test/);
  assert.match(await page.locator('.verification-evidence').innerText(), /验证通过：npm run typecheck/);
  assert.match(await page.locator('.verification-evidence').innerText(), /待复查：npm run lint/);
  assert.match(await page.locator('.development-strip[data-tool="exec_command"]').innerText(), /本机执行 · 无沙箱隔离/);
  assert.equal(await page.locator('.content-source-label').innerText(), '最终结果');
  assert.equal(await page.locator('.response-markdown table tbody tr').count(), 3, 'GFM tables render');
  assert.equal(await page.locator('.response-markdown strong').innerText(), '有一项边界测试失败');
  assert.equal(await page.locator('.response-code-block pre').innerText(), 'const cents = Math.round(amount * 100);\n');
  assert.equal(await page.locator('.development-strip[data-tool="read_file"] details').getAttribute('open'), null, 'Successful tool details fold by default');
  assert.ok((await page.locator('.development-strip[data-tool="read_file"]').boundingBox()).height <= 32, 'Successful tool occupies one compact row');
  assert.equal(await page.locator('.plan-title').count(), 1, 'Only one plan heading');
  assert.equal(await page.locator('.assistant-turn').count(), 1, 'Plan, activity and result belong to one turn');
  assert.equal(await page.locator('.plan-card .plan-step-details').getAttribute('open'), null);
  assert.equal(await page.locator('.reasoning-panel').getAttribute('open'), null);
  assert.equal(await page.locator('.development-activity .reasoning-panel').count(), 1, 'Thinking belongs to execution record');
  assert.match(await page.locator('.reasoning-panel summary').innerText(), /深度思考/);
  await page.locator('.reasoning-panel summary').click();
  assert.match(await page.locator('.reasoning-content').innerText(), /先读取函数/);
  await page.locator('.reasoning-panel summary').click();
  assert.equal(await page.locator('.usage-route-details').getAttribute('open'), null);
  await page.locator('.usage-route-details summary').click();
  await page.locator('.usage-route-details summary').click();
  for (const [width, height] of [[1920, 1080], [1440, 1000], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    for (const theme of ['dark', 'light', 'minimal']) {
      await page.locator('#app').evaluate((element, theme) => { element.dataset.theme = theme; }, theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No page overflow');
      assert.ok(await page.locator('.response-metrics').evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'No metrics overflow');
      assert.ok(await page.locator('.development-heading').isVisible(), 'Execution heading visible');
      assert.ok(await page.locator('.ctrl-bar').evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Toolbar fits');
      assert.ok(await page.locator('.response-markdown').evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Markdown fits');
      const verificationLayout = await page.locator('.verification-evidence').evaluate(element => ({
        width: element.clientWidth, scroll: element.scrollWidth,
        children: [...element.querySelectorAll('*')].map(child => ({ tag: child.tagName, width: child.clientWidth, scroll: child.scrollWidth })),
      }));
      if (verificationLayout.scroll > verificationLayout.width + 1) await page.screenshot({ path: `${output}/verification-overflow.png` });
      assert.ok(verificationLayout.scroll <= verificationLayout.width + 1, `Verification checks fit ${width} ${theme}: ${JSON.stringify(verificationLayout)}`);
      assert.equal(await page.locator('.ctrl-bar .ctx-summary').count(), 0, '上下文技术指标不进入普通输入栏');
      await page.locator('.chat-scroll').evaluate(element => { element.scrollTop = 0; });
      await page.screenshot({ path: `${output}/${theme}-${width}-execution.png` });
      await page.locator('.chat-scroll').evaluate(element => { element.scrollTop = element.scrollHeight; });
      await page.screenshot({ path: `${output}/${theme}-${width}.png` });
    }
  }
  await page.getByRole('button', { name: '收起开发过程', exact: true }).click();
  assert.equal(await page.locator('.development-timeline').count(), 0);
  await page.getByRole('button', { name: '展开开发过程', exact: true }).click();
  assert.equal(await page.locator('.command-evidence').count(), 1);
  // 模型文本不应执行 HTML、危险 URL 或自动请求远程图片。
  await page.evaluate(() => {
    const sessions = JSON.parse(localStorage.getItem('codeghost.sessions'));
    sessions.work[0].messages.at(-1).text = '[危险链接](javascript:alert%281%29)\n\n<script>window.markdownExecuted = true</script>\n\n<img src="x" onerror="window.markdownExecuted = true">\n\n![远程图片](https://example.invalid/tracker.png)\n\n[文档](https://example.com/docs)';
    localStorage.setItem('codeghost.sessions', JSON.stringify(sessions));
  });
  await page.reload();
  await page.locator('.response-markdown').waitFor();
  assert.equal(await page.locator('.response-markdown script, .response-markdown img, .response-markdown [onerror]').count(), 0);
  assert.equal(await page.locator('.response-markdown a').count(), 1);
  assert.equal(await page.locator('.response-markdown a').getAttribute('href'), 'https://example.com/docs');
  assert.equal(await page.evaluate(() => window.markdownExecuted), undefined);
  assert.deepEqual(errors, []);
  console.log('Output UI: safe Markdown, tables/code, compact tool rows, failure evidence, folding, three themes and three viewports passed');
} finally { await browser.close(); }
