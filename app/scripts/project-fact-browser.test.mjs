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
const out=path.resolve(app,'../.dgb-local/project-fact-browser/browser');await mkdir(out,{recursive:true});
const entry=path.join(app,'.dgb-local/project-fact-browser/index.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,`<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" >import {createRoot} from "react-dom/client";import {createElement} from "react";import {ProjectHistorySettings} from "/src/components/ProjectHistorySettings.tsx";
const ver={fingerprint:"a".repeat(64),scope:"non-ignored-workspace",files:1,capturedAt:1,runtimeId:"b".repeat(64),environmentFingerprint:"c".repeat(64),mutationRevision:"d".repeat(64)};
const evidenceScope={runId:"browser",recordedAt:new Date().toISOString(),basis:"platform-discovery",paths:["src/app.ts","src/other.ts"]};
window.items=[];
window.__TAURI_INTERNALS__={invoke:async (name,{operation,args})=>{
if(name!=="history_request")throw Error(name);
if(operation==="facts_list")return {items:items.length?[{id:items[0].id,latest:items.at(-1),active:items.at(-1)}]:[]};
if(operation==="facts_versions")return {items};
if(operation==="facts_commit"){const record={...args,version:items.length+1};items.push(record);return record;}
throw Error(operation)}};
import {ColumnRecipe} from "/src/components/ColumnRecipe.tsx";
import {LocalToolMeasurementAnnotation} from "/src/components/LocalToolMeasurementAnnotation.tsx";
import {emptyMeasurementAnnotation} from "/src/api/localToolMeasurementTypes.ts";
const annotation=document.createElement('div');document.body.append(annotation);
createRoot(annotation).render(createElement(LocalToolMeasurementAnnotation,{activity:{annotation:{...emptyMeasurementAnnotation(),source:'observerRecord'}},controller:{},disabled:false}));
import {initialLocalToolContract} from "/src/api/localToolTypes.ts";
const editor=document.createElement('div');document.body.append(editor);
const root=createRoot(editor);
function update(contract){window.draft=contract;root.render(createElement(ColumnRecipe,{contract,disabled:false,onChange:update}));}
update(initialLocalToolContract());
createRoot(document.getElementById("app")).render(createElement(ProjectHistorySettings,{workspacePath:"D:/demo",session:{id:"session",lastVerification:{platformChecks:true,status:"passed",exitCode:0,evidenceScope,codeVersion:ver,checks:[{cmd:"npm",args:["test"],command:"npm test",codeVersion:ver,exitCode:0,status:"passed",evidenceScope}]}}}))</script>`);
const result=await build({root:app,envDir:false,publicDir:false,configFile:false,plugins:[react(),tailwindcss()],
 resolve:{alias:{'decode-named-character-reference':fileURLToPath(import.meta.resolve('decode-named-character-reference')),'@generated/version-history':path.join(app,'src/data/versionHistory.generated.ts')}},
 build:{write:false,sourcemap:true,rollupOptions:{input:entry}}});
const files=new Map(result.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
const html=[...files.keys()].find(name=>name.endsWith('.html'));
const server=createServer((request,response)=>{const name=request.url==='/'?html:request.url.slice(1);
 response.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html;charset=utf-8');response.end(files.get(name)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const report={status:'running',checks:[],errors:[],external:[],scope:'实际 React 和 Chrome，合成项目事实和检查记录，不涉及真实文件或模型'};
let browser,context,page;
try{
 browser=await chromium.launch({executablePath:process.env.CODEGHOST_BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 context=await browser.newContext({viewport:{width:1200,height:900}});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(report.external.push(route.request().url()),route.abort()));
 page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));await page.goto(origin);
 const button=name=>page.getByRole('button',{name,exact:true});
 page.setDefaultTimeout(5000);
 await button('新建项目事实').click();
 await page.getByLabel('事实标题').fill('约定测试');
 await page.getByLabel('事实正文').fill('进行项目测试');
 await page.getByLabel('关联项目检查').selectOption({index:1});
 await page.getByLabel('src/other.ts',{exact:true}).uncheck();
 assert.equal(await page.getByLabel('src/app.ts',{exact:true}).isDisabled(),true);
 await button('确认此版本生效').click();
 await page.getByText(/已保存 v1/).waitFor();
 assert.equal(await page.evaluate(()=>items[0].source.check.label),'npm test');
 assert.deepEqual(await page.evaluate(()=>items[0].source.check.paths),['src/app.ts']);
 await button('关闭记忆编辑').click();
 await button('查看 / 审核版本').click();
 assert.equal((await page.getByLabel('关联项目检查').inputValue()).length,64);
 assert.equal(await page.getByLabel('src/other.ts',{exact:true}).isChecked(),false);
 await button('确认停用').click();
 await page.getByText(/已保存 v2/).waitFor();
 assert.equal(await page.evaluate(()=>items[1].state),'retired');
 report.checks.push('关联、确认、重新打开、停用');
 await button('关闭记忆编辑').click();
 await page.getByText('导入或复制公开 CSV 列规则').click();
 await page.locator('input[type=file]').setInputFiles({name:'rules.csv',mimeType:'text/csv',buffer:Buffer.from('id,item,qty\nitem,id\n')});
 const confirm=button('确认替换草稿规则');
 await confirm.waitFor();
 await page.getByLabel('两行 CSV 列规则').fill('id,item\nmissing');
 assert.equal(await confirm.count(),0);
 await button('预览列规则').click();
 await page.getByText('输出列必须来自输入表头。').waitFor();
 await page.getByLabel('两行 CSV 列规则').fill('id,item,qty\nitem,id');
 await button('预览列规则').click();
 await confirm.click();
 await page.getByText('列规则已应用到草稿，尚未激活。').waitFor();
 assert.deepEqual(await page.evaluate(()=>window.draft.output.map(m=>m.from)),['item','id']);
 report.checks.push('规则文件、编辑失效、非法列、确认替换');
 // Exercise both outcomes without touching the operator's clipboard.
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
   writeText:async value=>{window.copied=value;}
 }}));
 await button('复制草稿列规则').click();
 await page.getByText('已复制当前草稿的列规则。').waitFor();
 assert.equal(await page.evaluate(()=>window.copied),'id,item,qty\r\nitem,id\r\n');
 await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('剪贴板拒绝写入');};});
 await button('复制草稿列规则').click();
 await page.getByText('剪贴板拒绝写入').waitFor();
 assert.deepEqual(await page.evaluate(()=>window.draft.output.map(m=>m.from)),['item','id']);
 report.checks.push('复制仅含列规则、剪贴板拒绝后保留草稿');
 const source=page.locator('label').filter({hasText:'标注来源'}).getByRole('combobox');
 await source.getByText('观察员记录').waitFor();
 await source.click();
 await page.getByRole('option',{name:'用户自报'}).click();
 await source.getByText('用户自报').waitFor();
 report.checks.push('标注来源回显与切换');
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}
finally{await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await context?.close();await browser?.close();await new Promise(resolve=>server.close(resolve));console.log(JSON.stringify(report));}
