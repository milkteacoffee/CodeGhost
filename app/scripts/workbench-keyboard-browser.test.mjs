import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const app = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(process.env.CODEGHOST_KEYBOARD_EVIDENCE || path.join(app, '../.dgb-local/workbench-polish-20261205/keyboard')); await mkdir(out, { recursive: true });
const entry = path.join(app, '.dgb-local/workbench-keyboard/index.html'); await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/workbench-keyboard.browser.tsx"></script>');
const result = await build({ root: app, envDir: false, publicDir: false, configFile: false, plugins: [react()],
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, sourcemap: true, rollupOptions: { input: entry } } });
const files = new Map(result.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
for (const item of result.output.filter(item => item.fileName.endsWith('.map'))) await writeFile(path.join(out, path.basename(item.fileName)), item.source);
const server = createServer((request, response) => { const name = request.url === '/mini/' ? [...files.keys()].find(key => key.endsWith('.html')) : request.url.replace(/^\/(?:mini\/)?/, '');
  response.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8'); response.end(files.get(name) || ''); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ channel: 'chrome', headless: true }); const page = await browser.newPage(); page.setDefaultTimeout(15000);
await page.coverage.startJSCoverage({ resetOnNavigation: false });
const report = { status: 'running', checks: [] };
try {
  await page.goto('http://127.0.0.1:' + server.address().port + '/mini/', { timeout: 60000 });
  await page.getByRole('button', { name: /^执行方式：/ }).press('Enter');
  await page.getByRole('menuitemradio', { name: /边做边问我/ }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '执行方式：边做边问我', exact: true }).waitFor(); report.checks.push('执行菜单Enter键选择');
  await page.getByRole('button', { name: '右键目标', exact: true }).click({ button: 'right' });
  const input = page.getByLabel('菜单中的文本'); await input.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.type('test'); assert.equal(await input.inputValue(), 'test');
  await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); report.checks.push('右键菜单不拦截输入框方向键');
  await page.getByRole('button', { name: '切换读取失败', exact: true }).click(); await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.getByText('增强失败，原输入已保留', { exact: true }).waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换读取失败', exact: true }).click(); await page.getByRole('button', { name: '切换保存失败', exact: true }).click();
  await page.getByRole('button', { name: '增强提示词', exact: true }).click(); await page.getByRole('button', { name: '配置', exact: true }).click();
  await page.getByRole('button', { name: '自定义增强模板', exact: true }).click();
  await page.getByLabel('提示词增强模板').fill('规则：{{prompt}}'); await page.getByRole('button', { name: '保存模板', exact: true }).click();
  await page.getByText('增强配置未保存', { exact: true }).waitFor(); await page.getByRole('button', { name: '返回输入', exact: true }).click();
  await page.getByLabel('原始需求').fill(''); await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.getByText('先输入需要增强的需求', { exact: true }).waitFor(); report.checks.push('非Error配置失败与空输入提示');
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; }
await writeFile(path.join(out, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
void browser.close(); server.closeAllConnections(); server.close(); process.exit(report.status === 'passed' ? 0 : 1);
