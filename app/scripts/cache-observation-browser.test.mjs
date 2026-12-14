import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir,readFile,readdir,writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const app=path.resolve(import.meta.dirname,'..'),root=path.resolve(app,'..');
const output=path.resolve(root,process.env.CODEGHOST_CACHE_EVIDENCE||'.dgb-local/cache-observation-20261211/browser-1');
if(!output.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('证据目录必须位于本仓.dgb-local');
try{if((await readdir(output)).length)throw new Error('证据目录必须为空，保留既有结果');}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const modulePath=process.env.CODEGHOST_BROWSER_MODULE||path.join(root,'.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js');
const {chromium}=createRequire(import.meta.url)(modulePath);
const report={status:'partial',scope:'生产缓存观测组件和合成请求回执，无真实模型请求',checks:[],errors:[]};
const check=async(name,action)=>{await action();report.checks.push(name);console.log('PASS '+name);};
let server,browser,page;
try{
  await build({root:app,configFile:false,envDir:false,publicDir:false,logLevel:'warn',plugins:[tailwindcss(),react()],
    define:{'process.env.NODE_ENV':'"production"'},cacheDir:path.join(output,'vite-cache'),
    build:{outDir:path.join(output,'web'),lib:{entry:path.join(app,'src/__tests__/cache-observation.browser.tsx'),formats:['es'],fileName:'fixture',cssFileName:'fixture'},minify:false}});
  server=createServer(async(req,res)=>{try{
    const name=new URL(req.url,'http://localhost').pathname;
    if(name==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="UTF-8"><div id="app" data-theme="dark"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>');return;}
    if(!/^\/[a-zA-Z0-9._-]+$/.test(name)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',name.endsWith('.css')?'text/css':'text/javascript');res.end(await readFile(path.join(output,'web',name.slice(1))));
  }catch{res.writeHead(404).end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page.on('pageerror',error=>report.errors.push(String(error)));await page.goto(origin,{waitUntil:'load'});
  const panel=page.getByRole('region',{name:'请求级缓存观测'});await panel.waitFor();
  await check('读取率Token加权为18%，覆盖50%，失败与取消不丢失',async()=>{
    const text=await panel.textContent();assert.match(text,/18\.0%/);assert.match(text,/50\.0%/);
    assert.match(text,/4 个请求；可观测 2，未知 1，无效 1/);
  });
  await check('模型与任务分层，未知样本不冒充零命中',async()=>{
    await page.getByText('按供应商、模型与协议 · 3 组',{exact:true}).click();
    await page.getByText('按已记录任务 · 2 组',{exact:true}).click();
    assert.equal(await panel.getByRole('table').count(),2);assert.match(await panel.textContent(),/task-a/);
    assert.match(await panel.textContent(),/fixture \/ three \/ openai/);assert.match(await panel.textContent(),/未知/);
  });
  await check('本地复用与供应商观测同页展示，字符不冒充Token，统计范围明确',async()=>{
    await page.evaluate(()=>window.__cacheFixture.local());
    await page.getByText('本地工具复用 · 1 次工具运行',{exact:true}).click();
    const text=await panel.textContent();assert.match(text,/12,000 个 UTF-16 字符/);assert.match(text,/不受上方账本日期或模型筛选影响/);
    assert.match(text,/18\.0%/);assert.match(text,/50\.0%/);
  });
  await check('CLI报告独立显示，截断不冒充完整且不混入API读取率',async()=>{
    await page.evaluate(()=>window.__cacheFixture.cli());
    await page.getByText('官方CLI缓存观测 · 1 次运行',{exact:true}).click();
    const text=await panel.textContent();assert.match(text,/80\.0%/);assert.match(text,/不能视为完整运行/);assert.match(text,/18\.0%/);
  });
  await check('深浅桌面主题和125%缩放不越界',async()=>{
    for(const [theme,width,height,zoom] of [['dark',1440,960,1],['light',1024,900,1.25]]){
      await page.setViewportSize({width,height});await page.evaluate(({theme,zoom})=>{window.__cacheFixture.theme(theme);document.documentElement.style.zoom=String(zoom);},{theme,zoom});
      const box=await panel.boundingBox();assert.ok(box.width>100&&box.x>=0&&box.x+box.width<=width+1);
      await panel.screenshot({path:path.join(output,theme+'-'+width+'.png')});
    }
  });
  await check('空观测显示未知，不产生0%或90%的假数据',async()=>{
    await page.evaluate(()=>window.__cacheFixture.empty());await page.waitForFunction(()=>document.querySelector('.cache-observations')?.textContent.includes('0 个请求'));
    const text=(await panel.locator(':scope > p').allTextContents()).join('');assert.doesNotMatch(text,/0\.0%|90\.0%/);assert.match(text,/未知/);
  });
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.error=String(error.stack??error);console.error(report.error);process.exitCode=1;}
finally{if(page&&report.status!=='passed')await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await browser?.close();server?.closeAllConnections();server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
