import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const app=path.resolve(import.meta.dirname,'..'),root=path.resolve(app,'..');
const output=path.resolve(root,process.env.CODEGHOST_CACHE_POLICY_EVIDENCE||'.dgb-local/cache-policy-20261211/browser-1');
if(!output.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('证据目录必须位于本仓.dgb-local');
try{if((await readdir(output)).length)throw new Error('证据目录必须为空，保留既有结果');}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const {chromium}=createRequire(import.meta.url)(process.env.CODEGHOST_BROWSER_MODULE||path.join(root,'.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js'));
const report={status:'partial',scope:'生产缓存设置组件及合成路由；无真实Provider或费用请求',checks:[],errors:[]};
const check=async(name,action)=>{await action();report.checks.push(name);console.log('PASS '+name);};
let server,browser,page;
try{
  await build({root:app,configFile:false,envDir:false,publicDir:false,logLevel:'warn',plugins:[tailwindcss(),react()],define:{'process.env.NODE_ENV':'"production"'},cacheDir:path.join(output,'vite-cache'),
    build:{outDir:path.join(output,'web'),lib:{entry:path.join(app,'src/__tests__/model-cache-policy.browser.tsx'),formats:['es'],fileName:'fixture',cssFileName:'fixture'},minify:false}});
  server=createServer(async(req,res)=>{try{const name=new URL(req.url,'http://localhost').pathname;
    if(name==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="UTF-8"><div id="app" data-theme="dark"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>');return;}
    if(!/^\/[a-zA-Z0-9._-]+$/.test(name)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',name.endsWith('.css')?'text/css':'text/javascript');res.end(await readFile(path.join(output,'web',name.slice(1))));
  }catch{res.writeHead(404).end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page.on('pageerror',error=>report.errors.push(String(error)));await page.goto(origin,{waitUntil:'load'});
  const select=async(name,option)=>{await page.getByRole('combobox',{name,exact:true}).click();await page.getByRole('option',{name:option,exact:true}).click();};
  const confirm=()=>page.getByRole('button',{name:'确认当前连接与费率',exact:true});
  const snapshot=()=>page.evaluate(()=>window.__cachePolicyFixture.snapshot());
  await check('默认保持服务配置，不渲染空授权区',async()=>{
    await page.getByRole('button',{name:/缓存与费用/}).click();assert.equal(await page.getByRole('combobox',{name:'平台缓存控制'}).textContent(),'保持服务默认');
    assert.equal(await confirm().count(),0);assert.equal((await snapshot()).policy,undefined);
  });
  await check('逐模型TTL、保留授权和写入价格共同约束确认',async()=>{
    await select('平台缓存控制','按已确认规则启用');await select('缓存保留期限','30m');assert.equal(await confirm().isDisabled(),true);
    assert.equal(await page.getByRole('checkbox',{name:/确认已设置的缓存写入单价/}).isDisabled(),true);
    await page.evaluate(()=>window.__cachePolicyFixture.prices({inputPerMillion:2,cacheWritePerMillion:3,multiplier:1,currency:'CNY'}));
    await page.getByRole('checkbox',{name:/允许服务按以上期限/}).check();await page.getByRole('checkbox',{name:/确认已设置的缓存写入单价/}).check();
    await confirm().click();await page.getByRole('status').waitFor();const {policy}=await snapshot();assert.match(policy.routeBinding,/^[a-f0-9]{64}$/);assert.ok(policy.namespace);
    await page.locator('.model-cache-policy').screenshot({path:path.join(output,'confirmed-modern.png')});
  });
  await check('切换TTL撤销费用及保留确认和旧绑定',async()=>{
    await select('缓存保留期限','12h');const {policy}=await snapshot();assert.equal(policy.routeBinding,undefined);assert.equal(policy.retentionApproved,false);assert.equal(policy.writePricingApproved,false);assert.equal(await confirm().isDisabled(),true);
  });
  await check('官方端点拒绝不匹配的手动档案',async()=>{
    await select('缓存接口规则','OpenAI旧版路由键');assert.equal(await confirm().isDisabled(),true);
    assert.equal(await page.getByRole('checkbox',{name:/我已确认这个端点/}).count(),0);
  });
  await check('网关档案需明确确认，确认本身不访问模型',async()=>{
    await page.evaluate(()=>window.__cachePolicyFixture.route({providerId:'fixture-gateway',apiModel:'alias',protocol:'responses',endpoint:'https://gateway.example/v1/responses'}));
    await page.getByRole('button',{name:/缓存与费用/}).click();
    assert.match(await page.locator('.model-cache-policy').innerText(), /复核 2026-12-11.*到期 2027-03-11/);
    assert.equal(await confirm().isDisabled(),true);
    await page.getByRole('checkbox',{name:/我已确认这个端点/}).check();await confirm().click();await page.getByRole('status').waitFor();
    assert.ok((await snapshot()).policy.routeBinding);
  });
  await check('观测账本不可用不阻止原确认，也不删除原账本',async()=>{
    await page.evaluate(()=>window.__cachePolicyFixture.corruptLedger());
    await confirm().click();await page.getByRole('status').waitFor();
    const {policy}=await snapshot();assert.ok(policy.routeBinding);assert.equal(policy.guardBaseline,undefined);
    assert.match(await page.locator('.model-cache-policy').textContent(),/尚无可比较基线/);
    assert.equal(await page.evaluate(()=>localStorage.getItem('codeghost.usage-ledger.v1')),'synthetic-corrupt-ledger');
  });
  await check('切模型丢弃旧模型迟到的绑定结果',async()=>{
    await page.evaluate(()=>{const original=crypto.subtle.digest.bind(crypto.subtle);window.__releaseCacheDigest=undefined;
      crypto.subtle.digest=(...args)=>new Promise(resolve=>{window.__releaseCacheDigest=async()=>resolve(await original(...args));});});
    const previous=(await snapshot()).policy.namespace;await confirm().click();
    await page.waitForFunction(()=>typeof window.__releaseCacheDigest==='function');
    await page.evaluate(()=>window.__cachePolicyFixture.route({providerId:'fixture',apiModel:'unknown-next-model',protocol:'responses',endpoint:'https://other.example/v1/responses'}));
    await page.evaluate(()=>window.__releaseCacheDigest());
    await page.getByRole('button',{name:/缓存与费用/}).waitFor();assert.equal((await snapshot()).policy.namespace,previous);
    assert.equal(await page.getByRole('status').count(),0);
  });
  await page.getByRole('button',{name:/缓存与费用/}).click();
  await check('到期档案即使已确认也不允许新增绑定，调回有效日期后恢复',async()=>{
    const before=await snapshot();
    await page.clock.setFixedTime(new Date('2027-03-11T00:00:00Z'));
    await page.evaluate(()=>window.__cachePolicyFixture.prices({...window.__cachePolicyFixture.snapshot().pricing}));
    await page.getByText(/档案已过期/).waitFor();
    assert.equal(await confirm().isDisabled(),true);
    assert.deepEqual((await snapshot()).policy,before.policy);
    await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
    await page.evaluate(()=>window.__cachePolicyFixture.prices({...window.__cachePolicyFixture.snapshot().pricing}));
    await page.getByText(/档案已过期/).waitFor({state:'hidden'});
    assert.equal(await confirm().isEnabled(),true);
  });
  await check('深浅桌面主题和125%缩放，字段与说明不越界',async()=>{
    for(const [theme,width,height,zoom] of [['dark',1440,960,1],['light',1024,900,1.25]]){
      await page.setViewportSize({width,height});await page.evaluate(({theme,zoom})=>{window.__cachePolicyFixture.theme(theme);document.documentElement.style.zoom=String(zoom);},{theme,zoom});
      const panel=page.locator('.model-cache-policy'),box=await panel.boundingBox();assert.ok(box.width>100&&box.x>=0&&box.x+box.width<=width+1);
      assert.equal(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);await panel.screenshot({path:path.join(output,theme+'-'+width+'.png')});
    }
  });
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.error=String(error.stack??error);console.error(report.error);process.exitCode=1;}
finally{if(page&&report.status!=='passed')await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await browser?.close();server?.closeAllConnections();server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
