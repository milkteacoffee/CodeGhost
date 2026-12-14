// Real model-center controls and shared Agent; native key/KV/file and SSE are explicit fixtures.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const output=path.resolve(process.env.CODEGHOST_BROWSER_OUTPUT||'../output/economy-routing');mkdirSync(output,{recursive:true});
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const page=await browser.newPage({viewport:{width:1280,height:960}});page.setDefaultTimeout(20000);const errors=[];page.on('pageerror',error=>errors.push(String(error)));
try{
  await page.route(/\/src\/components\/WindowControls\.tsx(?:\?|$)/,route=>route.fulfill({contentType:'text/javascript',body:'export function WindowControls() { return null; }'}));
  await page.goto(process.env.CODEGHOST_PREVIEW_URL||'http://127.0.0.1:1441');await page.locator('#chatInput').waitFor();
  await page.evaluate(async()=>{
    const {createPersistentKvFixture}=await import('/src/__tests__/persistent-kv-fixture.ts');
    const {saveProviderOverride,saveModelRoutingConfig}=await import('/src/api/providerConfig.ts');
    const {saveAgentSettings,getAgentSettings}=await import('/src/api/agentSettings.ts');
    const {hydratePersistentKv,flushPersistentKv}=await import('/src/api/persistentKv.ts');
    const disk=new Map(Object.keys(localStorage).filter(k=>k.startsWith('codeghost.')).map(k=>[k,localStorage.getItem(k)]));
    const invoke=createPersistentKvFixture(async(command,args)=>{
      if(command==='get_api_key')return args.providerId==='qwen'?'explicit-economy-browser-key':'';
      if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
      if(command==='read_file')return {success:true,data:'explicit native read fixture for economic routing'};
      return null;
    },disk);window.__TAURI_INTERNALS__={invoke};window.__TAURI__={core:{invoke}};window.__CODEGHOST_TEST__=true;
    await hydratePersistentKv();
    saveProviderOverride('qwen',{enabled:true,models:['fixture-primary','fixture-cheap'],modelCapabilities:{'fixture-primary':{tools:true,contextTokens:200000},'fixture-cheap':{tools:true,contextTokens:200000}}});
    saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:[],modelOrder:{}});
    saveAgentSettings({...getAgentSettings(),hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,fileReadCacheEnabled:false,readOnlyOutputReuseEnabled:false});
    await flushPersistentKv();
  });
  await page.getByRole('button',{name:'打开模型中心',exact:true}).click();await page.locator('.mm-routing-head').click();
  const setting=page.getByRole('switch',{name:'只读任务经济路由',exact:true});
  assert.equal(await setting.getAttribute('aria-checked'),'false');
  const upgrade=page.getByRole('switch',{name:'经济模型失败后同站升级',exact:true});
  assert.equal(await upgrade.getAttribute('aria-checked'),'false');await upgrade.click();
  await setting.click();await page.getByRole('button',{name:'保存路由策略',exact:true}).click();
  assert.match(await page.locator('body').innerText(),/开启只读经济路由前请选择经济模型/);
  await page.locator('#cheap-model-route').selectOption('qwen::fixture-cheap');await page.getByRole('button',{name:'保存路由策略',exact:true}).click();
  const saved=await page.evaluate(async()=>{const c=(await import('/src/api/providerConfig.ts')).getModelRoutingConfig();await (await import('/src/api/persistentKv.ts')).flushPersistentKv();return c;});
  assert.equal(saved.readOnlyEconomyUpgradeEnabled,true);assert.equal(saved.readOnlyEconomyEnabled,true);assert.deepEqual(saved.cheapModel,{providerId:'qwen',model:'fixture-cheap'});
  assert.match(await page.locator('.mm-routing-card').innerText(),/可能是另一供应商/);assert.match(await page.locator('.mm-routing-card').innerText(),/不保证费用下降/);
  for(const width of [1280,1024]){await page.setViewportSize({width,height:960});await setting.scrollIntoViewIfNeeded();assert.ok(await setting.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));await page.screenshot({path:path.join(output,'routing-'+width+'.png'),fullPage:true});}
  await page.setViewportSize({width:1280,height:960});
  await page.reload();await page.locator('#chatInput').waitFor();
  await page.evaluate(async()=>{const {createPersistentKvFixture}=await import('/src/__tests__/persistent-kv-fixture.ts');const disk=new Map(Object.keys(localStorage).filter(k=>k.startsWith('codeghost.')).map(k=>[k,localStorage.getItem(k)]));const invoke=createPersistentKvFixture(async(c,a)=>c==='get_api_key'&&a.providerId==='qwen'?'explicit-economy-browser-key':c==='read_file'?{success:true,data:'explicit native read fixture'}:null,disk);window.__TAURI_INTERNALS__={invoke};window.__TAURI__={core:{invoke}};window.__CODEGHOST_TEST__=true;await (await import('/src/api/persistentKv.ts')).hydratePersistentKv();});
  await page.getByRole('button',{name:'打开模型中心',exact:true}).click();await page.locator('.mm-routing-head').click();assert.equal(await setting.getAttribute('aria-checked'),'true');assert.equal(await upgrade.getAttribute('aria-checked'),'true');
  const observed=await page.evaluate(async()=>{
    const {runAgent}=await import('/src/api/agent.ts');const originalFetch=window.fetch;let requests=[],events=[];
    window.fetch=async(_url,init)=>{const body=JSON.parse(init.body);requests.push(body);const delta=requests.length===1?{tool_calls:[{index:0,id:'read-fixture',type:'function',function:{name:'read_file',arguments:'{"path":"source.txt"}'}}]}:{content:'明确SSE夹具完成'};return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});};
    try{const result=await runAgent('只读夹具任务',{providerId:'qwen',model:'fixture-primary',apiKey:'explicit-economy-browser-key',workspacePath:'D:/fixture',mode:'fullauto',allowedTools:['read_file'],maxIterations:3,autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,onModelRoute:e=>events.push(e)});return {requests:requests.map(r=>({model:r.model,tools:r.tools.map(t=>t.function.name)})),events,result:{model:result.model,mutated:result.mutated,toolCalls:result.toolCalls}};}finally{window.fetch=originalFetch;}
  });
  assert.equal(observed.requests.length,2);assert.ok(observed.requests.every(r=>r.model==='fixture-cheap'&&r.tools.every(t=>t==='read_file')));assert.equal(observed.result.mutated,false);assert.equal(observed.result.toolCalls,1);assert.equal(observed.events[0].tier,'cheap');
  const upgraded=await page.evaluate(async()=>{
    const {runAgent}=await import('/src/api/agent.ts');const originalFetch=window.fetch;const requests=[],events=[];
    window.fetch=async(_url,init)=>{const body=JSON.parse(init.body);requests.push(body);if(body.model==='fixture-cheap')return new Response('model_not_found',{status:404});return new Response('data: '+JSON.stringify({choices:[{delta:{content:'升级后的夹具回复'}}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});};
    try{const result=await runAgent('只读升级夹具',{providerId:'qwen',model:'fixture-primary',apiKey:'explicit-economy-browser-key',workspacePath:'D:/fixture',mode:'fullauto',allowedTools:['read_file'],maxIterations:2,autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,onModelRoute:e=>events.push(e)});return {models:requests.map(r=>r.model),events,mutated:result.mutated,model:result.model};}finally{window.fetch=originalFetch;}
  });
  assert.deepEqual(upgraded.models,['fixture-cheap','fixture-primary']);assert.equal(upgraded.mutated,false);assert.match(upgraded.events.at(-1).reason,/同站升级/);
  assert.match(await page.locator('.mm-routing-card').innerText(),/不继续故障切换队列/);
  await upgrade.click();await setting.click();await page.getByRole('button',{name:'保存路由策略',exact:true}).click();
  const disabled=await page.evaluate(async()=>{const c=(await import('/src/api/providerConfig.ts')).getModelRoutingConfig();await (await import('/src/api/persistentKv.ts')).flushPersistentKv();return c;});assert.equal(disabled.readOnlyEconomyEnabled,false);assert.equal(disabled.readOnlyEconomyUpgradeEnabled,false);assert.equal(disabled.cheapModel.model,'fixture-cheap');
  assert.deepEqual(errors,[]);
  writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,checks:['default-off','target-required','saved-opt-in','refresh-persisted','cross-provider-disclosure','no-price-claim','1280-layout','1024-layout','real-agent-target','readonly-tools-kept','no-mutation','route-reason','disable-retains-target','upgrade-default-off','upgrade-saved','upgrade-refresh','upgrade-targets','upgrade-reason','upgrade-policy-disclosure','upgrade-disabled'],observed,upgraded,disabled,boundary:'Actual ModalModels/Agent/persistence controls. Native key/KV/file and provider SSE explicit fixtures, no paid-provider/EXE claim.'},null,2));
  console.log('PASS read-only economy browser:20 checks,real model-center switch/persistence/Agent,no mutation');
}finally{await browser.close();writeFileSync(path.join(output,'browser-close.json'),JSON.stringify({acknowledged:true,browserConnected:browser.isConnected()}));}
