import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {buildWebview} from '../../plugins/jetbrains/scripts/build-webview.mjs';
const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const out=path.resolve('../.dgb-local/prompt-preview-20261207/ide-browser');await mkdir(out,{recursive:true});
const web=path.join(out,'web');const buildReport=await buildWebview(web,{sourcemap:true});
const source=await readFile(new URL('./ide-composer-browser.test.mjs',import.meta.url),'utf8');
const backend=source.slice(source.indexOf('function backend()'),source.indexOf('\nconst sample')).trim();
const server=createServer(async(_,response)=>response.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(await readFile(path.join(web,'index.html'))));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const report={status:'running',checks:[],errors:[],external:[]};let browser,context,page;
try{
 browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 context=await browser.newContext({viewport:{width:420,height:900}});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(report.external.push(route.request().url()),route.abort()));
 await context.addInitScript({content:'('+backend+')();'});
 await context.addInitScript(()=>{
  const f=window.__fixture;f.configuration.promptEnhancement={template:'目标：{{prompt}}'};
  f.configuration.providers[0].models.push({id:'enhance-model',routeRevision:'enhancement'});
  const original=window.codeghostPost;
  window.codeghostPost=message=>{
   if(message.payload?.action==='savePromptEnhancement'){
    f.calls.push(message);f.configuration.promptEnhancement=message.payload.promptEnhancement;
    f.events([{type:'reply',id:message.id,data:f.configuration}]);return;
   }
   if(message.payload?.action==='enhancePrompt'){
    f.calls.push(message);f.events([{type:'reply',id:message.id,data:{text:'模型增强后的候选内容',model:f.configuration.promptEnhancement.model}}]);return;
   }
   original(message);
  };
 });
 page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));await page.goto(origin);
 await page.getByRole('textbox',{name:'任务输入框',exact:true}).fill('插件当前输入');
 await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByRole('textbox',{name:'原始提示词',exact:true}).waitFor();
 await page.getByRole('button',{name:'配置',exact:true}).click();
 await page.getByRole('combobox',{name:'提示词增强模型',exact:true}).waitFor();report.checks.push('插件增强配置直达模型页，原输入与上下文保持');
 await page.getByRole('combobox',{name:'提示词增强模型',exact:true}).click();
 await page.getByRole('option',{name:'合成供应商 · enhance-model',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__fixture.configuration.current.model),'fixture-model');
 await page.getByRole('button',{name:'返回对话',exact:true}).click();
 assert.equal(await page.getByRole('textbox',{name:'任务输入框',exact:true}).inputValue(),'插件当前输入');report.checks.push('独立模型写入共享配置，不改变主对话模型或草稿');
 await page.getByRole('button',{name:'增强提示词',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('textarea[aria-label="增强后的提示词"]').value==='模型增强后的候选内容');
 assert((await page.locator('.cg-enhancement-route').innerText()).includes('enhance-model'));
 await page.screenshot({path:path.join(out,'ide-enhancement-420.png')});
 await page.getByRole('button',{name:'使用增强版本',exact:true}).click();
 assert.equal(await page.getByRole('textbox',{name:'任务输入框',exact:true}).inputValue(),'模型增强后的候选内容');
 assert.equal(await page.evaluate(()=>window.__fixture.calls.filter(item=>item.payload?.action==='enhancePrompt').length),1);
 assert.equal(await page.evaluate(()=>window.__fixture.calls.filter(item=>item.type==='send').length),0);report.checks.push('增强调用本地核心单次返回候选，采用不自动发送');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);
 const bytes=buildReport.scriptBytes;report.webviewBytes=bytes;
 assert(bytes<1_300_000,'插件页面不得因增强引入整套模型传输依赖');report.checks.push('窄栏布局与真实Webview体积保持在轻量边界内');report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}
finally{await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await context?.close();await browser?.close();await new Promise(resolve=>server.close(resolve));console.log(JSON.stringify(report));}
