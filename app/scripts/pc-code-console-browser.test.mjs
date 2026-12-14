import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {interactionBackendFixture} from './interaction-performance-fixture.mjs';

const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const app=fileURLToPath(new URL('../',import.meta.url));
const out=path.resolve(process.env.CODEGHOST_PC_CODE_EVIDENCE||path.join(app,'../.dgb-local/code-console-20261204/pc-console'));
await mkdir(out,{recursive:true});
const entry=path.join(app,'.dgb-local/code-console-20261204/pc-fixture.html');
await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/pc-code-console.browser.tsx"></script>');
const bundle=await build({root:app,configFile:false,envDir:false,publicDir:false,plugins:[react(),tailwindcss()],
  resolve:{alias:{'@generated/version-history':path.join(app,'src/data/versionHistory.generated.ts')}},
  build:{write:false,target:'es2022',sourcemap:true,rollupOptions:{input:entry}}});
const files=new Map(bundle.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
files.set('icon-codeghost.svg',await readFile(path.join(app,'public/icon-codeghost.svg')));
for(const item of bundle.output.filter(item=>item.fileName.endsWith('.map')))await writeFile(path.join(out,path.basename(item.fileName)),item.source);
const server=createServer((req,res)=>{
  const key=req.url==='/'?[...files.keys()].find(key=>key.endsWith('.html')):req.url.slice(1);
  res.setHeader('Content-Type',key.endsWith('.js')?'application/javascript':key.endsWith('.css')?'text/css':key.endsWith('.svg')?'image/svg+xml':'text/html; charset=utf-8');
  res.end(files.get(key)||'');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
function supplement(){
  const f=window.__interactionBackend,old=window.__TAURI_INTERNALS__.invoke;
  f.catalogFailure=false;f.codeCalls=[];
  const invoke=async(command,args={})=>{
    if(command==='list_configured_providers')return [{id:'openai',has_key:true}];
    if(command==='get_api_key')return 'independent-fixture';
    if(command==='discover_model_catalog'){
      if(f.catalogFailure)throw new Error('合成目录服务失败');
      return [{id:'new-fixture-model',capabilities:{tools:true,contextTokens:32000}}];
    }
    if(command==='lsp_runtime')return {scope:'current-host',servers:[]};
    if(command==='code_workspace'){
      f.codeCalls.push(args);
      return {workspacePath:args.workspacePath,networkRequests:0,vectorAvailable:false,frameworks:['React'],policyRevision:'pc-policy',
        policy:{algorithm:'keyword',deduplicate:true,threshold:0,ignoreRules:'.env'},
        index:{workspace_path:args.workspacePath,files:args.payload.command==='rebuild'?2:0,lines:30,symbols:3,changed_files:0,last_updated_ms:args.payload.command==='rebuild'?1:0,
          languages:[{language:'TypeScript',files:2,symbols:3,support:'exact',heuristic_files:0,limited_files:0}]}};
    }
    return old(command,args);
  };
  window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
}
const report={status:'running',checks:[],errors:[],external:[],scope:'PC真实React/Chrome与隔离合成IPC，未启动桌面原生窗口或模型'};
const browser=await chromium.launch({headless:true,channel:'chrome'});
const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
await context.route('**/*',route=>{
  if(new URL(route.request().url()).origin===origin)return route.continue();
  report.external.push(route.request().url());return route.abort();
});
await context.addInitScript({content:'('+interactionBackendFixture.toString()+')();('+supplement.toString()+')();'});
const page=await context.newPage();page.setDefaultTimeout(10000);
page.on('pageerror',error=>report.errors.push(error.message));
await page.coverage.startJSCoverage({resetOnNavigation:false});
try{
  await page.goto(origin);await page.locator('#chatInput.cg-composer-editor').waitFor();
  await page.locator('#chatInput').fill('PC与插件共用编辑器');await page.locator('#chatInput').press('Shift+Enter');
  assert.match(await page.locator('#chatInput').inputValue(),/PC与插件共用编辑器/);
  await page.evaluate(()=>window.__pcCodeConsole.set({modelPanelOpen:true}));
  await page.getByRole('button',{name:'刷新供应商',exact:true}).click();
  await page.getByRole('button',{name:'刷新模型目录',exact:true}).click();
  await page.getByText('new-fixture-model',{exact:true}).first().waitFor();
  await page.evaluate(()=>{window.__interactionBackend.catalogFailure=true;});
  await page.getByRole('button',{name:'刷新模型目录',exact:true}).click();
  await page.getByText('合成目录服务失败',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__pcCodeConsole.snapshot().model),'fixture-chat');
  report.checks.push('PC共用文本编辑器保留输入/换行；供应商和模型目录可手动刷新，失败保留选型');
  await page.evaluate(()=>window.__pcCodeConsole.set({modelPanelOpen:false,modalSettings:true,settingsInitialTab:'language'}));
  const consolePanel=page.getByLabel('代码智能控制台',{exact:true});
  await consolePanel.getByRole('button',{name:/代码库索引/}).click();
  await consolePanel.getByRole('button',{name:'重建索引',exact:true}).click();
  await consolePanel.getByText('可检索 · 按需同步',{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>window.__interactionBackend.codeCalls.some(call=>call.payload.command==='rebuild'&&call.workspacePath==='D:/fixture/interaction-project')));
  await page.getByRole('button',{name:/语言服务器与 MCP/}).click();
  await page.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();
  await page.getByRole('button',{name:'添加语言服务器',exact:true}).click();
  await page.getByRole('textbox',{name:'语言服务器名称',exact:true}).fill('PC隔离LSP');
  await page.getByRole('button',{name:'删除 PC隔离LSP',exact:true}).click();
  await page.getByRole('button',{name:'管理 MCP 连接器',exact:true}).click();
  await page.getByRole('tab',{name:'技能与连接器',exact:true}).waitFor();
  report.checks.push('PC设置已接共享代码智能和LSP管理，使用原生项目传输');
  await page.getByRole('tab',{name:'外观',exact:true}).click();
  for(const name of ['显示偏好','排版与字体','布局与密度','动效与无障碍'])assert.equal(await page.getByRole('button',{name,exact:true}).getAttribute('aria-expanded'),'false');
  await page.screenshot({path:path.join(out,'pc-settings.png')});
  assert.deepEqual(report.errors,[]);report.checks.push('PC设置外观四组默认收起，界面无页面异常');report.status='passed';
}catch(error){report.status='failed';report.failure=String(error);await page.screenshot({path:path.join(out,'failure.png')});process.exitCode=1;}
finally{
  await writeFile(path.join(out,'coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));
  await browser.close();await new Promise(resolve=>server.close(resolve));
  await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
