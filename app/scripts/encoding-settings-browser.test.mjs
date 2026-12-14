import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir,readFile,readdir,writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const app=path.resolve(import.meta.dirname,'..'),root=path.resolve(app,'..');
const output=path.resolve(root,process.env.CODEGHOST_ENCODING_EVIDENCE||'.dgb-local/encoding-contract-20261211/browser-ui-1');
if(!output.startsWith(path.join(root,'.dgb-local')+path.sep))throw new Error('证据目录必须位于本仓.dgb-local');
try{if((await readdir(output)).length)throw new Error('证据目录必须为空，保留原失败记录');}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const modulePath=process.env.CODEGHOST_BROWSER_MODULE||path.join(root,'.dgb-local/encoding-contract-20261211/browser-tools/node_modules/playwright-core/index.js');
const {chromium}=createRequire(import.meta.url)(modulePath);
const report={status:'partial',scope:'生产CodeIntelligenceSettings与合成项目策略；无真实工程、Provider或文件转换',checks:[],errors:[]};
const check=async(name,action)=>{await action();report.checks.push(name);console.log('PASS '+name);};
let server,browser,page;
try{
  await build({root:app,configFile:false,envDir:false,publicDir:false,logLevel:'warn',plugins:[tailwindcss(),react()],
    define:{'process.env.NODE_ENV':'"production"'},cacheDir:path.join(output,'vite-cache'),
    build:{outDir:path.join(output,'web'),lib:{entry:path.join(app,'src/__tests__/encoding-settings.browser.tsx'),formats:['es'],fileName:'fixture',cssFileName:'fixture'},minify:false}});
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
  await page.getByText('上下文忽略规则',{exact:true}).click();
  const selector=page.getByRole('combobox',{name:'旧编码源码',exact:true});await selector.waitFor();
  const choose=async name=>{await selector.click();await page.getByRole('option',{name,exact:true}).click();};
  await check('源码编码使用生产下拉控件，自动与八种明确编码均可选',async()=>{
    await selector.click();const list=page.getByRole('listbox');await list.waitFor();
    const labels=new Set(await page.getByRole('option').allTextContents());
    await list.evaluate(element=>{element.scrollTop=element.scrollHeight;});await page.evaluate(()=>new Promise(requestAnimationFrame));
    for(const label of await page.getByRole('option').allTextContents())labels.add(label.trim());
    for(const name of ['gb18030','GBK','Big5','Shift_JIS','windows-1252','UTF-16LE','UTF-16BE','UTF-8'])assert.ok(labels.has(name),name);
    await page.keyboard.press('Escape');assert.match(await selector.textContent(),/自动识别/);
  });
  await check('选择编码只修改草稿，显式保存携带原策略修订',async()=>{
    const before=await page.evaluate(()=>window.__encodingSettings.requests.length);await choose('Shift_JIS');
    assert.equal(await page.evaluate(()=>window.__encodingSettings.requests.length),before);
    await page.getByRole('button',{name:'保存项目策略',exact:true}).click();
    await page.waitForFunction(()=>window.__encodingSettings.policy.sourceEncoding==='Shift_JIS');
    assert.equal(await page.evaluate(()=>window.__encodingSettings.requests.at(-1).revision),'a'.repeat(64));
  });
  await check('保存失败保留新编码草稿与旧正式策略，重试后才生效',async()=>{
    await page.evaluate(()=>{window.__encodingSettings.failSave=true;});await choose('GBK');await page.getByRole('button',{name:'保存项目策略',exact:true}).click();
    await page.getByRole('alert').waitFor();assert.match(await page.getByRole('alert').textContent(),/合成保存失败/);
    assert.equal(await page.evaluate(()=>window.__encodingSettings.policy.sourceEncoding),'Shift_JIS');assert.match(await selector.textContent(),/GBK/);
    await page.evaluate(()=>{window.__encodingSettings.failSave=false;});await page.getByRole('button',{name:'保存项目策略',exact:true}).click();
    await page.waitForFunction(()=>window.__encodingSettings.policy.sourceEncoding==='GBK');
  });
  await check('恢复自动模式移除明确编码，其他上下文规则保留',async()=>{
    await choose('自动识别 · 推测会标记');await page.getByRole('button',{name:'保存项目策略',exact:true}).click();
    await page.waitForFunction(()=>window.__encodingSettings.policy.sourceEncoding===undefined);
    assert.equal(await page.evaluate(()=>window.__encodingSettings.policy.ignoreRules),'node_modules/');
  });
  await check('深浅主题、桌面窗口与125%缩放下编码入口可见不越界',async()=>{
    for(const [theme,width,height,zoom] of [['dark',1440,960,1],['light',1024,768,1.25]]){
      await page.setViewportSize({width,height});await page.evaluate(({theme,zoom})=>{window.__encodingSettings.applyTheme(theme);document.documentElement.style.zoom=String(zoom);},{theme,zoom});
      await selector.scrollIntoViewIfNeeded();const box=await selector.boundingBox();assert.ok(box.width>100&&box.x>=0&&box.x+box.width<=width+1);
      const contrast=await selector.evaluate(element=>{
        const style=getComputedStyle(element);
        const luminance=value=>{const channels=value.match(/[\d.]+/g).slice(0,3).map(Number).map(channel=>{const c=channel/255;return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;});return channels[0]*0.2126+channels[1]*0.7152+channels[2]*0.0722;};
        const text=luminance(style.color),background=luminance(style.backgroundColor);
        return (Math.max(text,background)+0.05)/(Math.min(text,background)+0.05);
      });
      assert.ok(contrast>=4.5,theme+'编码选择器文字对比度不足：'+contrast);
      await page.screenshot({path:path.join(output,theme+'-'+width+'.png')});
    }
  });
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.error=String(error.stack??error);console.error(report.error);process.exitCode=1;}
finally{if(page&&report.status!=='passed')await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await browser?.close();server?.closeAllConnections();server?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
