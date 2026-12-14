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
const out=path.resolve(app,'../.dgb-local/prompt-preview-20261207/browser');await mkdir(out,{recursive:true});
const entry=path.join(app,'.dgb-local/prompt-preview-20261207/index.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/prompt-preview.browser.tsx"></script>');
const result=await build({root:app,envDir:false,publicDir:false,configFile:false,plugins:[react(),tailwindcss()],
 resolve:{alias:{'decode-named-character-reference':fileURLToPath(import.meta.resolve('decode-named-character-reference')),'@generated/version-history':path.join(app,'src/data/versionHistory.generated.ts')}},
 build:{write:false,sourcemap:true,rollupOptions:{input:entry}}});
const files=new Map(result.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
const html=[...files.keys()].find(name=>name.endsWith('.html'));
const server=createServer((request,response)=>{const name=request.url==='/'?html:request.url.slice(1);
 response.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html;charset=utf-8');response.end(files.get(name)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const report={status:'running',checks:[],errors:[],external:[],scope:'实际React/Chrome，合成模型与文件；不代表个人供应商或Office应用验收'};
let browser,context,page;
const check=async(label,fn)=>{await fn();report.checks.push(label);};
try{
 browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 context=await browser.newContext({viewport:{width:1200,height:900}});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(report.external.push(route.request().url()),route.abort()));
 page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));await page.goto(origin);
 await check('Markdown默认排版、表格与代码高亮，HTML不执行且图片不自动联网',async()=>{
  await page.getByRole('region',{name:'Markdown文档预览',exact:true}).waitFor();
  assert.equal(await page.locator('.resource-markdown h1').innerText(),'项目说明');assert.equal(await page.locator('.response-table table').count(),1);
  await page.locator('.response-code-block .hljs-keyword').waitFor();assert.equal(await page.evaluate(()=>window.__unsafeExecuted),undefined);
  assert.equal(await page.evaluate(()=>window.__previewFixture.images),0);assert.deepEqual(report.external,[]);
  await page.screenshot({path:path.join(out,'markdown-preview.png')});
  await page.getByRole('button',{name:'源码',exact:true}).click();await page.getByRole('region',{name:'文件内容（本页行号）'}).waitFor();
  assert((await page.locator('.review-file-content').innerText()).includes('# 项目说明'));
  await page.getByRole('button',{name:'预览',exact:true}).click();await page.getByRole('region',{name:'Markdown文档预览',exact:true}).waitFor();
 });
 await check('增强对话框展示原文和结果，配置跳模型设置且增强模型独立保存',async()=>{
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'原始提示词',exact:true}).inputValue(),'请核对当前需求');
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="增强后的提示词"]').value==='目标：请核对当前需求');
  assert.equal(await page.evaluate(()=>window.__previewFixture.calls),0);
  await page.screenshot({path:path.join(out,'enhancement-local-pc.png')});await page.getByRole('button',{name:'配置',exact:true}).click();
  await page.getByRole('combobox',{name:'提示词增强模型',exact:true}).click();
  await page.getByRole('option',{name:'合成供应商 · enhance-model',exact:true}).click();
  await page.waitForFunction(()=>window.__previewFixture.getSettings().model?.model==='enhance-model');
  await page.getByRole('button',{name:'返回输入区',exact:true}).click();
 });
 await check('独立模型候选先预览、采用后可撤销；不隐式发送任务',async()=>{
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="增强后的提示词"]').value.includes('增强版本'));
  assert((await page.locator('.cg-enhancement-route').innerText()).includes('enhance-model'));
  assert.equal(await page.locator('textarea[aria-label="任务输入"]').inputValue(),'请核对当前需求');
  await page.screenshot({path:path.join(out,'enhancement-model-pc.png')});
  await page.getByRole('button',{name:'使用增强版本',exact:true}).click();
  assert((await page.locator('textarea[aria-label="任务输入"]').inputValue()).includes('增强版本'));
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByRole('button',{name:'撤销上次增强',exact:true}).click();
  assert.equal(await page.locator('textarea[aria-label="任务输入"]').inputValue(),'请核对当前需求');
 });
 await check('生成中按钮禁用，草稿竞争保护和关闭后的迟到回执均有效',async()=>{
  const calls=await page.evaluate(()=>window.__previewFixture.calls);
  await page.evaluate(()=>{window.__previewFixture.hold=true;});await page.getByRole('button',{name:'增强提示词',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'使用增强版本',exact:true}).isDisabled(),true);
  await page.waitForFunction(value=>window.__previewFixture.calls>value,calls);await page.evaluate(()=>{window.__previewFixture.hold=false;window.__previewFixture.release();});
  await page.getByRole('button',{name:'使用增强版本',exact:true}).waitFor();await page.waitForFunction(()=>!document.querySelector('.cg-enhancement-apply').disabled);
  await page.evaluate(()=>window.__previewFixture.setDraft('另一端新草稿'));await page.getByRole('button',{name:'使用增强版本',exact:true}).click();
  await page.getByText(/输入已在其他位置修改/).waitFor();await page.keyboard.press('Escape');
  assert.equal(await page.locator('textarea[aria-label="任务输入"]').inputValue(),'另一端新草稿');
  await page.evaluate(()=>{window.__previewFixture.hold=true;});await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.__previewFixture.hold=false;window.__previewFixture.release();});
  assert.equal(await page.locator('.cg-prompt-enhancer').count(),0);
 });
 await check('模型失败保留输入，420px窄栏同一布局可读且无横向溢出',async()=>{
  await page.evaluate(()=>{window.__previewFixture.fail=true;});await page.setViewportSize({width:420,height:800});
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByText('增强服务暂不可用',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'使用增强版本',exact:true}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  await page.screenshot({path:path.join(out,'enhancement-narrow.png')});await page.keyboard.press('Escape');
 });
 await check('Office 显式打开；长 Markdown 首尾排版、缓存翻页和源码切换',async()=>{
  const reads=await page.evaluate(()=>window.__previewFixture.reads);await page.getByRole('button',{name:'Office文件',exact:true}).click();
  await page.getByRole('button',{name:'用本机默认应用打开',exact:true}).click();assert.equal(await page.evaluate(()=>window.__previewFixture.opens),1);
  assert.equal(await page.evaluate(()=>window.__previewFixture.reads),reads);
  await page.evaluate(()=>{window.__previewFixture.large=true;});await page.getByRole('button',{name:'Markdown文件',exact:true}).click();
  await page.locator('.resource-markdown h1').filter({hasText:'T007'}).waitFor();
  await page.locator('.resource-markdown strong').first().waitFor();
  const loaded=await page.evaluate(()=>window.__previewFixture.reads);
  const select=page.getByLabel('跳转预览页');
  const last=await select.locator('option').count()-1;assert(last>2);
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await select.locator('option:checked').filter({hasText:'第 2 /'}).waitFor({state:'attached'});
  await select.selectOption(String(last));
  await page.locator('.resource-markdown h1').filter({hasText:'全文结束'}).waitFor();
  assert.equal(await page.evaluate(()=>window.__previewFixture.reads),loaded);
  await page.getByRole('button',{name:'源码',exact:true}).click();
  await page.getByRole('region',{name:'文件内容（本页行号）'}).waitFor();
  await page.getByRole('button',{name:'预览',exact:true}).click();
  await page.locator('.resource-markdown h1').filter({hasText:'全文结束'}).waitFor();
 });
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}
finally{await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await context?.close();await browser?.close();await new Promise(resolve=>server.close(resolve));console.log(JSON.stringify(report));}
