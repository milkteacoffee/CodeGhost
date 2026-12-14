import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const env = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(env.moduleUrl));
const output = path.resolve(env.repositoryRoot, process.env.CODEGHOST_VOICE_EVIDENCE || '.dgb-local/composer-voice-20261210/browser-01');
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实共享UI、PC采集／IDE传输、合成PCM与ASR，未访问个人麦克风或真实供应商', checks: [], errors: [] };
let browser, server, last;
try {
  await build({ root: env.appRoot, envDir: false, publicDir: false, configFile: false, logLevel: 'warn',
    plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    define: { 'process.env.NODE_ENV': '"production"' }, build: { outDir: path.join(output, 'web'), sourcemap: true,
      lib: { entry: path.join(env.appRoot, 'src/__tests__/composer-voice.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' } } });
  server = createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname;
    if (name === '/') { res.setHeader('Content-Type', 'text/html;charset=utf-8'); res.end('<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'); return; }
    if (!/^\/[a-zA-Z0-9._-]+$/.test(name)) { res.writeHead(404).end(); return; }
    try { res.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); res.end(await readFile(path.join(output, 'web', name.slice(1)))); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  for (const ide of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } }); last = page;
    page.on('pageerror', error => report.errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    await page.addInitScript(interactionBackendFixture);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + (ide ? '/?ide' : '/')); await page.getByRole('button', { name: '语音输入', exact: true }).waitFor();
    const draft = page.getByRole('textbox', { name: '任务草稿' });
    const start = async () => { await page.getByRole('button', { name: '语音输入', exact: true }).click(); await page.getByRole('button', { name: '结束语音录音' }).waitFor(); await page.waitForTimeout(120); };
    const stop = async () => { await page.getByRole('button', { name: '结束语音录音' }).click(); await page.getByRole('button', { name: '转写并填入草稿' }).waitFor(); };
    const cancel = () => page.getByRole('button', { name: '取消语音输入' }).click();
    await draft.fill('原草稿'); await start();
    assert.equal(await page.getByLabel('录音音量').count(), 1);
    await page.screenshot({ path: path.join(output, `${ide ? 'ide' : 'pc'}-recording.png`) });
    await stop(); assert.equal(await page.evaluate(() => window.voiceFixture.requests), 0);
    await page.getByRole('button', { name: '转写并填入草稿' }).click(); await page.getByText('已填入草稿', { exact: true }).waitFor();
    assert.equal(await draft.inputValue(), '原草稿\n合成识别文本'); assert.equal(await page.evaluate(() => window.voiceFixture.sent), 0);
    report.checks.push(`${ide ? 'IDE' : 'PC'}录音状态、确认后ASR、仅填草稿`); await cancel();

    await start(); await stop(); await page.evaluate(() => { window.voiceFixture.slow = true; });
    await page.getByRole('button', { name: '转写并填入草稿' }).click(); await page.getByText('正在转写…', { exact: true }).waitFor();
    await draft.fill('用户继续输入'); await page.evaluate(() => window.voiceFixture.release?.());
    await page.getByRole('textbox', { name: '语音识别结果' }).waitFor(); assert.equal(await draft.inputValue(), '用户继续输入');
    await page.getByRole('button', { name: '追加到当前草稿' }).click(); assert.equal(await draft.inputValue(), '用户继续输入\n合成识别文本');
    report.checks.push(`${ide ? 'IDE' : 'PC'}不覆盖新草稿，识别结果可追加`);

    await page.evaluate(() => { window.voiceFixture.slow = true; }); await start(); await stop();
    await page.getByRole('button', { name: '转写并填入草稿' }).click(); await page.getByText('正在转写…', { exact: true }).waitFor();
    await page.getByRole('button', { name: '切换身份' }).click(); await page.evaluate(() => window.voiceFixture.release?.());
    await page.waitForTimeout(80); assert.equal(await draft.inputValue(), '用户继续输入\n合成识别文本');
    assert.equal(await page.getByRole('group', { name: '语音输入状态' }).count(), 0);
    if (ide) assert.ok(await page.evaluate(() => window.voiceFixture.messages.some(item => item.type === 'cancelVoiceQuery')));
    report.checks.push(`${ide ? 'IDE' : 'PC'}身份切换取消，迟到转写不串会话`);

    await page.evaluate(() => { window.voiceFixture.slow = false; window.voiceFixture.denied = true; });
    await page.getByRole('button', { name: '语音输入', exact: true }).click(); await page.getByText('麦克风权限被拒绝', { exact: true }).waitFor(); await cancel();
    await page.evaluate(() => { window.voiceFixture.denied = false; }); await start(); await cancel();
    assert.ok(await page.evaluate(() => window.voiceFixture.stopped > 0)); report.checks.push(`${ide ? 'IDE' : 'PC'}设备拒绝可见、取消释放录音`);

    const toggle = page.getByRole('switch', { name: '模型仅连接本机' });
    assert.equal(await toggle.isChecked(), false); await toggle.click(); await page.waitForFunction(() => document.querySelector('[aria-label="模型仅连接本机"]').getAttribute('aria-checked') === 'true');
    await page.evaluate(() => { window.voiceFixture.savesFail = true; }); await toggle.click(); await page.getByRole('alert').waitFor();
    assert.equal(await toggle.isChecked(), true);
    await page.evaluate(() => { window.voiceFixture.savesFail = false; }); await toggle.click(); await page.waitForFunction(() => document.querySelector('[aria-label="模型仅连接本机"]').getAttribute('aria-checked') === 'false');
    report.checks.push(`${ide ? 'IDE' : 'PC'}安全设置保存及磁盘失败不虚报`);

    for (const width of [1000, 600, 460]) {
      await page.setViewportSize({ width, height: 850 }); await page.waitForTimeout(70);
      const layout = await page.locator('.cg-composer-toolbar').evaluate(bar => {
        const controls = [...bar.querySelectorAll('button')].map(item => { const r = item.getBoundingClientRect(); return { label: item.getAttribute('aria-label'), x: r.x, y: r.y, width: r.width, height: r.height, right: r.right }; });
        return { controls, overflow: bar.scrollWidth > bar.clientWidth + 1, right: bar.getBoundingClientRect().right };
      });
      assert.equal(layout.overflow, false, JSON.stringify(layout));
      for (const control of layout.controls) { assert.equal(control.height, 32, JSON.stringify(control)); assert.ok(control.right <= layout.right + 1); }
      assert.ok(layout.controls.every(control => Math.abs(control.y - layout.controls[0].y) < 1));
      await page.screenshot({ path: path.join(output, `${ide ? 'ide' : 'pc'}-${width}.png`) });
      report.checks.push(`${ide ? 'IDE' : 'PC'} ${width}px单行对齐无溢出`);
    }
    await page.getByRole('button', { name: '切换主题' }).click();
    await page.screenshot({ path: path.join(output, `${ide ? 'ide' : 'pc'}-light.png`) }); await page.close();
  }
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (last && !last.isClosed()) {
  report.body = await last.locator('body').innerText().catch(String);
  await last.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }).catch(cause => { report.screenshotError = String(cause); });
} throw error; }
finally { await browser?.close(); await new Promise(resolve => server ? server.close(resolve) : resolve()); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); }
console.log('PASS ' + report.checks.length + ' composer voice browser checks');
