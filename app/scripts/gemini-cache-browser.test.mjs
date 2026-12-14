import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const app=path.resolve(import.meta.dirname,'..'),root=path.resolve(app,'..');
const output=path.join(root,process.env.CODEGHOST_OBJECT_CACHE_EVIDENCE||'.dgb-local/tool-reference-repair-20261212/objects-browser-1');
assert.ok(output.startsWith(path.join(root,'.dgb-local')+path.sep));
try{assert.equal((await readdir(output)).length,0,'保留旧证据');}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const {chromium}=createRequire(import.meta.url)(process.env.CODEGHOST_BROWSER_MODULE||path.join(root,'.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js'));
const report={status:'partial',scope:'生产缓存管理UI；合成IPC、Google HTTP与确认对话框，不读取实际Key',checks:[],errors:[]};
const check=async(name,fn)=>{await fn();report.checks.push(name);console.log('PASS '+name);};
let browser,server,page;
try{
  await build({root:app,configFile:false,envDir:false,publicDir:false,logLevel:'warn',plugins:[tailwindcss(),react()],define:{'process.env.NODE_ENV':'"production"'},
    build:{outDir:path.join(output,'web'),lib:{entry:path.join(app,'src/__tests__/gemini-cache.browser.tsx'),formats:['es'],fileName:'fixture',cssFileName:'fixture'},minify:false}});
  server=createServer(async(req,res)=>{try{const name=new URL(req.url,'http://localhost').pathname;
    if(name==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="UTF-8"><div id="app" data-theme="dark"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>');return;}
    assert.match(name,/^\/[a-zA-Z0-9._-]+$/);res.setHeader('Content-Type',name.endsWith('.css')?'text/css':'text/javascript');res.end(await readFile(path.join(output,'web',name.slice(1))));
  }catch{res.writeHead(404).end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1440,height:1000}});
  const requests=[];let saved;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());if(url.origin===origin)return route.continue();
    assert.equal(url.origin,'https://generativelanguage.googleapis.com');const body=request.postDataJSON();requests.push({method:request.method(),path:url.pathname,body});
    if(url.pathname.endsWith(':countTokens'))return route.fulfill({json:{totalTokens:2048}});
    if(request.method()==='POST'){saved={name:'cachedContents/fixture',model:body.model,displayName:body.displayName,expireTime:new Date(Date.now()+300000).toISOString(),usageMetadata:{totalTokenCount:2048}};return route.fulfill({json:saved});}
    if(request.method()==='DELETE')return route.fulfill({json:{}});
    return route.fulfill({json:saved});
  });page.on('pageerror',error=>report.errors.push(String(error)));page.on('dialog',dialog=>dialog.accept());
  await page.goto(origin,{waitUntil:'load'});await page.getByRole('button',{name:/Google显式缓存/}).click();
  await check('默认无网络；未核费用及内容不创建',async()=>{
    assert.equal(requests.length,0);assert.equal(await page.getByRole('button',{name:'计算Token并准备创建'}).isDisabled(),true);
    await page.getByLabel('Gemini缓存前缀').fill('synthetic reusable prefix');await page.getByLabel('缓存存储单价').fill('4');await page.getByLabel('缓存写入单价').fill('2');
    await page.getByRole('checkbox').check();
  });
  await check('计算仅countTokens，第二次明确确认才创建且默认不绑定',async()=>{
    await page.getByRole('button',{name:'计算Token并准备创建'}).click();await page.getByRole('button',{name:'确认内容、期限与费用并创建'}).waitFor();
    assert.equal(requests.length,1);assert.ok(requests[0].path.endsWith(':countTokens'));
    await page.getByRole('button',{name:'确认内容、期限与费用并创建'}).click();await page.getByRole('button',{name:'用于后续生成'}).waitFor();
    assert.equal(requests.length,2);assert.equal(requests[1].body.ttl,'300s');
    const stored=await page.evaluate(()=>window.__geminiCacheFixture.stored());assert.ok(!JSON.stringify(stored).includes('synthetic reusable prefix'));
  });
  await check('绑定为单独操作，释放远端并保留费用记录',async()=>{
    await page.getByRole('button',{name:'用于后续生成'}).click();await page.getByRole('button',{name:'停止使用'}).waitFor();assert.equal(requests.length,2);
    await page.getByRole('button',{name:'释放远端缓存'}).click();await page.getByRole('button',{name:'移除已释放的本地记录'}).waitFor();
    assert.equal(requests.length,3);assert.equal(requests[2].method,'DELETE');
    const stored=await page.evaluate(()=>window.__geminiCacheFixture.stored());assert.ok(stored['codeghost.usage-ledger.v1'].includes('cache'));
    await page.screenshot({path:path.join(output,'released.png')});
  });
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.error=String(error.stack??error);process.exitCode=1;console.error(report.error);}
finally{if(page&&report.status!=='passed')await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await browser?.close();server?.closeAllConnections();server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
