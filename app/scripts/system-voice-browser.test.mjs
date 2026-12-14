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
assert.ok(process.env.CODEGHOST_VOICE_EVIDENCE, '必须指定独立证据目录');
const output = path.resolve(env.repositoryRoot, process.env.CODEGHOST_VOICE_EVIDENCE);
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: 'PC实际组件、内联听写流与ASR合成回执；未开启系统麦克风，不替代真实Windows识别', checks: [], errors: [] };
let browser, server, page;
try {
  await build({ root: env.appRoot, envDir: false, publicDir: false, configFile: false, logLevel: 'warn',
    plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': env.versionHistory } },
    define: { 'process.env.NODE_ENV': '"production"' }, build: { outDir: path.join(output, 'web'), sourcemap: true,
      lib: { entry: path.join(env.appRoot, 'src/__tests__/system-voice.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' } } });
  server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname;
    if (name === '/') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end('<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'); return; }
    if (!/^\/[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
    try { response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(await readFile(path.join(output, 'web', name.slice(1)))); }
    catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: env.browser, headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.addInitScript(interactionBackendFixture);
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const draft = page.getByRole('textbox', { name: '任务草稿' });
  const microphone = page.getByRole('button', { name: '语音输入', exact: true });
  const select = page.getByRole('combobox', { name: '语音输入方式' });
  const method = async name => { await select.click(); await page.getByRole('option', { name, exact: true }).click(); await page.getByText('已保存', { exact: true }).waitFor(); };
  await select.waitFor(); assert.match(await select.innerText(), /内联语音输入/);
  await draft.fill('测试原草稿不会被修改');
  await draft.evaluate(editor => { editor.focus(); editor.setSelectionRange(2, 5, 'backward'); });
  await microphone.click();
  await page.waitForFunction(() => window.systemVoiceFixture.opened === 1);
  const initial = await page.evaluate(() => window.systemVoiceFixture);
  assert.deepEqual(initial.captures, [{ start: 2, end: 5, focused: true }]);
  assert.equal(initial.microphone, 0); assert.equal(initial.requests, 0); assert.equal(initial.sent, 0);
  assert.equal(await draft.inputValue(), '测试原草稿不会被修改');
  assert.equal(await page.getByText('配置语音转写', { exact: true }).count(), 0);
  assert.equal(await page.locator('.cg-voice-popover').count(), 0);
  await page.getByRole('status').filter({ hasText: '正在聆听' }).waitFor();
  report.checks.push('无ASR默认内联开始，保留选区，无浮窗或额外审批');
  await page.evaluate(() => {
    window.systemVoiceFixture.emit({ kind: 'partial', text: '临时' });
    window.systemVoiceFixture.emit({ kind: 'final', text: '替换' });
  });
  await page.waitForFunction(() => document.querySelector('textarea').value === '测试替换不会被修改');
  await page.evaluate(() => window.systemVoiceFixture.emit({ kind: 'final', text: '继续' }));
  assert.equal(await draft.inputValue(), '测试替换继续不会被修改');
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.sent), 0);
  await page.getByRole('button', { name: '结束语音输入', exact: true }).click(); await microphone.waitFor();
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.stopped), 1);
  await page.evaluate(() => window.systemVoiceFixture.late({ kind: 'final', text: '不应写入' }));
  assert.equal(await draft.inputValue(), '测试替换继续不会被修改');
  report.checks.push('流式最终文字替换选区并连续插入，停止后拒绝迟到文字且不自动发送');

  await microphone.click(); await page.waitForFunction(() => window.systemVoiceFixture.opened === 2);
  await page.getByRole('button', { name: '切换会话' }).click(); await microphone.waitFor();
  await page.waitForFunction(() => window.systemVoiceFixture.cancelled >= 1);
  await page.evaluate(() => window.systemVoiceFixture.late({ kind: 'final', text: '旧会话' }));
  assert.equal(await draft.inputValue(), '测试替换继续不会被修改');
  report.checks.push('切换会话取消麦克风并拒绝旧文字');
  await microphone.click(); await page.getByRole('button', { name: '结束语音输入', exact: true }).waitFor();
  await draft.fill('手动修改'); await microphone.waitFor();
  await page.waitForFunction(() => window.systemVoiceFixture.cancelled >= 2);
  await page.evaluate(() => window.systemVoiceFixture.late({ kind: 'final', text: '不可覆盖' }));
  assert.equal(await draft.inputValue(), '手动修改');
  report.checks.push('用户手动编辑时停止听写，不覆盖新草稿');
  await microphone.click(); await page.getByRole('button', { name: '结束语音输入', exact: true }).waitFor();
  await page.keyboard.press('Escape'); await microphone.waitFor();
  await page.waitForFunction(() => window.systemVoiceFixture.cancelled >= 3);
  await microphone.click(); await page.getByRole('button', { name: '结束语音输入', exact: true }).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await microphone.waitFor();
  await page.waitForFunction(() => window.systemVoiceFixture.cancelled >= 4);
  report.checks.push('Esc与窗口切走都释放本次识别');
  const beforeError = await page.locator('.cg-composer-toolbar').boundingBox();
  await page.evaluate(() => { window.systemVoiceFixture.denied = true; });
  await microphone.click(); await page.locator('.cg-voice-error-dot').waitFor();
  const afterError = await page.locator('.cg-composer-toolbar').boundingBox();
  assert.equal(beforeError.height, afterError.height); assert.equal(beforeError.width, afterError.width);
  assert.equal(await page.locator('.cg-voice-inline.is-error').count(), 0);
  await draft.hover(); await microphone.hover();
  await page.getByRole('tooltip').filter({ hasText: '输入位置已变化' }).waitFor();
  await page.getByRole('tooltip').evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  await page.screenshot({ path: path.join(output, 'pc-voice-error-compact.png') });
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.microphone), 0);
  assert.equal(await page.locator('.cg-voice-popover').count(), 0);
  await page.evaluate(() => { window.systemVoiceFixture.denied = false; });
  report.checks.push('系统拒绝只显示麦克风红点，悬浮说明且工具栏尺寸不变，无弹窗或付费回退');

  await page.getByRole('button', { name: '切换禁用' }).click(); assert.equal(await microphone.isDisabled(), true);
  await page.getByRole('button', { name: '切换禁用' }).click();
  report.checks.push('输入不可用时麦克风同步禁用');
  await page.evaluate(() => { window.systemVoiceFixture.savesFail = true; });
  await select.click(); await page.getByRole('option', { name: '自定义转写服务', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '合成磁盘拒绝' }).waitFor();
  assert.match(await select.innerText(), /内联语音输入/);
  await page.evaluate(() => { window.systemVoiceFixture.savesFail = false; });
  report.checks.push('设置保存失败保留系统方式，不显示成功或切换到收费路径');

  await method('自定义转写服务');
  await page.getByRole('button', { name: '准备自定义测试端点' }).click();
  await microphone.click(); await page.getByRole('button', { name: '结束语音录音' }).waitFor();
  await page.waitForTimeout(120); await page.getByRole('button', { name: '结束语音录音' }).click();
  await page.getByRole('button', { name: '转写并填入草稿' }).waitFor();
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.requests), 0);
  await page.getByRole('button', { name: '转写并填入草稿' }).click();
  await page.getByText('已填入草稿', { exact: true }).waitFor();
  assert.equal(await draft.inputValue(), '手动修改\n自定义服务合成文字');
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.requests), 1);
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.sent), 0);
  report.checks.push('显式自定义服务继续支持本地录音、费用确认和只填草稿');
  await method('内联语音输入（默认）');
  await page.reload(); await microphone.waitFor(); assert.match(await select.innerText(), /内联语音输入/);
  await microphone.click(); await page.waitForFunction(() => window.systemVoiceFixture.opened === 1);
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.microphone), 0);
  report.checks.push('设置持久化，重载仍用系统且无ASR依赖');
  await page.screenshot({ path: path.join(output, 'pc-system-voice-dark.png') });
  await page.getByRole('button', { name: '切换主题' }).click();
  await page.screenshot({ path: path.join(output, 'pc-system-voice-light.png') });
  await page.getByRole('button', { name: '结束语音输入', exact: true }).click();
  report.checks.push('深浅主题下输入按钮和设置控件保持统一样式');
  const nativeStarted = await page.evaluate(() => window.systemVoiceFixture.opened);
  await page.evaluate(() => window.systemVoiceFixture.enableBrowser());
  await draft.fill('浏览器草稿');
  await microphone.click(); await page.getByText('正在聆听', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.webStarted), 1);
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.opened), nativeStarted);
  await page.evaluate(() => {
    window.systemVoiceFixture.webText('暂定文字', false);
    window.systemVoiceFixture.webText('识别内容', true);
    window.systemVoiceFixture.webText('识别内容', true);
  });
  assert.equal(await draft.inputValue(), '浏览器草稿识别内容');
  await page.getByRole('button', { name: '结束语音输入', exact: true }).click(); await microphone.waitFor();
  await page.evaluate(() => window.systemVoiceFixture.webText('迟到文字', true));
  assert.equal(await draft.inputValue(), '浏览器草稿识别内容');
  report.checks.push('宿主暴露webkit接口则单独使用浏览器识别，最终结果去重、迟到不回填');
  await microphone.click(); await page.getByText('正在聆听', { exact: true }).waitFor();
  await page.evaluate(() => window.systemVoiceFixture.webError('not-allowed'));
  await page.locator('.cg-voice-error-dot').waitFor(); await draft.hover(); await microphone.hover();
  await page.getByRole('tooltip').filter({ hasText: '麦克风不可用，请检查系统权限' }).waitFor();
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.opened), nativeStarted);
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.requests), 0);
  assert.equal(await page.evaluate(() => window.systemVoiceFixture.sent), 0);
  assert.equal(await page.locator('.cg-voice-popover').count(), 0);
  report.checks.push('浏览器权限拒绝精简提示，不改草稿、不双开引擎、不自动上传或发送');
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error);
  if (page && !page.isClosed()) { report.body = await page.locator('body').innerText(); await page.screenshot({ path: path.join(output, 'failure.png') }); }
  throw error;
} finally {
  await browser?.close(); await new Promise(resolve => server ? server.close(resolve) : resolve());
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
console.log('PASS ' + report.checks.length + ' PC system voice browser checks');
