import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const app=path.resolve(process.env.CODEGHOST_TEST_APP||path.resolve(import.meta.dirname,'..')),root=path.resolve(app,'..');
const require=createRequire(path.join(app,'package.json'));
const {build}=await import(pathToFileURL(require.resolve('vite')).href);
const {default:react}=await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href);
const {default:tailwindcss}=await import(pathToFileURL(require.resolve('@tailwindcss/vite')).href);
const output=path.resolve(root,process.env.CODEGHOST_REQUEST_AUDIT_EVIDENCE||'.dgb-local/request-audit-20261211/browser-1');
if(!output.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('证据目录必须位于本仓.dgb-local');
try{if((await readdir(output)).length)throw new Error('证据目录必须为空，保留既有结果');}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const overlays=new Map();
if(process.env.CODEGHOST_REQUEST_AUDIT_OVERLAY){
  const source=path.resolve(process.env.CODEGHOST_REQUEST_AUDIT_OVERLAY);
  if(!source.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('候选映射必须在本仓证据目录');
  const manifest=JSON.parse(await readFile(source,'utf8'));
  for(const [name,file] of Object.entries(manifest.files))overlays.set(path.resolve(root,name).replaceAll('\\','/'),path.resolve(path.dirname(source),file));
}
const overlay={name:'request-audit-source-candidate',enforce:'pre',
  resolveId(id,importer){const name=(id.startsWith('.')&&importer?path.resolve(path.dirname(importer.split('?')[0]),id):id).replaceAll('\\','/');
    for(const suffix of ['', '.ts','.tsx','.mjs'])if(overlays.has(name+suffix))return name+suffix;},
  async load(id){const source=overlays.get(id.split('?')[0].replaceAll('\\','/'));if(source)return readFile(source,'utf8');}};
const {chromium}=require(process.env.CODEGHOST_BROWSER_MODULE||path.join(root,'.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js'));
const report={status:'partial',scope:'生产请求审计与缓存组件、合成账本；不等于真实Provider或真实账单',checks:[],errors:[]};
const check=async(name,action)=>{await action();report.checks.push(name);console.log('PASS '+name);};
let server,browser,page;
try{
  await build({root:app,configFile:false,envDir:false,publicDir:false,logLevel:'warn',plugins:[overlay,tailwindcss(),react()],define:{'process.env.NODE_ENV':'"production"'},cacheDir:path.join(output,'vite-cache'),
    build:{outDir:path.join(output,'web'),lib:{entry:path.join(app,'src/__tests__/recent-request-audit.browser.tsx'),formats:['es'],fileName:'fixture',cssFileName:'fixture'},minify:false}});
  server=createServer(async(req,res)=>{try{const name=new URL(req.url,'http://localhost').pathname;
    if(name==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="UTF-8"><div id="app" data-theme="dark"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>');return;}
    if(!/^\/[a-zA-Z0-9._-]+$/.test(name)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',name.endsWith('.css')?'text/css':'text/javascript');res.end(await readFile(path.join(output,'web',name.slice(1))));
  }catch{res.writeHead(404).end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page.on('pageerror',error=>report.errors.push(String(error)));await page.goto(origin,{waitUntil:'load'});
  const panel=page.locator('.usage-request-audit');
  await check('无预约请求进入真实审计界面，与预算回执合并仅三条',async()=>{
    await page.getByRole('button',{name:'请求对账 · 3 条详情'}).click();assert.equal(await page.locator('.request-audit-row').count(),3);
    assert.match(await panel.textContent(),/audit-fixture-1/);assert.match(await panel.textContent(),/budget-fixture/);
    const cache=page.getByRole('region',{name:'请求级缓存观测'});assert.match(await cache.textContent(),/90\.0%/);assert.match(await cache.textContent(),/33\.3%/);
  });
  await check('失败与取消费用保持未知，不展示虚假零账单',async()=>{
    assert.equal(await page.getByText(/金额未知，需对账/).count(),2);assert.equal(await page.getByText(/已计价 ¥0\.000000/).count(),0);
  });
  await check('容量省略明确显示，筛选不纳入其他路由',async()=>{
    await page.evaluate(()=>window.__requestAuditFixture.omitted());await page.getByText(/已省略 42 条详情/).waitFor();
    await page.evaluate(()=>window.__requestAuditFixture.filter());await page.getByRole('button',{name:'请求对账 · 0 条详情'}).waitFor();assert.equal(await page.locator('.request-audit-row').count(),0);
    await page.evaluate(()=>window.__requestAuditFixture.restore());await page.getByRole('button',{name:'请求对账 · 3 条详情'}).waitFor();
  });
  await check('辅助审计损坏提示可见，预算回执与聚合账本保留',async()=>{
    await page.evaluate(()=>window.__requestAuditFixture.corrupt());await page.getByRole('status').waitFor();assert.match(await panel.textContent(),/请求观察历史不可用/);
    assert.equal(await page.locator('.request-audit-row').count(),1);assert.match(await panel.textContent(),/budget-fixture/);
    await page.evaluate(()=>window.__requestAuditFixture.restore());await page.getByRole('button',{name:'请求对账 · 3 条详情'}).waitFor();
  });
  await check('深浅主题和125%桌面缩放，无横向溢出',async()=>{
    for(const [theme,width,height,zoom] of [['dark',1440,1000,1],['light',1024,1000,1.25]]){
      await page.setViewportSize({width,height});await page.evaluate(({theme,zoom})=>{window.__requestAuditFixture.theme(theme);document.documentElement.style.zoom=String(zoom);},{theme,zoom});
      assert.equal(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);await panel.screenshot({path:path.join(output,theme+'-'+width+'.png')});
    }
  });
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.error=String(error.stack??error);console.error(report.error);process.exitCode=1;}
finally{if(page&&report.status!=='passed')await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await browser?.close();server?.closeAllConnections();server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
