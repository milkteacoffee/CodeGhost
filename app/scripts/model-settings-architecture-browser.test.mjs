import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from '../../app/node_modules/vite/dist/node/index.js';
import { createServer as httpServer } from 'node:http';
import react from '../../app/node_modules/@vitejs/plugin-react/dist/index.js';
import tailwindcss from '../../app/node_modules/@tailwindcss/vite/dist/index.mjs';
import { browserTestEnvironment } from '../../app/scripts/browser-test-environment.mjs';
import { interactionBackendFixture } from '../../app/scripts/interaction-performance-fixture.mjs';
const environment = browserTestEnvironment(new URL('../../app/scripts/model-settings-browser.test.mjs',import.meta.url).href);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_MODEL_ARCHITECTURE_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local/model-architecture-20261203/browser'));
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
  const entry=path.join(environment.appRoot,'.dgb-local/model-architecture-20261203/index.html');await mkdir(path.dirname(entry),{recursive:true});
  await writeFile(entry,'<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/model-settings.browser.tsx"></script></html>');
  const result=await build({root:environment.appRoot,configFile:false,envDir:false,publicDir:false,base:'/',plugins:[tailwindcss(),react()],resolve:{alias:{'@generated/version-history':environment.versionHistory}},build:{write:false,rollupOptions:{input:entry},minify:true,sourcemap:true}});
  await writeFile(path.join(output,'source-maps.json'),JSON.stringify(Object.fromEntries(result.output.filter(item=>item.type==='chunk'&&item.map).map(item=>[item.fileName,item.map]))));
  const files=new Map(result.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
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
  const drawer = () => page.getByRole('dialog').filter({has:page.getByRole('button',{name:'关闭模型设置',exact:true})});
  const edit = async model => { await page.getByRole('button',{name:`编辑 ${model} 的能力`,exact:true}).click();await drawer().waitFor(); };
  const dismiss = async () => { await drawer().getByRole('button',{name:'关闭模型设置',exact:true}).click(); await drawer().waitFor({state:'hidden'}); };
  await page.locator('#model-provider-select').waitFor();
  await check('来源三分类、宽供应商选择、模型列表默认可见、旧表单已移除', async()=>{
    for(const name of ['官方渠道','第三方供应商','本地直连'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),1);
    assert.equal(await page.getByRole('button',{name:'第三方供应商',exact:true}).getAttribute('aria-pressed'),'true');
    assert.ok((await page.locator('#model-provider-select').boundingBox()).width>350);
    await page.getByRole('button',{name:'编辑 fixture-chat 的能力',exact:true}).waitFor();
    assert.equal(await page.getByText('旧独立服务 / 音频转写（高级兼容）',{exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'全局高级设置',exact:true}).getAttribute('aria-expanded'),'false');
  });
  await check('单模型抽屉聚合、上下文预设和自定义输入、自动保存隔离', async()=>{
    await edit('fixture-chat');
    const dialog=drawer();
    assert.equal(await dialog.getByRole('combobox',{name:'配置模型',exact:true}).count(),0);
    assert.equal(await dialog.getByRole('textbox',{name:'端点 ID',exact:true}).inputValue(),'fixture-chat');
    const input=dialog.getByRole('textbox',{name:'fixture-chat 上下文窗口',exact:true});
    assert.ok((await input.boundingBox()).width>100);
    await input.fill('128K');await input.blur();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['fixture-chat']?.contextTokens===128000);
    await dialog.getByRole('button',{name:'fixture-chat 上下文窗口 预设',exact:true}).click();
    await page.getByRole('button',{name:'32K',exact:true}).click();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['fixture-chat']?.contextTokens===32000);
    await input.fill('broken');await input.blur();await dialog.getByRole('alert').filter({hasText:'请输入有效'}).waitFor();
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities['fixture-chat'].contextTokens),32000);
    await input.fill('64K');await input.blur();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['fixture-chat']?.contextTokens===64000);
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('oneapi-fixture-group').modelCapabilities?.['fixture-chat']),undefined);
    for(const theme of ['dark','light']){
      await page.evaluate(theme=>window.__models.dispatch({type:'SET',payload:{themeMode:theme}}),theme);
      await page.waitForTimeout(300);
      const colors=await input.evaluate(el=>({color:getComputedStyle(el).color,background:getComputedStyle(el).backgroundColor,canvas:getComputedStyle(el.closest('.memory-drawer')).backgroundColor}));
      assert.notEqual(colors.color,colors.background);if(theme==='light')assert.match(colors.canvas,/rgb\((2[0-5]\d)/);
      for(const size of [{width:1440,height:960},{width:1280,height:800}]){await page.setViewportSize(size);await page.screenshot({path:path.join(output,`model-drawer-${theme}-${size.width}.png`)});}
    }
    await dismiss();
  });
  await check('默认思考强度按模型保存、DeepSeek 只提供真实档位', async()=>{
    await page.getByRole('button',{name:'官方渠道',exact:true}).click();
    await page.waitForFunction(()=>window.__models.snapshot().mmProvider==='deepseek');
    await edit('deepseek-v4.1-flash');
    await choose('[aria-label="默认思考强度"]','最高');
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('deepseek').modelCapabilities?.['deepseek-v4.1-flash']?.reasoningLevel==='最高');
    await drawer().getByRole('combobox',{name:'默认思考强度',exact:true}).click();
    for(const name of ['低','高','最高'])await page.getByRole('option',{name,exact:true}).waitFor();
    assert.equal(await page.getByRole('option',{name:'中',exact:true}).count(),0);
    await page.keyboard.press('Escape');await dismiss();
    await page.getByRole('button',{name:'第三方供应商',exact:true}).click();
    await choose('#model-provider-select','合成中转站 · 默认分组 · 已连接');
  });
  await check('模型多模态能力与生成协议收拢抽屉、恢复识别不影响其他模型',async()=>{
    await edit('gpt-image-1');
    await drawer().getByRole('checkbox',{name:'画图',exact:true}).waitFor();
    await drawer().getByRole('button',{name:'专用生成模型的协议覆盖（高级，可选）',exact:true}).click();
    await drawer().getByRole('combobox',{name:'生成协议',exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'generation-drawer.png')});
    await dismiss();await edit('native-image-alias');
    assert.equal(await drawer().getByRole('checkbox',{name:'文本',exact:true}).isChecked(),true);
    assert.equal(await drawer().getByRole('checkbox',{name:'画图',exact:true}).isChecked(),true);
    await drawer().getByRole('checkbox',{name:'画图',exact:true}).uncheck();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['native-image-alias']?.outputTypes?.join(',')==='text');
    await drawer().getByRole('button',{name:'恢复自动识别',exact:true}).click();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['native-image-alias']?.outputTypes===undefined);
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities['fixture-chat'].contextTokens),64000);
    await dismiss();
  });
  await check('独立转写连接以模型入口管理，保留端点身份且自动保存', async()=>{
    await choose('#model-provider-select','合成转写连接 · 专用连接');
    await edit('whisper-fixture');
    assert.equal(await drawer().getByRole('combobox',{name:'已保存生成端点',exact:true}).count(),0);
    await drawer().getByRole('textbox',{name:'生成端点名称',exact:true}).fill('合成转写新名称');
    await page.waitForFunction(()=>window.__models.endpoints().some(e=>e.id==='fixture-transcription'&&e.label==='合成转写新名称'));
    assert.equal(await page.evaluate(()=>window.__models.endpoints().find(e=>e.id==='fixture-transcription').providerId),undefined);
    assert.equal(await drawer().getByRole('textbox',{name:'生成端点ID',exact:true}).isEditable(),false);
    const address=drawer().getByRole('textbox',{name:'生成端点地址',exact:true});
    await address.fill('https://');await address.blur();await drawer().locator('.autosave-error').waitFor();
    await address.fill('https://asr.example.test/v1');await address.blur();
    await drawer().locator('.autosave-saved').waitFor();
    await dismiss();
    await choose('#model-provider-select','合成中转站 · 默认分组 · 已连接');
  });
  await check('全局高级设置合并但请求头和计费仍归当前供应商',async()=>{
    await page.getByRole('button',{name:'全局高级设置',exact:true}).click();
    for(const name of ['自定义请求头','计费与倍率','失败计数','连接诊断与自动路由'])await page.getByRole('button',{name,exact:true}).waitFor();
    await page.getByRole('button',{name:'自定义请求头',exact:true}).click();
    await page.getByRole('textbox',{name:'请求头 1 名称',exact:true}).fill('x-fixture-owner');
    await page.getByRole('textbox',{name:'请求头 1 值',exact:true}).fill('oneapi-only');
    await page.getByRole('textbox',{name:'请求头 1 值',exact:true}).blur();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').headers?.['x-fixture-owner']==='oneapi-only');
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('deepseek').headers?.['x-fixture-owner']),undefined);
    await page.screenshot({path:path.join(output,'global-advanced.png')});
  });
  await check('输入模态、工具和预算按模型自动保存，错误草稿不循环重试',async()=>{
    await edit('fixture-chat');
    await choose('[aria-label="fixture-chat 图片输入"]','文本与图片');
    await drawer().getByRole('button',{name:'其他输入与工具能力',exact:true}).click();
    for(const key of ['audioInput','tools','flash'])await choose(`[aria-label="fixture-chat ${key}"]`,'支持');
    await drawer().getByRole('button',{name:'输出与思考预算（可选）',exact:true}).click();
    await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).fill('4096');
    await drawer().getByRole('spinbutton',{name:'Claude 扩展思考预算',exact:true}).fill('1024');
    await drawer().getByRole('spinbutton',{name:'Claude 扩展思考预算',exact:true}).blur();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['fixture-chat']?.thinkingBudgetTokens===1024);
    await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).fill('0');
    await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).blur();
    await drawer().locator('.autosave-error').waitFor();
    const attempts=await page.evaluate(()=>window.__interactionBackend.calls.length);
    await page.waitForTimeout(750);assert.equal(await drawer().locator('.autosave-error').count(),1);
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities['fixture-chat'].maxOutputTokens),4096);
    await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).fill('8192');
    await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).blur();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').modelCapabilities?.['fixture-chat']?.maxOutputTokens===8192);
    await dismiss();
  });
  await check('本地直连复用单模型抽屉、保存后重新加载不覆盖手动能力',async()=>{
    await page.getByRole('button',{name:'本地直连',exact:true}).click();
    await edit('qwen2.5-coder:7b');
    assert.equal(await drawer().getByRole('region',{name:'多模态输出',exact:true}).count(),0);
    const input=drawer().getByRole('textbox',{name:'qwen2.5-coder:7b 上下文窗口',exact:true});
    await input.fill('32K');await input.blur();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('ollama').modelCapabilities?.['qwen2.5-coder:7b']?.contextTokens===32000);
    await choose('[aria-label="qwen2.5-coder:7b 图片输入"]','纯文本');
    await dismiss();
    await page.getByRole('button',{name:'加载并使用 qwen2.5-coder:7b',exact:true}).click();
    await page.waitForFunction(()=>window.__models.snapshot().providerId==='ollama');
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('ollama').modelCapabilities['qwen2.5-coder:7b'].contextTokens),32000);
    assert.equal(await page.evaluate(()=>window.__models.config.getProviderOverride('ollama').modelCapabilities['qwen2.5-coder:7b'].vision),false);
    await page.screenshot({path:path.join(output,'local-models.png')});
  });
  await check('兼容的专用接口、生成模型选择和单模型定价入口仍可编辑',async()=>{
    await page.evaluate(()=>{window.__models.saveEndpoints([...window.__models.endpoints().filter(e=>!e.managedByModel),
      {id:'manual-image',label:'旧图片服务',kind:'image',shape:'openai-images',models:['manual-image-model'],baseUrl:'https://image.example.test/v1',enabled:false,verified:false}]);
      window.__models.showCompatibility('generation');});
    const form=page.locator('#model-compat');
    await choose('[aria-label="生成端点预设"]','OpenAI 图像 · 未验证');
    await choose('[aria-label="已保存生成端点"]','旧图片服务');
    await form.getByRole('textbox',{name:'生成端点名称',exact:true}).fill('旧图片服务更新');
    await form.getByRole('textbox',{name:'生成模型',exact:true}).fill('manual-image-model');
    await form.getByRole('button',{name:'保存生成配置',exact:true}).click();
    await page.waitForFunction(()=>window.__models.endpoints().some(e=>e.label==='旧图片服务更新'));
    await form.getByRole('button',{name:'探测连接',exact:true}).click();
    await form.getByRole('button',{name:'探测连接',exact:true}).waitFor();
    await page.evaluate(()=>window.__models.showCompatibility('output'));
    await choose('#output-model','gpt-image-1 · 画图');
    await form.getByRole('button',{name:'专用生成模型的协议覆盖（高级，可选）',exact:true}).click();
    await form.getByRole('textbox',{name:'生成 Base URL',exact:true}).fill('https://image.example.test/v1');
    await form.getByRole('button',{name:'恢复自动识别',exact:true}).click();
    await page.evaluate(()=>window.__models.showCompatibility('pricing'));
    await form.getByRole('textbox',{name:'模型倍率',exact:true}).fill('2');
    await form.getByRole('button',{name:'保存此模型价格',exact:true}).click();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').pricing?.['fixture-chat']?.multiplier===2);
    await page.evaluate(()=>window.__models.showCompatibility('context'));
    await form.getByRole('button',{name:'兼容上下文 预设',exact:true}).click();
    await page.getByRole('button',{name:'8K',exact:true}).click();
    await page.evaluate(()=>window.__models.showCompatibility(''));
  });
  await check('供应商切换、手动加模型和从模型菜单直达思考抽屉',async()=>{
    await page.getByRole('button',{name:'第三方供应商',exact:true}).click();
    await choose('#model-provider-select','合成中转站 · 第二密钥组 · 已连接');
    await choose('#model-provider-select','合成中转站 · 默认分组 · 已连接');
    await page.locator('#model-base-url').fill('https://relay.example.test/v1');await page.locator('#model-base-url').blur();
    await page.locator('.mm-manual-model > summary').click();
    await page.locator('#custom-model-input').fill('fixture-extra');
    await choose('[aria-label="自定义模型输出类型"]','文本');
    await page.getByRole('button',{name:'添加自定义模型名',exact:true}).click();
    await page.waitForFunction(()=>window.__models.config.getProviderOverride('oneapi-fixture').models.includes('fixture-extra'));
    await page.evaluate(()=>window.__models.dispatch({type:'SET',payload:{modalSettings:false}}));
    await page.evaluate(()=>window.__models.dispatch({type:'SET',payload:{providerId:'oneapi-fixture',mmProvider:'oneapi-fixture',model:'fixture-chat',modalSettings:true,settingsInitialTab:'models',settingsModelFocus:{reasoningModel:'fixture-chat'}}}));
    await drawer().waitFor();await page.waitForFunction(()=>document.activeElement?.id==='capability-reasoning');
    await choose('#capability-reasoning','OpenAI 低 / 中 / 高 / 超高（可关闭）');
    await choose('[aria-label="默认思考强度"]','高');
    await page.waitForFunction(()=>window.__models.snapshot().power==='高');
    await dismiss();
  });

  await check('迁移接口的错误重试、表单切换与删除，以及供应商高级编辑回归',async()=>{
    await choose('#model-provider-select','合成转写新名称 · 专用连接');await edit('whisper-fixture');
    await drawer().getByRole('textbox',{name:'生成端点地址',exact:true}).fill('https://');
    await drawer().locator('.autosave-error').waitFor();
    await drawer().getByRole('button',{name:'重试保存',exact:true}).click();
    await drawer().locator('.autosave-error').waitFor();
    await drawer().getByRole('button',{name:'关闭模型设置',exact:true}).click();
    assert.ok(await drawer().isVisible());
    await drawer().getByRole('textbox',{name:'生成端点地址',exact:true}).fill('https://asr.example.test/v1');
    await drawer().getByRole('textbox',{name:'生成端点地址',exact:true}).blur();
    await dismiss();await choose('#model-provider-select','合成中转站 · 默认分组 · 已连接');
    await page.getByRole('button',{name:'添加供应商',exact:true}).click();
    await choose('#model-provider-select','合成中转站 · 默认分组 · 已连接');
    await page.getByRole('button',{name:/^连接选项/}).click();
    await choose('#model-protocol','OpenAI Responses（/v1/responses）');
    await page.getByRole('button',{name:'移除可用模型 fixture-extra',exact:true}).click();
    await page.getByRole('button',{name:'全局高级设置',exact:true}).click();
    await page.getByRole('button',{name:'计费与倍率',exact:true}).click();
    await page.getByPlaceholder('例如 10',{exact:true}).fill('10');await page.getByPlaceholder('例如 10',{exact:true}).blur();
    await edit('fixture-chat');await drawer().getByRole('button',{name:'输出与思考预算（可选）',exact:true}).click();
    await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).fill('0');
    await drawer().locator('.autosave-error').waitFor();await drawer().getByRole('button',{name:'重试保存',exact:true}).click();
    await drawer().locator('.autosave-error').waitFor();await drawer().getByRole('spinbutton',{name:'单次输出上限',exact:true}).fill('8192');await dismiss();
    await page.evaluate(()=>window.__models.showCompatibility('generation'));
    const form=page.locator('#model-compat');
    await choose('[aria-label="生成端点预设"]','OpenAI 语音 · 未验证');
    await choose('[aria-label="已保存生成端点"]','旧图片服务更新');
    await form.getByRole('textbox',{name:'生成端点ID',exact:true}).fill('manual-image-copy');
    await form.getByRole('textbox',{name:'生成模型',exact:true}).fill('manual-image-model-two');
    await form.getByRole('button',{name:'保存生成配置',exact:true}).click();
    await page.waitForFunction(()=>window.__models.endpoints().some(e=>e.id==='manual-image-copy'));
    await form.getByRole('button',{name:'删除生成配置',exact:true}).click();
    await page.waitForFunction(()=>!window.__models.endpoints().some(e=>e.id==='manual-image-copy'));
    await page.evaluate(()=>window.__models.showCompatibility(''));
  });
  await check('选择模型应用其已保存默认思考强度，不继承其他模型的档位',async()=>{
    await page.evaluate(()=>window.__models.dispatch({type:'SET',payload:{modalSettings:false,power:'低'}}));
    await page.locator('.sel-model').click();
    await page.getByRole('button',{name:'选择供应商：合成中转站',exact:true}).click();
    await page.getByRole('button',{name:'选择模型：fixture-chat',exact:true}).click();
    await page.waitForFunction(()=>window.__models.snapshot().power==='高'&&!window.__models.snapshot().modelPanelOpen);
  });
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
  await writeFile(path.join(output,'coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));
} catch(error) {report.status='failed';report.failure=String(error);console.log('FAILURE',String(error));await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await page?.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;}
finally {await browser?.close();await server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
