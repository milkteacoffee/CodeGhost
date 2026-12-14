import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { build } from '../node_modules/vite/dist/node/index.js';
import react from '../node_modules/@vitejs/plugin-react/dist/index.js';
import tailwindcss from '../node_modules/@tailwindcss/vite/dist/index.mjs';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';
const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const output=path.resolve('../.dgb-local/settings-console-20261206/browser');await mkdir(output,{recursive:true});
const report={status:'running',scope:'实际共享React/CSS与Chrome；IPC、模型、历史均使用隔离合成夹具，不读取个人配置',checks:[],layouts:[],errors:[],external:[]};
const source=await readFile(new URL('./ide-composer-browser.test.mjs',import.meta.url),'utf8');
const backend=source.slice(source.indexOf('function backend()'),source.indexOf('\nconst sample')).trim();
function supplement(){
  const f=window.__fixture,old=window.codeghostPost;
  f.snapshot.supportsCodeIntelligence=false;f.configuration.recentWorkspacePaths=['D:/fixture/project','D:/fixture/recent'];
  f.configuration.promptEnhancement={template:'请完成：{{prompt}}'};
  f.general={revision:'general-1',autoVerifyAfterEdits:true,outputStyleId:'default',outputStyles:[{id:'default',name:'默认'},{id:'concise',name:'极简'}]};
  f.sessions.push({id:'more',title:'更多项目记录',workspaceKind:'project',workspacePath:'D:/fixture/other',updatedAt:'2026-12-05',canContinue:false,canManage:false,archived:false});
  const totals={requests:9,failures:1,cancelledRequests:0,inputTokens:9000,outputTokens:1000,cost:.15,unpricedRequests:2,estimatedRequests:0};
  f.dashboard=days=>{const dates=Array.from({length:days},(_,i)=>{const d=new Date(2026,11,6-days+1+i);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;});const points=dates.map((_,i)=>(i+1)*100);return{days,today:{day:'2026-12-06',total:totals,models:2},total:totals,dates,tokens:points.map(n=>n*2),activity:{dates:Array.from({length:60},(_,i)=>{const d=new Date(2026,11,6-59+i);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}),tokens:Array.from({length:60},(_,i)=>i*100)},models:[{key:'a',name:'fixture-fast',provider:'合成供应商',tokens:points.reduce((a,b)=>a+b,0),points},{key:'b',name:'fixture-pro',provider:'另一渠道',tokens:points.reduce((a,b)=>a+b,0),points}],expiredRequests:1,omittedRequests:0};};
  window.codeghostPost=message=>{
    const action=message.payload?.action;
    const reply=(data,error='')=>f.events([{type:'reply',id:message.id,data,error}]);
    if(message.type==='probe'){f.calls.push(message);if(f.failProbe){f.failProbe=false;reply(null,'合成本地检查失败');}else{reply({message:'本地程序可用 · 合成检查'});}return;}
    if(message.type==='inspect'&&message.operation==='workspace'){
      if(action==='general'){f.calls.push(message);reply(f.general);return;}
      if(action==='saveGeneral'){f.calls.push(message);if(f.failGeneral){f.failGeneral=false;reply(null,'合成保存失败，草稿已保留');}else{Object.assign(f.general,message.payload.patch);reply(f.general);}return;}
      if(action==='usage'){f.calls.push(message);reply({summary:{total:totals,rows:[]},today:{day:'2026-12-06',total:totals},dashboard:f.dashboard(Number(message.payload.days||7))});return;}
    }
    if(message.type==='inspect'&&message.operation==='configuration'){
      if(action==='createProvider'){f.calls.push(message);f.configuration.providers.push({id:'oneapi-fixture',name:'自定义中转站',enabled:true,hasKey:false,baseUrl:'',protocol:'openai',models:[]});reply(f.configuration);return;}
      if(action==='refreshModels'){f.calls.push(message);if(f.failRefresh){f.failRefresh=false;reply(null,'合成目录读取失败，原列表保留');}else{reply(f.configuration);}return;}
      if(action==='savePromptEnhancement'){f.calls.push(message);f.configuration.promptEnhancement=message.payload.promptEnhancement;reply(f.configuration);return;}
    }
    old(message);
  };
}
const files=new Map();
await buildWebview(path.join(output,'ide'),{sourcemap:true});
files.set('/ide',await readFile(path.join(output,'ide/index.html')));
const entry=path.resolve('.dgb-local/settings-console-20261206/index.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><script type="module" src="/src/__tests__/settings-console.browser.tsx"></script></html>');
const built=await build({configFile:false,root:process.cwd(),plugins:[react(),tailwindcss()],resolve:{alias:{'@generated/version-history':path.resolve('src/data/versionHistory.generated.ts')}},build:{write:false,minify:false,sourcemap:true,rollupOptions:{input:entry},cssCodeSplit:false}});
for(const item of built.output){if(item.fileName.endsWith('.map')){await writeFile(path.join(output,path.basename(item.fileName)),item.source);}files.set('/'+item.fileName,item.type==='chunk'?item.code:item.source);if(item.fileName.endsWith('.html'))files.set('/pc',item.source);}
const server=createServer((req,res)=>{const key=req.url.split('?')[0];res.setHeader('Content-Type',key.endsWith('.js')?'text/javascript; charset=utf-8':key.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');res.end(files.get(key)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
let browser;
const check=async(name,run)=>{await run();report.checks.push(name);console.log('PASS',name);};
const choose=async(page,label,option)=>{await page.getByRole('combobox',{name:label,exact:true}).click();await page.getByRole('option',{name:option,exact:true}).click();};
const tick=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
try{
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 for(const host of ['pc','ide']){
  const context=await browser.newContext({viewport:{width:host==='pc'?1440:420,height:960},locale:'zh-CN',permissions:['clipboard-read','clipboard-write']});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();report.external.push(route.request().url());return route.abort();});
  if(host==='ide'){await context.addInitScript({content:`${backend};backend();(${supplement.toString()})();`});}
  const page=await context.newPage();page.on('pageerror',error=>report.errors.push(String(error)));await page.coverage.startJSCoverage({resetOnNavigation:false});
  await page.goto(origin+'/'+host);
  if(host==='ide'){await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('navigation',{name:'设置分类'}).waitFor();}
  const nav=host==='pc'?page.getByRole('tablist',{name:'设置分类'}):page.getByRole('navigation',{name:'设置分类'});
  const select=async(label)=>{if(host==='pc')await nav.getByRole('tab',{name:label,exact:true}).click();else await nav.getByRole('button',{name:label,exact:true}).click();await tick(page);};
  await check(host+' 用量活动、趋势、分布与统计范围',async()=>{
   await select('用量');await page.getByLabel('使用统计控制台',{exact:true}).waitFor();
   assert.equal(await page.locator('.usage-metrics > div').count(),4);
   assert.equal(await page.locator('.usage-heat-cell').count(),60);
   await page.getByRole('button',{name:'每周',exact:true}).click();assert.ok(await page.locator('.usage-heat-cell').count()<60);
   await page.getByRole('button',{name:'累计',exact:true}).click();assert.equal(await page.locator('.usage-heat-cell').count(),60);
   await choose(page,'统计范围','近 30 天');await page.waitForFunction(()=>document.querySelector('.usage-dashboard')?.dataset.days==='30');
   await page.locator('.usage-heat-cell').first().focus();await page.keyboard.press('Enter');await tick(page);assert.equal(await page.locator('.usage-heat-cell.is-selected').count(),1);
   assert.equal(await page.locator('.usage-model-ring svg').count(),1);
   await page.getByRole('button',{name:'查看趋势数据',exact:true}).click();assert.ok(await page.getByRole('table').count()>=1);
   await page.getByRole('button',{name:'查看趋势数据',exact:true}).click();
  });
  await check(host+' 项目表格搜索筛选、选择和剪贴板',async()=>{
   await select('项目管理');await page.getByRole('table').waitFor();
   assert.equal(await page.getByRole('columnheader').count(),4);
   await page.getByRole('searchbox',{name:'搜索项目',exact:true}).fill(host==='pc'?'CodeGhost':'project');
   assert.equal(await page.locator('.projects-table tbody tr').count(),1);
   await page.getByRole('checkbox',{name:'选择当前列表全部项目'}).check();
   await page.getByRole('button',{name:'复制路径',exact:true}).click();await page.getByRole('status').filter({hasText:'已复制 1 个项目路径'}).waitFor();
   await page.getByRole('searchbox',{name:'搜索项目',exact:true}).fill('missing-no-result');await page.getByText('没有匹配的项目，请调整筛选条件。').waitFor();
   await page.getByRole('searchbox',{name:'搜索项目',exact:true}).fill('');
   await choose(page,'项目筛选','有会话的项目');assert.equal(await page.locator('.projects-table tbody tr').count(),2);
   await choose(page,'项目排序','项目名称');
   if(host==='ide'){
    await page.evaluate(()=>{window.__fixture.failWorkspace=true;});await page.getByRole('button',{name:'刷新项目',exact:true}).click();await page.getByText('项目目录读取失败',{exact:true}).waitFor();
    await page.getByRole('button',{name:'重试读取',exact:true}).click();await page.getByRole('button',{name:'刷新项目',exact:true}).waitFor({state:'visible'});await page.getByText('项目目录读取失败',{exact:true}).waitFor({state:'hidden'});
   }
  });
  if(host==='ide'){
   await check('插件全部设置入口、默认折叠及关于页无重复兜底',async()=>{
    for(const label of ['外观','环境','行为','模型','记忆','技能','MCP','子 Agent','知识库','代码智能','工作副本','钩子','进程','帮助与诊断','关于']){
     await select(label);await tick(page);assert.equal(await page.locator('.ide-settings main').getByText('建设中',{exact:true}).count(),0,label);
     if(!['模型','记忆','技能','MCP','子 Agent','知识库'].includes(label))assert.equal(await page.locator('.ide-settings main .settings-disclosure-trigger[aria-expanded=true]').count(),0,label);
    }
    assert.equal(await page.locator('.ide-settings .ide-management').count(),0);
    await nav.getByRole('searchbox',{name:'搜索设置'}).fill('诊断');assert.equal(await nav.getByRole('button').count(),1);await nav.getByRole('searchbox',{name:'搜索设置'}).fill('');
   });
   await check('插件保存失败与重试、共享常规和自定义增强模板',async()=>{
    await select('常规');await page.getByRole('button',{name:'日常偏好',exact:true}).waitFor();await page.getByRole('button',{name:'日常偏好',exact:true}).click();
    await page.evaluate(()=>{window.__fixture.failGeneral=true;});await page.getByRole('switch',{name:'修改后自动验证'}).click();await page.getByRole('button',{name:'重试保存',exact:true}).waitFor();await page.getByRole('button',{name:'重试保存',exact:true}).click();
    await page.waitForFunction(()=>window.__fixture.general.autoVerifyAfterEdits===false);
    await choose(page,'输出风格','极简');await page.waitForFunction(()=>window.__fixture.general.outputStyleId==='concise');
    await page.getByRole('button',{name:/^提示词增强模板/}).click();await page.getByRole('textbox',{name:'提示词增强模板'}).fill('自定义需求：{{prompt}}');await page.getByRole('heading',{name:'常规',exact:true}).click();
    await page.waitForFunction(()=>window.__fixture.configuration.promptEnhancement.template==='自定义需求：{{prompt}}');
   });
   await check('插件供应商与模型独立刷新、自定义渠道和密钥显隐',async()=>{
    await select('模型');await page.getByRole('button',{name:'刷新供应商',exact:true}).click();await page.getByText('供应商与本地配置已刷新',{exact:true}).waitFor();
    await page.evaluate(()=>{window.__fixture.failRefresh=true;});await page.getByRole('button',{name:'刷新模型 合成供应商',exact:true}).click();await page.getByText('合成目录读取失败，原列表保留',{exact:true}).waitFor();
    await page.getByRole('searchbox',{name:'搜索供应商或模型'}).fill('missing-no-result');await page.getByText('没有匹配的供应商或模型',{exact:true}).waitFor();await page.getByRole('searchbox',{name:'搜索供应商或模型'}).fill('');
    await page.getByRole('button',{name:'新增渠道',exact:true}).click();await page.getByRole('button',{name:'显示输入的密钥',exact:true}).click();assert.equal(await page.locator('.provider-editor input[autocomplete=off]').getAttribute('type'),'text');await page.getByRole('button',{name:'隐藏输入的密钥',exact:true}).click();await page.getByRole('button',{name:'完成',exact:true}).click();
   });
   await check('插件默认执行模式和本地诊断动作实际接线',async()=>{
    await select('行为');await page.getByRole('button',{name:'日常偏好',exact:true}).click();await choose(page,'默认执行模式','放手去做');await page.getByRole('heading',{name:'行为',exact:true}).click();await page.waitForFunction(()=>window.__fixture.snapshot.settings.permissionMode==='fullauto');
    await select('帮助与诊断');await page.getByRole('button',{name:'本地环境',exact:true}).click();await page.getByRole('button',{name:'检查',exact:true}).first().click();await page.getByText('本地程序可用 · 合成检查',{exact:true}).waitFor();
    await page.evaluate(()=>{window.__fixture.failProbe=true;});await page.getByRole('button',{name:'检查',exact:true}).nth(1).click();await page.getByText('合成本地检查失败',{exact:true}).waitFor();
    await page.getByRole('button',{name:'检查',exact:true}).nth(1).click();await page.getByText('合成本地检查失败',{exact:true}).waitFor({state:'hidden'});
    await page.getByRole('button',{name:'共享记录与配置',exact:true}).click();await page.getByRole('button',{name:'检查',exact:true}).nth(2).click();await page.getByText(/已读取 3 个供应商配置/).waitFor();
    await page.getByRole('button',{name:'检查',exact:true}).nth(3).click();await page.getByText(/历史目录可读，共 2 个未归档会话/).waitFor();
   });
  }
  await select('用量');
  for(const width of host==='pc'?[1024,1440]:[300,360,420,500]){
   await page.setViewportSize({width,height:960});await tick(page);
   const layout=await page.locator('.cg-settings-content').evaluate(element=>({width:element.clientWidth,scroll:element.scrollWidth,cardBorder:getComputedStyle(element.querySelector('.usage-activity-card')).borderTopWidth,contentMax:getComputedStyle(element).maxWidth}));
   assert.ok(layout.scroll<=layout.width+1,JSON.stringify({host,width,layout}));assert.equal(layout.cardBorder,'1px');report.layouts.push({host,width,...layout});
   await page.screenshot({path:path.join(output,`${host}-${width}-dark.png`)});
  }
  if(host==='pc'){await page.getByRole('button',{name:'切换测试主题'}).evaluate(e=>e.click());}else{await page.evaluate(()=>{window.__fixture.snapshot.settings.theme='light';window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(window.__fixture.snapshot)}));});}
  await tick(page);
  await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));
  report.themeStyles??=[];
  const themeStyles=await page.evaluate(()=>{const root=document.querySelector('.cg-settings-system'),active=document.querySelector('.settings-tabs button.active'),search=document.querySelector('.settings-navigation-search input');return{host:document.querySelector('.ide-workbench')?'ide':'pc',ink:getComputedStyle(root).getPropertyValue('--ink'),active:active?getComputedStyle(active).color:null,search:search?getComputedStyle(search).backgroundColor:null};});
  if(host==='pc'){assert.equal(themeStyles.active,'rgb(32, 36, 44)');assert.equal(themeStyles.search,'rgb(244, 244, 245)');}
  report.themeStyles.push(themeStyles);
  await page.screenshot({path:path.join(output,`${host}-light.png`)});
  await writeFile(path.join(output,host+'-coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));await context.close();
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=String(error);throw error;}
finally{await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();await new Promise(resolve=>server.close(resolve));}
