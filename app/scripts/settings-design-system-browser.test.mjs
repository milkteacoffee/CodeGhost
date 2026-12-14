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
const output = path.resolve(process.env.CODEGHOST_SETTINGS_DESIGN_EVIDENCE || '.dgb-local/settings-design-system-20261204/design-browser');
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
  const layout = () => page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    const content = document.querySelector('.settings-content');
    return { heading: rect(document.querySelector('.cg-settings-heading')), content: rect(content),
      h1: getComputedStyle(document.querySelector('.cg-settings-heading h1')).fontSize,
      overflow: content.scrollWidth > content.clientWidth + 1,
      buttons: [...content.querySelectorAll('.btn, .cg-button')].filter(el => el.getClientRects().length && !el.matches('.ghost,.cg-button--ghost'))
        .map(el => ({text:el.textContent, ...rect(el), border:getComputedStyle(el).borderTopWidth})),
    };
  });
  await check('新建和自动化使用相同行组件尺寸，顶栏没有费用入口，技能保留设置入口', async () => {
    await page.evaluate(() => window.__models.dispatch({ type:'SET',payload:{modalSettings:false,sidebarCollapsed:false} }));
    const first = page.locator('.sidebar-new-conversation'), second = page.getByRole('button',{name:'自动化',exact:true});
    const a = await first.boundingBox(), b = await second.boundingBox();
    for (const key of ['x','width','height']) assert.ok(Math.abs(a[key]-b[key])<1,key);
    const styles = await first.evaluate(el => { const s=getComputedStyle(el); return [s.paddingLeft,s.fontSize]; });
    assert.deepEqual(styles, await second.evaluate(el => {const s=getComputedStyle(el);return[s.paddingLeft,s.fontSize];}));
    assert.equal(await page.locator('.skills-navigation-entry').count(),0);
    assert.doesNotMatch(await page.locator('.topbar').innerText(),/今日约|次未定价|次用量估算|花费上限/);
    await second.click(); await page.locator('.automation-dashboard').waitFor();
    await first.click(); await page.waitForTimeout(80); assert.equal(await page.locator('.settings-workspace').count(),0);
    await visit('skills'); await page.locator('.skills-card').first().waitFor();
  });
  await check('全部设置页标题与内容使用相同896px边界、48px紧凑行和36px文字按钮，深浅与大字号不溢出', async () => {
    for(const theme of ['dark','light'])for(const width of [1280,1920]) {
      await page.setViewportSize({width,height:1000});
      await page.evaluate(theme=>window.__models.dispatch({type:'SET',payload:{themeMode:theme}}),theme);
      const dimensions=[];
      for(const tab of ['general','appearance','models','usage','skills','agent','search','developer','diagnostics','feedback','about']) {
        await visit(tab); const value=await layout(); dimensions.push(value.content.width);
        assert.ok(value.content.width<=896.1,tab);assert.equal(value.h1,'24px',tab);
        assert.ok(Math.abs(value.heading.x-value.content.x)<1,tab);assert.equal(value.overflow,false,tab);
        for(const button of value.buttons) {assert.ok(button.height>=36,tab+':'+button.text);assert.equal(button.border,'0px');}
        const title = page.locator('.cg-settings-heading');
        const expected = (await title.boundingBox()).x + 24;
        const firstLeft = await page.locator('.settings-content').evaluate(el=>el.getBoundingClientRect().x+parseFloat(getComputedStyle(el).paddingLeft));
        assert.ok(Math.abs(firstLeft-expected)<1,JSON.stringify({tab,firstLeft,expected,value,gutter:await title.evaluate(el=>getComputedStyle(el).paddingLeft)}));
        if(tab==='models') {
          const inner=await page.locator('.settings-models').boundingBox();
          assert.ok(Math.abs(inner.x-firstLeft)<1,'模型内容没有额外缩窄');
          assert.ok(inner.width>value.content.width-70);
          await page.locator('.settings-models input').first().focus();
          await page.locator('.settings-navigation-search input').focus();
        }
        if(width===1920) await page.screenshot({path:path.join(output,`${theme}-${tab}.png`)});
        if(tab==='general') {
          const rows=await page.locator('.settings-content > .settings-disclosure .settings-disclosure-trigger').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().height));
          assert.ok(rows.length>=4);assert.ok(rows.every(height=>Math.abs(height-48)<1));
        }
      }
      assert.ok(Math.max(...dimensions)-Math.min(...dimensions)<1);
    }
    await page.evaluate(()=>window.__models.dispatch({type:'SET',payload:{textSize:'large'}}));
    for(const tab of ['general','models','skills','usage','diagnostics']) {await visit(tab);assert.equal((await layout()).overflow,false);}
    await page.evaluate(()=>window.__models.dispatch({type:'SET',payload:{textSize:'standard'}}));
  });
  await check('今日摘要排除昨日大额，切换趋势范围不改今日；统计解释与导出保持', async () => {
    await page.evaluate(()=>{
      const now=Date.now();
      for(const [days,tokens] of [[0,1000000],[1,9000000]])window.__models.record({providerId:'oneapi-fixture',model:'fixture-chat',probe:false,
        outcome:'success',durationMs:1,usage:{inputTokens:tokens,outputTokens:0,estimated:false}},'development','design-usage',{inputPerMillion:1,outputPerMillion:0},now-days*86400000);
    });
    await visit('usage');
    const metrics=page.locator('.usage-metrics');assert.match(await metrics.innerText(),/今日已花费[\s\S]*¥1.0000/);
    const before=await metrics.innerText();await choose('button[aria-label="统计范围"]','近 30 天');
    const numberStyles=await metrics.locator('strong').evaluateAll(els=>els.map(el=>({align:getComputedStyle(el).alignSelf,x:el.getBoundingClientRect().x,parent:el.parentElement.getBoundingClientRect().x})));
    assert.ok(numberStyles.every(style=>Math.abs(style.x-style.parent)<1),JSON.stringify(numberStyles));
    assert.equal(await metrics.innerText(),before);
    const chart=await page.locator('.usage-provider-trend').boundingBox(), summary=await metrics.boundingBox();assert.ok(summary.y+summary.height<=chart.y);
    await page.getByRole('button',{name:'用量统计说明',exact:true}).focus();
    await page.getByRole('tooltip').filter({hasText:'本地记录'}).waitFor();await page.keyboard.press('Escape');
    await open('统计说明与导出');await page.getByRole('button',{name:'导出 JSON',exact:true}).waitFor();
    await page.locator('.settings-content').evaluate(el=>el.scrollTop=0);
    const style=await page.addStyleTag({content:'#app {filter:grayscale(1)}'});
    await page.screenshot({path:path.join(output,'usage-grayscale.png')});await style.evaluate(el=>el.remove());
  });
  await check('技能详情按需出现并定位，关闭恢复统一列表，无全宽空详情栏', async () => {
    await visit('skills');assert.equal(await page.locator('.skills-detail').isVisible(),false);
    assert.equal(await page.locator('.skills-card-arrow').first().getAttribute('width'),'16');
    await page.locator('.skills-card-open').first().click();await page.locator('.skills-detail').waitFor({state:'visible'});
    const details=await page.locator('.skills-detail').boundingBox();assert.ok(details.y<1000);
    await page.getByRole('button',{name:'关闭能力详情',exact:true}).click();assert.equal(await page.locator('.skills-detail').isVisible(),false);
    await page.locator('.settings-content').evaluate(el=>el.scrollTop=0);
    const style=await page.addStyleTag({content:'#app {filter:grayscale(1)}'});
    await page.screenshot({path:path.join(output,'skills-grayscale.png')});await style.evaluate(el=>el.remove());
  });

  assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
  await writeFile(path.join(output,'coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));
} catch(error) {report.status='failed';report.failure=String(error);console.log('FAILURE',String(error));await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await page?.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;}
finally {await browser?.close();await server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
