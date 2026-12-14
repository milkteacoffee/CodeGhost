import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const output=path.resolve('../.dgb-local/process-disclosure-20261206/browser');await mkdir(output,{recursive:true});
const files=new Map(),source=await readFile(new URL('./ide-composer-browser.test.mjs',import.meta.url),'utf8');
const backend=source.slice(source.indexOf('function backend()'),source.indexOf('\nconst sample')).trim();
await buildWebview(path.join(output,'ide'),{sourcemap:true});files.set('/ide',await readFile(path.join(output,'ide/index.html')));
const entry=path.resolve('.dgb-local/process-disclosure-20261206/index.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><meta charset="utf-8"><script type="module" src="/src/__tests__/process-disclosure.browser.tsx"></script>');
const bundle=await build({root:process.cwd(),configFile:false,envDir:false,publicDir:false,plugins:[react(),tailwindcss()],resolve:{alias:{'@generated/version-history':path.resolve('src/data/versionHistory.generated.ts')}},
  build:{write:false,sourcemap:true,minify:false,rollupOptions:{input:entry}}});
for(const item of bundle.output){files.set('/'+item.fileName,item.type==='chunk'?item.code:item.source);if(item.fileName.endsWith('.html'))files.set('/pc',item.source);if(item.fileName.endsWith('.map'))await writeFile(path.join(output,path.basename(item.fileName)),item.source);}
files.set('/icon-codeghost.svg',await readFile('public/icon-codeghost.svg'));
const server=createServer((req,res)=>{const key=req.url.split('?')[0];res.setHeader('Content-Type',key.endsWith('.js')?'text/javascript':key.endsWith('.css')?'text/css':key.endsWith('.svg')?'image/svg+xml':'text/html; charset=utf-8');res.end(files.get(key)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const report={status:'running',scope:'实际双端React/CSS与Chrome；模型/原生存储/组件发现均为隔离合成数据',checks:[],layouts:[],errors:[],external:[]};
function pcSupplement(){
  const original=window.__TAURI_INTERNALS__.invoke;
  window.__componentProbe={fail:false};
  window.__TAURI_INTERNALS__.invoke=async(command,args={})=>{
    if(command==='discover_local_components'){
      if(window.__componentProbe.fail)throw Error('合成识别失败');
      return {workspacePath:args.workspacePath,checkedDirectories:1,omittedDirectories:12,warnings:['已忽略 12 个相对、不可读取或项目内目录，不会执行项目中的同名脚本'],components:[
        {id:'node',name:'Node.js',kind:'runtime',command:'node',args:[],extensions:[],source:'bundled'},
        {id:'typescript-language-server',name:'TypeScript / JavaScript',kind:'languageServer',command:'C:/fixture/typescript.cmd',args:['--stdio'],extensions:['.ts'],source:'local'}]};
    }
    return original(command,args);
  };
}
function ideSupplement(){
  const f=window.__fixture,old=window.codeghostPost;
  f.emit=()=>window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));
  window.codeghostPost=message=>{
    old(message);
    if(message.type==='ready')setTimeout(()=>{
      f.snapshot.running=true;f.emit();f.events([{type:'turn',text:'合成任务'},
        {type:'thinking',text:'同一份思考摘要',mode:'replace'},
        {type:'text',text:'<think>同一份思考摘要</think>\n\n暂存进展仅供查看',mode:'replace'},
        {type:'activity',stepId:'read',tool:'read_file',preview:'src/main.ts'},
        {type:'tool',stepId:'read',tool:'read_file',preview:'src/main.ts',summary:'读取完成',success:true},
        {type:'activity',stepId:'command',tool:'exec_command',preview:'node --test'}]);
    },20);
  };
}
let browser;
try{
 browser=await chromium.launch({headless:true,channel:'chrome'});
 for(const host of ['pc','ide']){
  const context=await browser.newContext({viewport:{width:host==='pc'?1440:420,height:940},reducedMotion:'reduce'});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();report.external.push(route.request().url());return route.abort();});
  await context.addInitScript({content:host==='pc'?`(${interactionBackendFixture.toString()})();(${pcSupplement.toString()})();`:`${backend};backend();(${ideSupplement.toString()})();`});
  const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>report.errors.push(String(error)));
  await page.coverage.startJSCoverage({resetOnNavigation:false});await page.goto(origin+'/'+host);
  const frame=page.getByRole('region',{name:'本轮开发过程',exact:true});await frame.waitFor();
  assert.equal(await frame.getAttribute('data-open'),'false');assert.equal(await page.locator('.reasoning-panel').count(),0);
  if(host==='ide')assert.equal(await page.getByText('暂存进展仅供查看',{exact:true}).count(),0);
  await frame.getByRole('button',{name:'查看过程',exact:true}).click();
  assert.equal(await frame.locator('.reasoning-panel').count(),1);
  await frame.locator('.reasoning-panel > summary').click();assert.equal(await frame.locator('.reasoning-content').innerText(),'同一份思考摘要');
  await frame.locator('.reasoning-panel > summary').click();assert.equal(await frame.locator('.development-strip').count(),2);
  if(host==='pc')await page.evaluate(()=>{const f=window.__processDisclosure;f.setThinking('同一份思考摘要，补充验证');f.setActivity({...f.snapshot(),phase:'running',detail:'正在执行命令'});});
  else await page.evaluate(()=>window.__fixture.events([{type:'thinking',text:'同一份思考摘要，补充验证',mode:'replace'}]));
  assert.equal(await frame.getAttribute('data-open'),'true');
  await frame.locator('.development-strip').last().locator('summary').click();
  await frame.getByText('node --test',{exact:true}).last().waitFor();
  for(const width of host==='pc'?[1024,1440]:[300,360,420,500,900]){
    await page.setViewportSize({width,height:940});const layout=await frame.evaluate(node=>({overflow:document.documentElement.scrollWidth>innerWidth,headingHeight:node.querySelector('.development-record-pill').getBoundingClientRect().height,
      rowHeight:node.querySelector('.development-strip-main').getBoundingClientRect().height}));
    assert.equal(layout.overflow,false,JSON.stringify({host,width,layout}));report.layouts.push({host,width,...layout});
  }
  await page.setViewportSize({width:host==='pc'?1440:420,height:940});
  const logo=page.locator('.assistant-turn-heading img');
  await logo.waitFor();assert.equal(await logo.evaluate(node=>node.complete&&node.naturalWidth>0),true);
  assert.equal(await frame.locator('.development-record-pill').evaluate(node=>getComputedStyle(node).borderRadius),'999px');
  await page.screenshot({path:path.join(output,host+'-expanded.png')});
  if(host==='pc')await page.evaluate(()=>{const f=window.__processDisclosure;f.setActivity({...f.snapshot(),entries:f.snapshot().entries.map(item=>({...item,status:'completed',finishedAt:Date.now()}))});});
  else await page.evaluate(()=>window.__fixture.events([{type:'tool',stepId:'command',tool:'exec_command',success:true,summary:'验证通过'}]));
  await page.waitForFunction(()=>document.querySelectorAll('.development-strip details[open]').length===0);
  assert.equal(await frame.getAttribute('data-open'),'true');
  if(host==='pc')await page.evaluate(()=>{const f=window.__processDisclosure;f.setActivity({...f.snapshot(),phase:'done',ended:true,finishedAt:Date.now(),completedTools:2});});
  else await page.evaluate(()=>{const f=window.__fixture;f.events([{type:'result',success:true,text:'<think>同一份思考摘要</think>\n\n# 完整结论\n\n```ts\nconst ghost = "AI";\n```\n\n结论完整展示。'}]);f.snapshot.running=false;f.emit();});
  await page.waitForFunction(()=>document.querySelector('.development-activity')?.dataset.open==='false');
  await page.getByText('结论完整展示。',{exact:true}).waitFor();assert.equal(await page.locator('.reasoning-panel').count(),0);
  assert.equal(await page.locator('.response-code-block').count(),1);await page.screenshot({path:path.join(output,host+'-collapsed.png')});
  await page.getByRole('button',{name:'查看过程',exact:true}).click();assert.equal(await frame.locator('.reasoning-panel').count(),1);
  await frame.getByRole('button',{name:'收起过程',exact:true}).last().click();
  if(host==='pc')await page.getByRole('button',{name:'切换测试主题'}).click();
  else await page.evaluate(()=>{const f=window.__fixture;f.snapshot.ideDark=false;f.snapshot.settings.theme='light';f.emit();});
  await page.screenshot({path:path.join(output,host+'-collapsed-light.png')});
  await page.getByRole('button',{name:'查看过程',exact:true}).click();
  await page.screenshot({path:path.join(output,host+'-expanded-light.png')});
  await frame.getByRole('button',{name:'收起过程',exact:true}).last().click();
  report.checks.push(host+' 共享过程默认收起、唯一思考、工具详情、结束收起与完整Markdown正文');
  if(host==='pc'){
    await page.getByRole('button',{name:'budget',exact:true}).click();
    assert.equal(await page.locator('.usage-budget > .usage-budget-status').count(),0);
    const status=page.locator('.usage-budget-status').first();assert.equal(await status.isVisible(),false);
    await page.locator('.usage-budget .settings-disclosure-trigger').first().click();await status.waitFor();assert.match(await status.innerText(),/3 次没有价格/);
    await page.locator('.usage-budget .settings-disclosure-trigger').first().click();assert.equal(await status.isVisible(),false);
    await page.screenshot({path:path.join(output,'pc-budget.png')});report.checks.push('预算普通与未定价详情均在折叠内，展开可查且收起不残留');
    await page.getByRole('button',{name:'process',exact:true}).click();
    await page.evaluate(()=>window.__processDisclosure.setBudget({daily:0}));
    await page.getByRole('status').filter({hasText:'花费上限已暂停新请求'}).waitFor();
    assert.equal(await page.locator('.usage-budget-status').first().isVisible(),false);
    await page.locator('.usage-budget .settings-disclosure-trigger').first().click();
    await page.locator('.usage-budget-status .is-blocked').first().waitFor();
    report.checks.push('预算暂停保留简短可见反馈，金额与原因仍可按需展开');
    await page.getByRole('button',{name:'components',exact:true}).click();const local=page.getByRole('region',{name:'本机组件自动配置',exact:true});
    await page.waitForFunction(()=>document.querySelector('button[aria-label="重新识别本机组件"]')?.disabled===false);
    const warning=page.getByText('已忽略 12 个相对、不可读取或项目内目录，不会执行项目中的同名脚本',{exact:true});
    assert.equal(await warning.isVisible(),false);await local.locator('.settings-disclosure-trigger').first().click();assert.equal(await warning.isVisible(),false);
    await page.getByRole('button',{name:/识别范围与忽略项/}).click();await warning.waitFor();
    await page.getByRole('button',{name:/识别范围与忽略项/}).click();await local.locator('.settings-disclosure-trigger').first().click();
    await page.screenshot({path:path.join(output,'pc-components-light.png')});
    await page.evaluate(()=>{window.__componentProbe.fail=true;});await page.getByRole('button',{name:'重新识别本机组件',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'本机组件识别失败，展开'}).waitFor();report.checks.push('组件范围提示归入默认折叠，刷新可达，真实识别失败保留简短可见反馈');
  }
  await writeFile(path.join(output,host+'-coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));await context.close();
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=String(error);process.exitCode=1;}
finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
