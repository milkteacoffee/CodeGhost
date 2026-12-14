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
const output=path.resolve(root,process.env.CODEGHOST_SHELL_RECOVERY_EVIDENCE||'.dgb-local/shell-recovery-20261212/browser-1');
if(!output.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('证据目录必须位于本仓.dgb-local');
try{if((await readdir(output)).length)throw new Error('证据目录必须为空，保留既有结果');}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const overlays=new Map();
if(process.env.CODEGHOST_SHELL_RECOVERY_OVERLAY){
  const source=path.resolve(process.env.CODEGHOST_SHELL_RECOVERY_OVERLAY);
  if(!source.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('候选映射必须在本仓证据目录');
  const manifest=JSON.parse(await readFile(source,'utf8'));
  for(const [name,file] of Object.entries(manifest.files))overlays.set(path.resolve(root,name).replaceAll('\\','/'),path.resolve(path.dirname(source),file));
}
const overlay={name:'shell-recovery-source-candidate',enforce:'pre',
  resolveId(id,importer){const name=(id.startsWith('.')&&importer?path.resolve(path.dirname(importer.split('?')[0]),id):id).replaceAll('\\','/');
    for(const suffix of ['', '.ts','.tsx','.mjs'])if(overlays.has(name+suffix))return name+suffix;},
  async load(id){const source=overlays.get(id.split('?')[0].replaceAll('\\','/'));if(source)return readFile(source,'utf8');}};
const {chromium}=require(process.env.CODEGHOST_BROWSER_MODULE||path.join(root,'.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js'));
const report={status:'partial',scope:'生产Shell恢复编辑器；仅合成配置，不连接服务或执行命令',checks:[],errors:[]};
const check=async(name,action)=>{await action();report.checks.push(name);console.log('PASS '+name);};
let server,browser,page;
try{
  await build({root:app,configFile:false,envDir:false,publicDir:false,logLevel:'warn',plugins:[overlay,tailwindcss(),react()],define:{'process.env.NODE_ENV':'"production"'},cacheDir:path.join(output,'vite-cache'),
    build:{outDir:path.join(output,'web'),lib:{entry:path.join(app,'src/__tests__/shell-recovery.browser.tsx'),formats:['es'],fileName:'fixture',cssFileName:'fixture'},minify:false}});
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
  const panel=page.getByRole('region',{name:'Shell 恢复设置测试'});await panel.waitFor();
  await panel.locator('summary').click();
  const input=page.getByRole('textbox',{name:'Shell 发布恢复适配器'});
  const rule={id:'publish',workspace:'D:/project',cmd:'node',args:['publish.mjs'],cwd:'.',statusTool:'deployment_status'};
  await check('坏规则明确拒绝，保存只注册准确规则且不更改MCP恢复映射',async()=>{
    await input.fill(JSON.stringify([{...rule,workspace:'D:/'}]));await page.getByRole('button',{name:'确认并保存 Shell 恢复'}).click();
    await page.getByRole('alert').waitFor();assert.equal((await page.evaluate(()=>window.__shellFixture.snapshot())).saves,0);
    await input.fill(JSON.stringify([rule]));await page.getByRole('button',{name:'确认并保存 Shell 恢复'}).click();
    await page.waitForFunction(()=>window.__shellFixture.snapshot().saves===1);
    const state=await page.evaluate(()=>window.__shellFixture.snapshot());
    assert.deepEqual(state.server.shellRecovery,[rule]);assert.ok(state.server.shellRecoveryTrustDigest);assert.equal(state.server.operationRecovery.length,1);
    assert.match(await panel.textContent(),/逐次确认/);assert.match(await panel.textContent(),/无需云服务器/);
  });
  await check('更改连接显示旧确认失效，不静默重新授权',async()=>{
    await page.evaluate(()=>window.__shellFixture.connection());await page.getByText('连接已变化，请重新确认适配器。历史发布保持待核对。').waitFor();
    await page.getByRole('button',{name:'确认并保存 Shell 恢复'}).click();await page.getByRole('alert').waitFor();
    assert.equal((await page.evaluate(()=>window.__shellFixture.snapshot())).saves,1);
  });
  await check('深浅主题与125%桌面缩放下表单可读，无横向溢出',async()=>{
    for(const [theme,width,height,zoom] of [['dark',1440,1100,1],['light',1024,1100,1.25]]){
      await page.setViewportSize({width,height});await page.evaluate(({theme,zoom})=>{window.__shellFixture.theme(theme);document.documentElement.style.zoom=String(zoom);},{theme,zoom});
      assert.equal(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
      const box=await input.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);
      await panel.screenshot({path:path.join(output,theme+'-'+width+'.png')});
    }
  });
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.error=String(error.stack??error);console.error(report.error);process.exitCode=1;}
finally{if(page&&report.status!=='passed')await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await browser?.close();server?.closeAllConnections();server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
