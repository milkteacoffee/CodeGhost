import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from '../node_modules/vite/dist/node/index.js';
import { createServer as httpServer } from 'node:http';
import react from '../node_modules/@vitejs/plugin-react/dist/index.js';
import tailwindcss from '../node_modules/@tailwindcss/vite/dist/index.mjs';
import { browserTestEnvironment } from '../scripts/browser-test-environment.mjs';
import { interactionBackendFixture } from '../scripts/interaction-performance-fixture.mjs';
const environment = browserTestEnvironment(new URL('../scripts/model-settings-browser.test.mjs',import.meta.url).href);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_SETTINGS_FOUNDATION_EVIDENCE || '.dgb-local/global-ui-20261203/browser');
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell、设置与模型组件；合成目录、凭据、持久化和计费回执；不访问真实模型或个人配置', checks: [], errors: [], external: [] };
const relayOnly = process.argv.includes('--relay-controls-only');
let server, browser, context, page;
const check = async (name, run) => { console.log('CHECK',name);await run(); report.checks.push(name);console.log('PASS',name); };
const choose = async (id, name) => {
  const trigger = page.locator(id); await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await trigger.click();
  const option = page.getByRole('option', { name, exact: true }); await option.waitFor({ state: 'visible' });
  const bounds = await option.boundingBox(); assert.ok(bounds); await option.click();
};
try {
  const entry=path.join(environment.appRoot,'.dgb-local/global-ui-20261203/index.html');await mkdir(path.dirname(entry),{recursive:true});
  await writeFile(entry,'<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/model-settings.browser.tsx"></script></html>');
  const result=await build({root:environment.appRoot,configFile:false,envDir:false,publicDir:false,base:'/',plugins:[tailwindcss(),react()],resolve:{alias:{'@generated/version-history':environment.versionHistory}},build:{write:false,rollupOptions:{input:entry},minify:true,sourcemap:true}});
  const files=new Map(result.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
  for(const file of result.output.filter(item=>item.fileName.endsWith('.map'))){await writeFile(path.join(output,path.basename(file.fileName)),file.source);}
  for (const file of await readdir(path.join(environment.appRoot,'public'),{recursive:true,withFileTypes:true})) {if(file.isFile()){const full=path.join(file.parentPath||file.path,file.name);files.set(path.relative(path.join(environment.appRoot,'public'),full).replaceAll('\\','/'),await readFile(full));}}
  server=httpServer((request,response)=>{const file=decodeURIComponent(request.url.split('?')[0]).replace(/^\//,'');const key=file==='model-settings-preview'?Array.from(files.keys()).find(name=>name.endsWith('.html')):file;response.setHeader('Content-Type',key?.endsWith('.js')?'application/javascript':key?.endsWith('.css')?'text/css':key?.endsWith('.svg')?'image/svg+xml':key?.endsWith('.png')?'image/png':'text/html');response.end(files.get(key)||'');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  console.log('BUILD DONE');
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  if (relayOnly) await context.addInitScript(() => {
    window.__CODEGHOST_TEST__ = true;
    window.__relayRequests = [];
    const fetch = window.fetch;
    window.fetch = async (url, options) => {
      if (url !== 'https://relay.example.test/v1/chat/completions') return fetch(url, options);
      window.__relayRequests.push(JSON.parse(options.body));
      return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    };
  });
  await context.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__catalogWire = { mode: 'success', calls: [], resolve: null, reject: null };
    window.__modelCredentials = new Map([['oneapi-fixture', 'synthetic-model-key'], ['oneapi-fixture-group', 'synthetic-group-key']]);
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'plugin:event|emit_to' && args.target?.kind === 'AnyLabel'
        && args.target.label === 'companion' && args.event === 'companion:state') {
        const allowed = ['name', 'phase', 'motion', 'theme', 'character', 'accessory', 'growth', 'reaction'];
        if (!args.payload || Object.keys(args.payload).some(key => !allowed.includes(key))) throw Error('精灵夹具拒绝非显示数据');
        return null;
      }
      if (command === 'get_local_model_environment') return {availableMemoryBytes:16000000000,logicalProcessors:8,dedicatedVideoMemoryBytes:null,unifiedMemory:false,modelDiskAvailableBytes:100000000000};
      if (command === 'http_provider_stream') {
        if(!args.request.url.startsWith('http://127.0.0.1:11434/'))throw Error('仅允许合成本地Ollama');
        const data=args.request.url.endsWith('/api/tags')?{models:[{name:'qwen2.5-coder:7b',size:4700000000,details:{parameter_size:'7B'}}]}
          :args.request.url.endsWith('/api/show')?{details:{},capabilities:['completion','tools','vision']}:{done:true};
        args.onChunk.onmessage({kind:'headers',status:200,headers:[['content-type','application/json']]});
        args.onChunk.onmessage({kind:'data',bytes:[...new TextEncoder().encode(JSON.stringify(data))]});return null;
      }
      if (command === 'get_api_key') return window.__modelCredentials.get(args.providerId) ?? '';
      if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: window.__modelCredentials.has(id) }));
      if (command === 'set_api_key') { if (!String(args.apiKey).startsWith('synthetic-')) throw Error('禁止非合成密钥'); window.__modelCredentials.set(args.providerId, args.apiKey); return null; }
      if (command === 'model_trace_policy') return { mode: 'off', retentionDays: 30 };
      if (command === 'model_trace_status') return {
        mode: 'off', retentionDays: 30, directory: 'D:/fixture/model-trace',
        fileCount: 0, totalBytes: 0, maxTotalBytes: 128 * 1024 * 1024, maxFiles: 4000,
      };
      if (command === 'history_request') return window.__factFixture(args);
      if (command === 'discover_model_catalog') {
        if (!String(args.apiKey).startsWith('synthetic-') || !/^https?:\/\/(?:relay|next)\.example\.test\/v1$/.test(args.baseUrl)) throw Error('禁止非合成目录');
        const wire = window.__catalogWire; wire.calls.push({ ...args });
        if (wire.mode === 'pending') return new Promise((resolve, reject) => { wire.resolve = resolve; wire.reject = reject; });
        if (wire.mode === 'failure') throw Error('CATALOG_HTTP_401: ' + args.apiKey);
        if (wire.mode === 'empty') return [];
        return [{ id: 'fixture-chat', capabilities: { outputType: 'text', vision: true } },
        { id: 'gpt-image-1', capabilities: { outputType: 'image' } }, { id: 'video-alias', capabilities: { outputType: 'video' } }, { id: 'voice-alias', capabilities: { outputType: 'audio-speech' } },
        { id: 'native-image-alias', capabilities: { outputTypes: ['text', 'image'], tools: true } }];
      }
      return invoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  });
  console.log('BROWSER CREATED');
  page = await context.newPage(); page.on('pageerror', error => {report.errors.push(String(error));console.log('PAGE ERROR',String(error));});
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await context.addInitScript(() => {
    const facts = [];
    window.__factFixture = args => {
      const data = args.args || args;
      if (args.operation === 'facts_list' || args.operation === 'facts_active') return {items: args.operation === 'facts_list' ? facts.map(record=>({id:record.id,latest:record,active:record.state==='active'?record:null})) : facts.filter(record=>record.state==='active'),total:facts.length,snapshot:'fixture-facts'};
      if (args.operation === 'facts_versions') return {items:facts.filter(record=>record.id===data.id),nextBeforeVersion:null};
      if (args.operation === 'facts_commit') { const record={...data,version:(data.expectedVersion||0)+1,createdAt:'2026-12-03',verified:false};facts.splice(0,facts.length,record);return record; }
      throw Error('unexpected history fixture: '+args.operation);
    };
  });
  console.log('PAGE GOTO');
  await page.goto(origin + '/model-settings-preview'); await page.waitForFunction(() => Boolean(window.__models));



  await page.evaluate(() => {
    window.__models.config.saveProviderOverride('deepseek', {models:['deepseek-v4.1-flash'], flagshipModel:'deepseek-v4.1-flash',
      enabled:true, protocol:'openai'});
    window.__modelCredentials.set('deepseek','synthetic-deepseek-key');
    window.__models.saveEndpoints([{id:'fixture-transcription',label:'合成转写连接',
      kind:'audio-transcription',shape:'openai-transcription',baseUrl:'https://asr.example.test/v1',models:['whisper-fixture'],enabled:false,verified:false}]);
    window.__models.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'models'}});
  });
  const visit = async tab => {
    await page.evaluate(tab => window.__models.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:tab}}),tab);
    await page.waitForTimeout(180);
  };
  const open = async name => {
    const trigger=page.getByRole('button',{name,exact:true});
    if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
    return trigger;
  };
  await check('普通与项目会话图标保持14px，分组路径使用共享提示',async()=>{
    await page.evaluate(()=>{ const state=window.__models.snapshot(); const ordinary=state.sessions.work[0];
      window.__models.dispatch({type:'SET',payload:{modalSettings:false,sidebarCollapsed:false,sessions:{...state.sessions,work:[ordinary,{...ordinary,id:'project-visual',title:'项目对话',workspaceKind:'project',workspacePath:'D:/fixture/project'}]}}});
    });
    await page.locator('.session-list-icon').first().waitFor();
    assert.equal(await page.locator('.session-list-icon.lucide-message-square').count(),1);
    assert.equal(await page.locator('.session-list-icon.lucide-folder').count(),1);
    assert.equal(await page.locator('.session-group-title svg[width="14"]').count(),2);
    await page.getByRole('button',{name:'重命名会话：合成历史会话',exact:true}).click();
    await page.getByRole('button',{name:'取消重命名',exact:true}).click();
    await page.screenshot({path:path.join(output,'sidebar.png')});
  });
  await check('供应商下拉选项和当前值均有离线Logo，胶囊支持首尾与方向键',async()=>{
    await visit('models');await page.getByRole('button',{name:'官方渠道',exact:true}).click();
    const select=page.locator('#model-provider-select');await select.click();
    assert.equal(await page.getByRole('option').locator('.provider-brand-icon svg').count(),14);
    await page.getByRole('option',{name:'OpenAI',exact:false}).click();
    assert.equal(await select.locator('[data-provider-brand="openai"] svg').count(),1);
    const official=page.getByRole('button',{name:'官方渠道',exact:true});await official.focus();await page.keyboard.press('ArrowRight');
    await page.waitForFunction(()=>document.activeElement?.textContent?.includes('第三方供应商'));
    await page.keyboard.press('Home');await page.waitForFunction(()=>document.activeElement?.textContent?.includes('官方渠道'));
    await page.keyboard.press('End');await page.waitForFunction(()=>document.activeElement?.textContent?.includes('本地直连'));
    await page.keyboard.press('ArrowLeft');await page.waitForFunction(()=>document.activeElement?.textContent?.includes('第三方供应商'));
    await page.screenshot({path:path.join(output,'models.png')});
  });
  await check('常规折叠默认关闭、同高、开关32×16且自动保存后重开保留',async()=>{
    await visit('general');
    for(const label of ['日常偏好','提醒与本机偏好','浏览器与文件位置']){
      const button=page.getByRole('button',{name:label,exact:true});assert.equal(await button.getAttribute('aria-expanded'),'false');
      assert.equal(Math.round((await button.boundingBox()).height),48);
    }
    const daily=await open('日常偏好');const toggle=page.getByRole('switch',{name:'修改后自动验证',exact:true});
    assert.deepEqual(await toggle.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height})),{width:32,height:16});
    const before=await toggle.getAttribute('aria-checked');await toggle.click();await daily.click();await daily.click();
    assert.notEqual(await toggle.getAttribute('aria-checked'),before);await toggle.click();
    await daily.click();await page.screenshot({path:path.join(output,'general.png')});
  });
  await check('今日摘要在趋势之前、帮助可键盘打开且底部统一折叠',async()=>{
    await page.evaluate(()=>{for(let day=0;day<3;day++)window.__models.record({providerId:'oneapi-fixture',model:'fixture-chat',
      probe:false,outcome:'success',durationMs:10,usage:{inputTokens:2000,outputTokens:400,estimated:true}},'development','usage-foundation',
      {inputPerMillion:2,outputPerMillion:6},Date.now()-day*86400000);});
    await visit('usage');
    const chart=await page.locator('.usage-provider-trend').boundingBox();const metrics=await page.locator('.usage-metrics').boundingBox();
    assert.ok(metrics.y<chart.y);assert.ok(metrics.height<140);
    assert.ok(await page.getByText('今日已花费',{exact:true}).count());
    await page.getByRole('button',{name:'趋势前一天',exact:true}).click();
    await page.getByRole('button',{name:'趋势后一天',exact:true}).click();
    const help=page.getByRole('button',{name:'用量统计说明',exact:true});await help.focus();
    const tip=page.getByRole('tooltip').filter({hasText:'本地记录'});await tip.waitFor();
    assert.equal(await help.getAttribute('title'),null);await page.keyboard.press('Escape');await tip.waitFor({state:'hidden'});
    const details=page.getByRole('button',{name:'统计说明与导出',exact:true});assert.equal(await details.getAttribute('aria-expanded'),'false');
    await details.click();await page.getByRole('button',{name:'导出 JSON',exact:true}).waitFor();await details.click();
    await page.locator('.settings-content').evaluate(el=>el.scrollTop=0);await page.screenshot({path:path.join(output,'usage.png')});
  });
  await check('技能列表紧凑、语义图标分色、搜索与胶囊同一工具栏、设置默认折叠',async()=>{
    await visit('skills');
    await page.locator('.skills-card').first().waitFor();
    const padding=await page.locator('.skills-card').first().evaluate(el=>({x:getComputedStyle(el).paddingLeft,y:getComputedStyle(el).paddingTop,border:getComputedStyle(el).borderTopWidth}));
    assert.deepEqual(padding,{x:'16px',y:'6px',border:'0px'});
    assert.ok(await page.locator('.skills-catalog-tools .cg-segments').count());
    assert.equal(await page.getByRole('button',{name:'技能偏好',exact:false}).getAttribute('aria-expanded'),'false');
    await page.getByRole('button',{name:'技能偏好',exact:false}).click();
    const toggle=page.getByRole('switch',{name:'启用 Skills',exact:true});assert.equal((await toggle.boundingBox()).width,32);
    await page.getByRole('button',{name:'技能偏好',exact:false}).click();
    const search=page.getByRole('searchbox',{name:'搜索技能与服务',exact:true});await search.fill('no-match-foundation');
    await page.getByText('没有匹配的技能或服务',{exact:true}).waitFor();await search.fill('');
    await page.locator('.skills-card-open').first().click();await page.getByRole('button',{name:'关闭能力详情',exact:true}).focus();
    await page.getByRole('tooltip').filter({hasText:'关闭能力详情'}).waitFor();await page.keyboard.press('Escape');
    await page.screenshot({path:path.join(output,'skills.png')});
    await page.getByRole('button',{name:'关闭能力详情',exact:true}).click();
    await page.locator('.skills-detail-empty').waitFor({state:'hidden'});
  });
  await check('记忆列表使用8px统一行间距，按范围切换仍能管理项目记忆',async()=>{
    await page.evaluate(()=>window.__models.dispatch({type:'SET',payload:{workspacePath:'D:/fixture/project'}}));
    await visit('agent');await page.getByRole('button',{name:'当前项目记忆',exact:true}).click();
    const history=page.getByRole('button',{name:'项目事实与历史',exact:true});const helper=page.getByRole('button',{name:'记忆辅助与迁移',exact:true});
    const a=await history.boundingBox();const b=await helper.boundingBox();assert.ok(Math.abs(b.y-a.y-a.height-8)<2);
    await history.click();await helper.click();await helper.click();await history.click();
    await page.screenshot({path:path.join(output,'memory.png')});
  });
  await check('恢复与诊断折叠默认关闭、头部动作常驻并保留沙箱与恢复内容',async()=>{
    await visit('diagnostics');
    for(const name of ['恢复与回退','诊断与沙箱'])assert.equal(await page.getByRole('button',{name,exact:true}).getAttribute('aria-expanded'),'false');
    await page.getByRole('button',{name:'创建恢复点',exact:true}).waitFor();await page.getByRole('button',{name:'运行诊断',exact:true}).waitFor();
    await open('恢复与回退');await page.getByRole('button',{name:'保存、更新与界面修复',exact:true}).waitFor();
    await open('诊断与沙箱');await page.getByRole('button',{name:'受控模式命令沙箱',exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'diagnostics.png')});
  });
  await check('所有设置页深浅主题与桌面缩放无横向溢出，同类胶囊采用相同底色',async()=>{
    for(const theme of ['dark','light'])for(const width of [1280,1600]){
      await page.setViewportSize({width,height:900});
      await page.evaluate(theme=>window.__models.dispatch({type:'SET',payload:{themeMode:theme}}),theme);
      for(const tab of ['general','models','usage','skills','agent','diagnostics','appearance','search','developer','about']){
        await visit(tab);
        assert.equal(await page.locator('.settings-content').evaluate(el=>el.scrollWidth>el.clientWidth+1),false,theme+':'+width+':'+tab);
      }
      await visit('general');await page.screenshot({path:path.join(output,`${theme}-${width}.png`)});
    }
  });
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
  await writeFile(path.join(output,'coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));
} catch(error) {report.status='failed';report.failure=String(error);console.log('FAILURE',String(error));await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await page?.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;}
finally {await browser?.close();await server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
