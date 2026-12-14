import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, realpath, lstat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const root = fileURLToPath(new URL('../../.dgb-local/wv-check/',import.meta.url));
await mkdir(path.join(root,'src'),{recursive:true});
await writeFile(path.join(root,'Cargo.toml'),`[package]
name="preview-test"
version="0.1.0"
edition="2021"
[dependencies]
tao="=0.35.3"
wry="=0.55.1"`);
await writeFile(path.join(root,'src/main.rs'),`use tao::{event_loop::{EventLoop,ControlFlow},window::WindowBuilder,dpi::LogicalSize};
fn main(){
 let el=EventLoop::new();
 let win=WindowBuilder::new().with_visible(false).with_inner_size(LogicalSize::new(1600.,900.)).build(&el).unwrap();
 let mut ctx=wry::WebContext::new(Some(std::env::args().nth(1).unwrap().into()));
 let view=wry::WebViewBuilder::new_with_web_context(&mut ctx).with_url("about:blank").build(&win).unwrap();
 el.run(move |_,_,flow|{let _=(&view,&win,&ctx); *flow=ControlFlow::Wait;});
}`);
execFileSync('cargo',['build','--offline','--target-dir',path.join(root,'target')],{cwd:root,windowsHide:true,stdio:'inherit'});
const environment = browserTestEnvironment(import.meta.url,{
  ...process.env,CODEGHOST_BROWSER_EXE:path.join(root,'target/debug/preview-test.exe')
});
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));

const output = await mkdtemp(path.join(root, 'result-'));
const profile = await mkdtemp(path.join(root, 'isolated-'));
let server, browser, page, host;
const report = {status:'failed', errors:[], samples:[]};
try {
  await build({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warn',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory,
      'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')) } },
    build: { outDir: path.join(output, 'web'), sourcemap: false, lib: {
      entry: path.join(environment.appRoot, 'src/__tests__/file-preview-dock.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' }, minify: false } });
  server = createHttpServer(async (request, response) => {
    try {
      const name = new URL(request.url, 'http://localhost').pathname;
      if (name === '/icon-codeghost.svg') {
        response.setHeader('Content-Type','image/svg+xml');
        response.end(await readFile(path.join(environment.repositoryRoot,'app/public/icon-codeghost.svg')));
        return;
      }
      if (name === '/file-preview-dock') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(
        '<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>'); return; }
      if (!/^\/(?:assets\/)?[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript');
      response.end(await readFile(path.join(output, 'web', name.slice(1))));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + server.address().port;

  host = spawn(environment.browser, [profile], {windowsHide:true, env:{
    ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0'
  }});
  host.stderr.on('data',chunk=>console.error(String(chunk).slice(0,160)));
  let port;
  for(let i=0;i<100 && !port;i++){
    await delay(100);
    assert.equal(host.exitCode,null);
    for (const dir of [profile,path.join(profile,'EBWebView')]) {
      port = await readFile(path.join(dir,'DevToolsActivePort'),'utf8').then(s=>Number(s.split('\n')[0])).catch(()=>0);
      if(port)break;
    }
  }
  assert.ok(port,'WebView2 endpoint unavailable');
  browser = await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:10000});
  report.version = browser.version();
  page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(10000);
  await page.addInitScript({ content: 'if (window === window.top) { (' + interactionBackendFixture.toString() + ')(); }' });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.on('response',res=>{if(res.status()>=400)report.errors.push(new URL(res.url()).pathname)});
  page.on('pageerror', error => report.errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text().slice(0,240)); });

  await page.goto(origin + '/file-preview-dock?fixture=workbench', { waitUntil: 'commit', timeout: 60000 });
  await page.locator('#chatInput').waitFor({ timeout: 60000 });
  await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } }));
  const tree = page.locator('.workspace-file-tree');
  await tree.waitFor();
  await page.waitForFunction(() => window.__previewDockFixture.browserRequests.some(request => request.action === 'open'));

  // Keep the long-document regression reproducible in a clean public checkout.
  const source = [
    '# CodeGhost 长文档预览回归',
    ...Array.from({ length: 540 }, (_, index) => [
      '## 第 ' + (index + 1) + ' 节 工作区变更核对',
      '刷新期间保留**当前正文**、展开的目录与阅读位置。切换明暗主题后，核对本节标题、`plan.md` 和下方表格。',
      '| 项目 | 验收结果 |\n| --- | --- |\n| 路径 | src/module-' + index + '.ts |\n| 变更 | 已复核 |',
      '```ts\nconst revision = ' + index + ';\n```',
    ].join('\n\n')),
    '全部章节加载完成，长文档尾部校验通过。',
  ].join('\n\n');
  report.bytes = Buffer.byteLength(source);
  await page.evaluate(text=>{
    window.__previewDockFixture.sniffFiles['plan.md']=text.match(/[\s\S]{1,8192}/gu);
  }, source);
  await tree.getByRole('button',{name:'刷新文件列表',exact:true}).click();
  const start=Date.now();
  await tree.getByRole('button',{name:'plan.md',exact:true}).click();
  const doc=page.getByRole('region',{name:'Markdown文档预览'});
  await doc.getByRole('heading',{name:'CodeGhost 长文档预览回归',exact:true}).waitFor();
  report.firstMs=Date.now()-start;
  const next=page.getByRole('button',{name:'下一页',exact:true});
  async function sample(themeMode, system = false){
    if (system) {
      await page.emulateMedia({colorScheme:themeMode});
      await page.waitForFunction(dark=>matchMedia('(prefers-color-scheme: dark)').matches===dark,themeMode==='dark');
    } else {
      await page.evaluate(themeMode=>window.__interaction.dispatch({type:'SET',payload:{themeMode}}),themeMode);
    }
    await page.waitForTimeout(300);
    const png=await doc.screenshot({animations:'disabled'});
    const pixels=await page.evaluate(async data=>{
      const img=await createImageBitmap(await (await fetch('data:image/png;base64,'+data)).blob());
      const canvas=new OffscreenCanvas(img.width,img.height);
      const ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0);
      const rgba=ctx.getImageData(12,12,img.width-24,img.height-24).data;
      let dark=0,light=0;
      for(let i=0;i<rgba.length;i+=4){
        const v=(rgba[i]+rgba[i+1]+rgba[i+2])/3;
        if(v<105)dark++;
        if(v>160)light++;
      }
      return {dark,light};
    },png.toString('base64'));
    report.samples.push({themeMode,system,scrollTop:await doc.evaluate(el=>el.scrollTop),...pixels});
    await writeFile(path.join(output,report.samples.length+'.png'),png);
    assert.ok(Math.min(pixels.dark,pixels.light)>300,JSON.stringify(pixels));
    assert.equal(pixels.dark>pixels.light,themeMode==='dark');
  }
  await doc.evaluate(el=>{el.scrollTop=320});
  const position=await doc.evaluate(el=>el.scrollTop);
  assert.ok(position>0);
  const firstText=await doc.innerText();
  await page.evaluate(()=>{window.__previewDockFixture.hold='plan.md'});
  await page.getByRole('button',{name:'刷新文档预览'}).click();
  await page.getByText(/正在刷新，仍显示/).waitFor();
  await sample('dark');
  await sample('light');
  await page.evaluate(()=>window.__interaction.dispatch({type:'SET',payload:{themeMode:'system'}}));
  for (const mode of ['dark','light','dark']) {
    await sample(mode,true);
    assert.equal(await doc.evaluate(el=>el.scrollTop),position);
    assert.ok(await doc.innerText()===firstText,'正文在跟随系统主题切换时改变');
  }
  await page.evaluate(()=>{const f=window.__previewDockFixture;f.hold='';f.release()});
  await page.getByText(/正在刷新，仍显示/).waitFor({state:'hidden'});
  assert.equal(await doc.evaluate(el=>el.scrollTop),position);
  await sample('light',true);
  assert.equal(await doc.evaluate(el=>el.scrollTop),position);
  let pages=1;
  while(await next.isEnabled()){
    assert.ok(++pages<50);
    const previous=await doc.innerText();
    await next.click();
    await page.waitForFunction(old=>document.querySelector('[aria-label="Markdown文档预览"]')?.innerText!==old,previous);
    await page.waitForTimeout(350);
    assert.notEqual(await doc.innerText(),previous);
    await sample(pages%2?'light':'dark');
  }
  report.pages=pages;
  assert.ok(pages>1);
  assert.ok((await doc.innerText()).includes(source.trim().split('\n').at(-1).trim().slice(-14)));
  assert.deepEqual(report.errors,[]);
  report.status='passed';
} finally {
  console.log(output,report);
  await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close().catch(()=>{});
  host?.kill();
  server?.closeAllConnections();
  server?.close();
  await delay(1000);
  assert.equal(path.dirname(await realpath(profile)),path.resolve(await realpath(root)));
  assert.equal((await lstat(profile)).isSymbolicLink(),false);
  await rm(profile,{recursive:true,maxRetries:8,retryDelay:300});
}
