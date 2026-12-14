import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const app=fileURLToPath(new URL('../',import.meta.url));
const out=path.resolve(app,'../.dgb-local/pin-checks-20261214/browser');await mkdir(out,{recursive:true});
const entry=path.join(app,'.dgb-local/pin-checks-20261214/index.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" >import {mountLocalToolLibraryFixture} from "/src/__tests__/local-tool-library.browser.tsx";mountLocalToolLibraryFixture(location.hash.slice(1)||undefined)</script>');
const result=await build({root:app,envDir:false,publicDir:false,configFile:false,plugins:[react(),tailwindcss()],
 resolve:{alias:{'decode-named-character-reference':fileURLToPath(import.meta.resolve('decode-named-character-reference')),'@generated/version-history':path.join(app,'src/data/versionHistory.generated.ts')}},
 build:{write:false,sourcemap:true,rollupOptions:{input:entry}}});
const files=new Map(result.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
const html=[...files.keys()].find(name=>name.endsWith('.html'));
const server=createServer((request,response)=>{const name=request.url==='/'?html:request.url.slice(1);
 response.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html;charset=utf-8');response.end(files.get(name)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const report={status:'running',checks:[],errors:[],external:[],scope:'实际 React 和 Chrome，合成本地工具库，不涉及真实文件或模型'};
let browser,context,page;
const check=async(label,fn)=>{await fn();report.checks.push(label);};
try{
 browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 context=await browser.newContext({viewport:{width:1200,height:900}});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(report.external.push(route.request().url()),route.abort()));
 page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));await page.goto(origin);
 const button=name=>page.getByRole('button',{name,exact:true});
 const id='b'.repeat(64);
 page.setDefaultTimeout(7000);
 await check('登记并固定，不保存路径和授权',async()=>{
   await page.getByRole('checkbox',{name:/允许本地读取/}).check();
   await button('选择首版本清单并登记').click();
   await button('固定到命令面板').click();
   await button('取消固定').waitFor();
   const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('codeghost.tool-pins.v1')));
   assert.deepEqual(saved,[{id,name:'库存 CSV 整理',version:1}]);
 });
 await check('重新打开只选择当前版本，不运行、不恢复输入和目录',async()=>{
   await page.evaluate(id=>{location.hash=id;},id);
   await page.reload();
   await page.locator('.local-tool-library-card.selected').waitFor();
   const calls=await page.evaluate(()=>window.localToolLibraryFixture.calls.map(c=>c.command));
   assert.equal(calls.filter(c=>c==='local_tool_library_select').length,1);
   assert.ok(!calls.some(c=>/pick|preflight|run$/.test(c)));
 });
 await check('历史版本不自动选择，可以移除入口', async()=>{
   await page.evaluate(()=>{
     const key='codeghost.local-tool-library.browser-fixture';
     const stored=JSON.parse(localStorage.getItem(key));
     stored.tools[0].active=false;
     localStorage.setItem(key,JSON.stringify(stored));
   });
   await page.reload();
   await button('移除快捷入口').click();
   assert.equal(await page.evaluate(()=>window.localToolLibraryFixture.calls.some(c=>c.command==='local_tool_library_select')),false);
   assert.equal(await page.evaluate(()=>localStorage.getItem('codeghost.tool-pins.v1')),'[]');
 });
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}
finally{await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await context?.close();await browser?.close();await new Promise(resolve=>server.close(resolve));console.log(JSON.stringify(report));}
