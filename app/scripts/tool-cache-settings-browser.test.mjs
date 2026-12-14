// Actual Settings/Agent/cache/store. Native file/KV/credentials and model SSE are explicit boundary fixtures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_BROWSER_OUTPUT || '../output/cache-controls');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
try {
  await page.route(/\/src\/components\/WindowControls\.tsx(?:\?|$)/, route => route.fulfill({ contentType: 'text/javascript', body: 'export function WindowControls() { return null; }' }));
  await page.goto(process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1441');
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  {
    const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
    if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
  }
  await page.getByRole('button', { name: 'Agent 与 Skills', exact: true }).click();
  const setting = page.getByRole('switch', { name: '文件读取缓存', exact: true });
  const panel = page.getByLabel('文件读取缓存设置');
  assert.equal(await setting.getAttribute('aria-checked'), 'true');
  assert.match(await panel.innerText(), /当前进程最近 0 次/);
  await setting.click();
  assert.equal(await setting.getAttribute('aria-checked'), 'false');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.agent-settings.v1')).fileReadCacheEnabled), false);
  await page.reload();
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  {
    const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
    if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
  }
  await page.getByRole('button', { name: 'Agent 与 Skills', exact: true }).click();
  assert.equal(await setting.getAttribute('aria-checked'), 'false');
  assert.match(await panel.innerText(), /当前进程最近 0 次/);
  await setting.click();
  await page.evaluate(async () => {
    const { createPersistentKvFixture } = await import('/src/__tests__/persistent-kv-fixture.ts');
    const { saveProviderOverride, saveModelRoutingConfig } = await import('/src/api/providerConfig.ts');
    const { saveAgentSettings, getAgentSettings } = await import('/src/api/agentSettings.ts');
    const { hydratePersistentKv, flushPersistentKv } = await import('/src/api/persistentKv.ts');
    const disk = new Map(Object.keys(localStorage).filter(key => key.startsWith('codeghost.')).map(key => [key, localStorage.getItem(key)]));
    window.cacheFixtureCounters = { reads: 0, probes: 0, fetches: 0, queries: 0 };
    const invoke = createPersistentKvFixture(async (command, args) => {
      if (command === 'get_api_key') return 'fixture-key';
      if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
      if (command === 'list_dir') { window.cacheFixtureCounters.queries++; return { success: true, data: Array.from({ length: 30 }, (_, i) => ({ name: 'fixture-' + i, path: 'D:/fixture/' + i, is_dir: false, size: 5 })) }; }
      if (command === 'code_intelligence') {
        window.cacheFixtureCounters.queries++;
        if (args.request.operation === 'search_symbols') return { items: Array.from({length:20},(_,i)=>({name:'alpha'+i,precision:'exact',line:i+1,preview:'明确索引边界夹具内容 '.repeat(12)})), total:25, omitted:5, note:'明确语法索引夹具，不是语义证明',
          index: {workspace_path:'D:/fixture',last_updated_ms:window.cacheFixtureCounters.queries,snapshot_revision:1,files:3,scan:{unreadable:0},warnings:['明确扫描边界夹具']} };
        return '明确稳定项目概览宿主夹具；目录职责为推断，依赖不代表已安装；索引边界与省略保留。'.repeat(20);
      }
      if (command === 'read_file') { window.cacheFixtureCounters.reads++; return { success: true, data: '明确本机文件边界夹具正文 '.repeat(600) }; }
      if (command === 'capture_task_snapshot') { window.cacheFixtureCounters.probes++; return { workspaceIdentity: 'D:/fixture|authorized-fixture', files: [{ path: args.paths[0], fingerprint: 'sha256:' + 'a'.repeat(64) }] }; }
      return null;
    }, disk);
    window.__TAURI_INTERNALS__ = { invoke };
    window.__TAURI__ = { core: { invoke } };
    window.__CODEGHOST_TEST__ = true;
    await hydratePersistentKv();
    saveProviderOverride('qwen', { enabled: true, models: ['fixture'], flagshipModel: 'fixture' });
    saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
    saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false });
    await flushPersistentKv();
    const originalFetch = window.fetch.bind(window);
    window.beginCacheFixture = async (pause, tool = 'read_file', batch = false) => {
      const { runAgent } = await import('/src/api/agent.ts');
      const before = { ...window.cacheFixtureCounters };
      let round = 0;
      let outputs = [];
      window.fetch = async (url, init) => {
        if (!String(url).includes('/chat/completions')) return originalFetch(url, init);
        window.cacheFixtureCounters.fetches++; round++;
        if (round === (batch ? 3 : 4)) outputs = JSON.parse(init.body).messages.filter(message=>message.role==='tool').map(message=>message.content);
        if (pause && round === 2) await new Promise(resolve => { window.resumeCacheFixture = resolve; });
        const arguments_ = tool === 'search_symbols' ? {query:'alpha',max_results:20} : tool === 'project_overview' ? { max_depth: 2 } : { path: tool === 'read_file' ? 'source.txt' : '.' };
        const count = batch && round === 2 ? 12 : 1;
        const delta = round <= (batch ? 2 : 3) ? { tool_calls: Array.from({length:count},(_,index)=>({index,id:'read-'+round+'-'+index,type:'function',function:{name:tool,arguments:JSON.stringify(arguments_)}})) } : { content: '明确SSE夹具完成' };
        return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      };
      try {
        const result = await runAgent('三次读取夹具文件', { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key', workspacePath: 'D:/fixture',
          mode: 'fullauto', maxIterations: 5, maxContextTokens: 200000, allowedTools: [tool], scopedProjectRulesEnabled: false, autoVerifyAfterEdits: false });
        window.cacheFixtureResults.push({ reads: window.cacheFixtureCounters.reads - before.reads, probes: window.cacheFixtureCounters.probes - before.probes,
          fetches: window.cacheFixtureCounters.fetches - before.fetches, queries: window.cacheFixtureCounters.queries - before.queries, stats: result.toolCacheStats, outputs });
      } catch (error) { window.cacheFixtureError = String(error); }
      finally { window.fetch = originalFetch; }
    };
    window.cacheFixtureResults = [];
  });
  // Start a real tool loop, wait for one result, then change the actual UI while the next model response is held.
  await page.evaluate(() => { void window.beginCacheFixture(true); });
  await page.waitForFunction(() => typeof window.resumeCacheFixture === 'function');
  await page.waitForFunction(() => document.querySelector('[aria-label="缓存运行统计"]').textContent.includes('进行中 1 次'));
  assert.match(await panel.innerText(), /未命中 1/);
  await setting.click();
  assert.equal(await setting.getAttribute('aria-checked'), 'false');
  await page.evaluate(() => window.resumeCacheFixture());
  await page.waitForFunction(() => window.cacheFixtureResults.length === 1 || window.cacheFixtureError);
  assert.equal(await page.evaluate(() => window.cacheFixtureError), undefined);
  const enabled = await page.evaluate(() => window.cacheFixtureResults[0]);
  assert.equal(enabled.reads, 1); assert.equal(enabled.probes, 4); assert.equal(enabled.fetches, 4); assert.equal(enabled.stats.hits, 2);
  assert.match(await panel.innerText(), /命中 2/);
  assert.match(await panel.innerText(), /运行中缓存 0 项 \/ 0 字节/);
  await page.evaluate(() => { void window.beginCacheFixture(false); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 2 || window.cacheFixtureError);
  const disabled = await page.evaluate(() => window.cacheFixtureResults[1]);
  assert.equal(disabled.reads, 3); assert.equal(disabled.probes, 0); assert.equal(disabled.fetches, 4); assert.equal(disabled.stats.hits, 0); assert.equal(disabled.stats.misses, 0);
  await panel.locator('summary').click();
  assert.match(await panel.innerText(), /运行 1 · 缓存开启 · 已结束/);
  assert.match(await panel.innerText(), /运行 2 · 缓存关闭 · 已结束/);
  assert.match(await panel.innerText(), /不是 Token、费用或延迟节省/);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'settings-results.png'), fullPage: true });
  const freshSwitch = page.getByRole('switch', { name: '只读重复回灌', exact: true });
  assert.equal(await freshSwitch.getAttribute('aria-checked'), 'true');
  await page.evaluate(() => { void window.beginCacheFixture(false, 'list_dir'); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 3 || window.cacheFixtureError);
  const freshOn = await page.evaluate(() => window.cacheFixtureResults[2]);
  assert.equal(freshOn.queries, 3); assert.equal(freshOn.probes, 0); assert.equal(freshOn.stats.freshChecks, 3); assert.equal(freshOn.stats.freshMatches, 2);
  assert.equal(freshOn.stats.hits, 0); assert.match(await panel.innerText(), /实时只读查询 3 · 正文相同 2/);
  await freshSwitch.click();
  assert.equal(await freshSwitch.getAttribute('aria-checked'), 'false');
  await page.evaluate(() => { void window.beginCacheFixture(false, 'list_dir'); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 4 || window.cacheFixtureError);
  const freshOff = await page.evaluate(() => window.cacheFixtureResults[3]);
  assert.equal(freshOff.queries, 3); assert.equal(freshOff.stats.freshChecks, 0); assert.equal(freshOff.stats.freshMatches, 0);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'fresh-query-results.png'), fullPage: true });
  await freshSwitch.click();
  await page.evaluate(() => { void window.beginCacheFixture(false, 'project_overview'); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 5 || window.cacheFixtureError);
  const indexOn = await page.evaluate(() => window.cacheFixtureResults[4]);
  assert.equal(indexOn.queries, 3); assert.equal(indexOn.probes, 0); assert.equal(indexOn.stats.freshChecks, 3); assert.equal(indexOn.stats.freshMatches, 2);
  assert.match(await panel.innerText(), /最新元数据每次完整回灌/);
  assert.match(await panel.innerText(), /search_symbols、search_code、project_overview、call_hierarchy/);
  await freshSwitch.click();
  await page.evaluate(() => { void window.beginCacheFixture(false, 'project_overview'); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 6 || window.cacheFixtureError);
  const indexOff = await page.evaluate(() => window.cacheFixtureResults[5]);
  assert.equal(indexOff.queries, 3); assert.equal(indexOff.stats.freshChecks, 0); assert.equal(indexOff.stats.freshMatches, 0);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'index-query-results.png'), fullPage: true });
  await freshSwitch.click();
  await page.evaluate(() => { void window.beginCacheFixture(false, 'search_symbols'); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 7 || window.cacheFixtureError);
  const bodyOn = await page.evaluate(() => window.cacheFixtureResults[6]);
  assert.equal(bodyOn.queries,3); assert.equal(bodyOn.stats.freshMatches,2); assert.equal(bodyOn.outputs.length,3);
  const wire = bodyOn.outputs.map(output=>JSON.parse(output));
  assert.equal(wire[0].protocol,'codeghost_index_output_v1');
  assert.ok(wire[0].stable_body);assert.equal(wire[1].body_reference,wire[0].body_id);assert.equal(wire[2].body_reference,wire[0].body_id);
  assert.notEqual(wire[1].latest_index.last_updated_ms,wire[0].latest_index.last_updated_ms);
  assert.notEqual(wire[2].latest_index.last_updated_ms,wire[1].latest_index.last_updated_ms);
  assert.deepEqual(wire[2].latest_index.warnings,['明确扫描边界夹具']);assert.equal(wire[0].stable_body.omitted,5);
  await freshSwitch.click();
  await page.evaluate(() => { void window.beginCacheFixture(false, 'search_symbols'); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 8 || window.cacheFixtureError);
  const bodyOff = await page.evaluate(() => window.cacheFixtureResults[7]);
  assert.equal(bodyOff.queries,3);assert.equal(bodyOff.stats.freshChecks,0);assert.equal(bodyOff.stats.references,0);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'index-body-results.png'), fullPage:true });
  await freshSwitch.click();
  await page.evaluate(() => { void window.beginCacheFixture(false,'search_symbols',true); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 9 || window.cacheFixtureError);
  const budgetOn = await page.evaluate(() => window.cacheFixtureResults[8]);
  assert.equal(budgetOn.queries,13);assert.equal(budgetOn.fetches,3);assert.equal(budgetOn.stats.references,12);
  const budgetSource=JSON.parse(budgetOn.outputs[0]);assert.ok(budgetOn.outputs[0].length>2666);
  for(const output of budgetOn.outputs.slice(1)) {const observation=JSON.parse(output);assert.equal(observation.body_reference,budgetSource.body_id);assert.ok(output.length<=2666);assert.deepEqual(observation.latest_index.warnings,['明确扫描边界夹具']);}
  await freshSwitch.click();
  await page.evaluate(() => { void window.beginCacheFixture(false,'search_symbols',true); });
  await page.waitForFunction(() => window.cacheFixtureResults.length === 10 || window.cacheFixtureError);
  const budgetOff = await page.evaluate(() => window.cacheFixtureResults[9]);
  assert.equal(budgetOff.queries,13);assert.equal(budgetOff.fetches,3);assert.equal(budgetOff.stats.references,0);
  assert.ok(budgetOff.outputs.slice(1).every(output=>output.includes('输出已截断')));
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path:path.join(output,'budget-reference-results.png'),fullPage:true });
  // Explicit synthetic telemetry stress exercises bounded-history disclosure without calling any provider.
  await page.evaluate(async () => {
    const { toolCacheRuns } = await import('/src/api/toolCacheRuns.ts');
    const zero = { hits: 0, misses: 0, invalidations: 0, entries: 0, bytes: 0, references: 0, avoidedChars: 0, freshChecks: 0, freshMatches: 0 };
    for (let i = 0; i < 35; i++) toolCacheRuns.begin(false).finish(zero);
  });
  await page.waitForFunction(() => document.querySelector('.file-cache-settings').textContent.includes('较早 13 次运行已移出统计'));
  await page.setViewportSize({ width: 1024, height: 768 });
  assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth));
  assert.ok(await page.locator('.modal-settings').evaluate(element => element.scrollWidth <= element.clientWidth));
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'settings-1024.png'), fullPage: true });
  await page.reload();
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  {
    const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
    if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
  }
  await page.getByRole('button', { name: 'Agent 与 Skills', exact: true }).click();
  assert.equal(await setting.getAttribute('aria-checked'), 'false');
  assert.match(await panel.innerText(), /当前进程最近 0 次/);
  assert.equal(await page.locator('.file-cache-settings li').count(), 0);
  assert.equal(await freshSwitch.getAttribute('aria-checked'), 'false');
  assert.deepEqual(errors, []);
  writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, enabled, disabled, freshOn, freshOff, indexOn, indexOff, bodyOn, bodyOff, budgetOn, budgetOff,
    checks: ['budget-reference-fits', 'batch-latest-metadata-intact', 'batch-off-truncation-explicit', 'structured-body-reference', 'latest-metadata-always-sent', 'structured-switch-off', 'index-overview-live-query', 'index-metadata-boundary-visible', 'index-off-still-queries', 'read-only-ui-persisted', 'fresh-queries-not-skipped', 'separate-query-count', 'fresh-off-still-queries', 'default-on', 'real-ui-toggle', 'refresh-persisted', 'active-loop-fixed-setting', 'next-loop-zero-probe', 'live-stats', 'finished-memory-zero', 'bounded-history-disclosed', '1024-no-overflow', 'reload-stats-clear'],
    pageErrors: errors, boundary: 'Actual Settings component/persistent storage/Agent/cache/telemetry; native file/KV/credentials and provider SSE are explicit fixtures; no real EXE or paid-provider claim.' }, null, 2));
  console.log('Cache settings browser:23 checks passed; real UI/Agent/store; native/provider boundaries explicitly injected.');
} catch (error) {
  writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), pageErrors: errors, body: await page.locator('body').innerText() }, null, 2));
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
  throw error;
} finally {
  await browser.close();
  writeFileSync(path.join(output, 'browser-close.json'), JSON.stringify({ acknowledged: true, browserConnected: browser.isConnected() }));
}
