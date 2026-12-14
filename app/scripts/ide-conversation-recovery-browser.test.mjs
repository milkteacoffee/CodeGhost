import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_IDE_RECOVERY_OUTPUT || '../.dgb-local/conversation-recovery-20261207/ide-browser');
await mkdir(output, { recursive: true });
const web = path.join(output, 'web'); await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample')).trim();
function supplement() {
  const f = window.__fixture, old = window.codeghostPost;
  f.clipboard = { text: '', html: '' }; f.resources = new Map();
  f.emit = () => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) }));
  window.codeghostPost = message => {
    const reply = (data, error = '') => f.events([{ type: 'reply', id: message.id, data, error }]);
    if (message.type === 'messageClipboard') {
      f.calls.push(message);
      if (message.operation === 'copy') { f.clipboard = { text: message.text, html: message.html }; reply({}); }
      else if (f.delayRead) setTimeout(() => reply(f.clipboard), 300);
      else reply(f.clipboard);
      return;
    }
    if (message.type === 'pasteMessage') {
      f.calls.push(message);
      const attachments = message.attachments.map((item, i) => ({ ...item, path: 'D:/fixture/pasted-' + i + '.png' }));
      f.snapshot.attachments.push(...attachments); reply({ attachments }); f.emit(); return;
    }
    if (message.type === 'inspect' && message.payload?.action === 'messageResource') {
      f.calls.push(message); reply({ value: f.resources.get(message.payload.key) ?? null }); return;
    }
    if (message.type === 'refresh') { f.calls.push(message); return; }
    old(message);
  };
}
const server = createServer(async (_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(await readFile(path.join(web, 'index.html')));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { status: 'running', checks: [], errors: [], external: [], scope: '实际打包的React/JCEF页面在Chrome执行；宿主、模型、资源及剪贴板为合成，不读用户系统剪贴板' };
let browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  context = await browser.newContext({ viewport: { width: 420, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce' }); context.setDefaultTimeout(10000);
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript({ content: '(' + backend + ')();(' + supplement + ')();' });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error))); await page.goto(origin);
  const input = page.getByRole('textbox', { name: '任务输入框', exact: true }); await input.waitFor();
  await check('插件文件路径块按类型显示，去掉前缀并保留原草稿', async () => {
    await input.fill('原草稿'); await page.evaluate(() => window.__fixture.events([{ type: 'contextAdded', paths: ['main.ts', 'README.md'] }]));
    await page.locator('.ide-composer .file-reference-chip').nth(1).waitFor(); assert.equal(await input.inputValue(), '原草稿');
    await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '复制全部内容', exact: true }).click();
    await page.waitForFunction(() => window.__fixture.clipboard.text.includes('README.md'));
    assert.match(await page.evaluate(() => window.__fixture.clipboard.text), /D:\/fixture\/project\/main\.ts/);
    assert.doesNotMatch(await page.evaluate(() => window.__fixture.clipboard.text), /引用本地路径/);
  });
  await check('历史原图按资源ID读取，一键图文复制与右键粘贴完整回填且不自动发送', async () => {
    await page.evaluate(async () => {
      const f = window.__fixture, id = '11111111-1111-4111-8111-111111111111';
      const content = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
      const attachment = { name: '历史原图.png', kind: 'image', path: 'clipboard://original', mime: 'image/png', size: atob(content).length, content };
      const raw = JSON.stringify(attachment), digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))), b => b.toString(16).padStart(2, '0')).join('');
      f.resources.set('codeghost.message-resource.' + id, JSON.stringify({ version: 1, chars: raw.length, hashes: [digest] }));
      f.resources.set('codeghost.message-resource.' + id + '.0', JSON.stringify(raw));
      f.events([{ type: 'history', data: { sessionId: 'resources', revision: 'fixture', before: null, messages: [{ role: 'user', text: '完整历史正文', sourceIndex: 0, messageId: 'user', attachments: [{ name: attachment.name, kind: 'image', size: attachment.size, resourceId: id }] }] } }]);
    });
    await page.getByRole('button', { name: '复制输入', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '复制全部内容', exact: true }).click();
    await page.waitForFunction(() => window.__fixture.clipboard.html.includes('data:image/png;base64,'));
    await input.fill('前缀 '); await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '粘贴到输入框', exact: true }).click();
    await page.locator('.ide-composer .attachment-card').waitFor(); assert.equal(await input.inputValue(), '前缀 完整历史正文');
    assert.equal(await page.evaluate(() => window.__fixture.calls.some(call => call.type === 'send')), false);
    await page.screenshot({ path: path.join(output, 'clipboard.png') });
  });
  await check('异步读取剪贴板期间编辑输入，迟到结果不覆盖新稿', async () => {
    await page.evaluate(() => { window.__fixture.delayRead = true; window.__fixture.clipboard = { text: '迟到的文字', html: '' }; });
    await input.fill('开始'); await input.click({ button: 'right' }); await page.getByRole('menuitem', { name: '粘贴到输入框', exact: true }).click();
    await input.fill('用户正在修改的新稿'); await page.getByText('输入或会话已变化，请重新粘贴', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '用户正在修改的新稿');
  });
  await check('工具执行时思考摘要置底，终态完整Markdown结论保留且无横向溢出', async () => {
    await page.evaluate(() => {
      const f = window.__fixture; f.snapshot.running = true; f.emit();
      f.events([{ type: 'clear' }, { type: 'turn', text: '合成任务', startedAt: Date.now() },
        { type: 'thinking', text: '第一段\n\n最新一段：正在核对文件。', mode: 'replace' },
        { type: 'activity', stepId: 'read', tool: 'read_file', preview: 'main.ts', startedAt: Date.now() }]);
    });
    await page.locator('.reasoning-latest-text').waitFor(); assert.match(await page.locator('.reasoning-latest-text').innerText(), /最新一段/);
    assert.equal(await page.locator('.reasoning-latest').evaluate(el => el.previousElementSibling?.classList.contains('development-activity')), true);
    assert.equal(await page.getByRole('button', { name: '复制回复', exact: true }).count(), 0);
    await page.evaluate(() => {
      const f = window.__fixture;
      f.events([{ type: 'tool', stepId: 'read', tool: 'read_file', success: true, summary: '读取完成' },
        { type: 'text', text: '# 完整结论\n\n```ts\nconst result = 42;\n```\n\n|检查|结果|\n|---|---|\n|恢复|通过|' }, { type: 'result', success: true }]);
      f.snapshot.running = false; f.emit();
    });
    await page.locator('.assistant-conclusion table').waitFor(); assert.match(await page.locator('.assistant-conclusion pre').innerText(), /const result = 42/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
    await page.screenshot({ path: path.join(output, 'complete-output.png') });
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1; await page?.screenshot({ path: path.join(output, 'failed.png') }).catch(() => {}); }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await context?.close(); await browser?.close(); await new Promise(resolve => server.close(resolve)); console.log(JSON.stringify({ output, ...report }, null, 2)); }
