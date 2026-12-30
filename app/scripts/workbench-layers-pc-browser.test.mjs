import { checkWorkbenchSix } from './workbench-six-checks.mjs';
import assert from 'node:assert/strict';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const app=fileURLToPath(new URL('../',import.meta.url));
const out=path.resolve(process.env.CODEGHOST_PC_LAYERS_EVIDENCE||path.join(app,'../.dgb-local/workbench-layers-20261205/pc-browser'));
await mkdir(out,{recursive:true});
const entry=path.join(app,'.dgb-local/workbench-layers/pc.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/src/__tests__/workbench-layers-pc.browser.tsx"></script>');
const bundle=await build({root:app,configFile:false,envDir:false,publicDir:false,plugins:[react(),tailwindcss()],
  resolve:{alias:{'@generated/version-history':path.join(app,'src/data/versionHistory.generated.ts')}},
  build:{write:false,target:'es2022',sourcemap:true,rollupOptions:{input:entry}}});
const files=new Map(bundle.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
files.set('icon-codeghost.svg',await readFile(path.join(app,'public/icon-codeghost.svg')));
for(const item of bundle.output.filter(item=>item.fileName.endsWith('.map')))await writeFile(path.join(out,path.basename(item.fileName)),item.source);
const server=createServer((req,res)=>{const key=req.url==='/'?[...files.keys()].find(key=>key.endsWith('.html')):req.url.slice(1);
  res.setHeader('Content-Type',key.endsWith('.js')?'application/javascript':key.endsWith('.css')?'text/css':key.endsWith('.svg')?'image/svg+xml':'text/html; charset=utf-8');res.end(files.get(key)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
function supplement(){
  const f=window.__interactionBackend,old=window.__TAURI_INTERNALS__.invoke;f.layerCalls=[];
  const invoke=async(command,args={})=>{
    f.layerCalls.push({command,args});
    if(command==='workspace_lock_acquire')return 'fixture-workspace-lease';
    if(command==='workspace_lock_release')return null;
    if(command==='list_configured_providers')return [{id:'openai',has_key:true}];
    if(command==='get_api_key')return 'independent-fixture';
    if(command==='git_list_commits'){
      if(f.gitFailure)throw f.gitFailure==='string'?'合成非Error读取失败':Error('合成Git读取失败');
      return {success:true,data:f.gitEmpty?[]:[{hash:'a'.repeat(40),shortHash:'aaaaaaa',subject:'合成提交',author:'Fixture',date:'2026-12-05T00:00:00Z',refs:'main'}],commit_list_summary:{limit:args.limit,returned_count:f.gitEmpty?0:1,has_more:!!f.gitMore,omitted_count_lower_bound:f.gitMore?1:0,truncated:false}};
    }
    if(command==='get_task_changes'){const report={runId:args.runId,comparison:'checkpoint-to-current',baselineStatus:'available',recordedFiles:2,comparedFiles:1,unchangedFiles:0,additions:1,deletions:1,countsExact:false,truncated:false,
      files:[{path:'src/main.ts',status:'modified',before:'const pc = 1;\n',after:'const pc = 2;\n',additions:1,deletions:1,truncated:false,reason:null},
        {path:'binary.dat',status:'unavailable',before:null,after:null,additions:null,deletions:null,truncated:false,reason:'二进制文件无法逐行比较'}],
      reviewTargets:[{path:'src/main.ts',beforeFingerprint:'sha256:'+'a'.repeat(64),currentFingerprint:'sha256:'+'b'.repeat(64)}]};
      if(f.singleFile){report.files=report.files.slice(0,1);report.recordedFiles=1;report.countsExact=true;}return report;
    }
    if(command==='review_checkpoint')return {runId:args.runId,action:args.action,paths:['src/main.ts'],cleanupWarnings:[],remaining:null};
    if(command==='plugin:dialog|open')return f.cancelPicker?null:'D:/fixture/local-files';
    if(command==='local_file_browser'){
      const r=args.request;
      if(r.action==='open')return {root:'D:/fixture/local-files',token:'fixture-grant',path:'',entries:[{name:'nested',path:'nested',directory:true},{name:'demo.ts',path:'demo.ts',directory:false},{name:'image.png',path:'image.png',directory:false}],omitted:false};
      if(r.action==='list' && !r.path && f.manyFiles) return {path:'',omitted:false,entries:[
        {name:'nested',path:'nested',directory:true},
        ...Array.from({length:200},(_,i)=>({name:'large-'+i+'.ts',path:'large-'+i+'.ts',directory:false})),
      ]};
      if(r.action==='list')return {path:r.path,entries:f.emptyDirectory?[]:r.path?[{name:'inside.md',path:'nested/inside.md',directory:false}]:[{name:'nested',path:'nested',directory:true},{name:'demo.ts',path:'demo.ts',directory:false}],omitted:!!f.omittedDirectory};
      if(r.action==='readPage'){
        const text='export const localPreview = true;\n';
        return {text,offset:0,next:null,totalBytes:new TextEncoder().encode(text).length,revision:'d'.repeat(64)};
      }
      if(r.action==='read'){if(f.failFile){const raw=f.failFile==='string';f.failFile=false;throw raw?'合成非Error文件故障':Error('合成文件暂不可读');}
        return {path:r.path,kind:r.path.endsWith('.png')?'image':'text',content:r.path.endsWith('.png')?'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=':'const localPreview = true;\n',truncated:false};}
      return {};
    }
    return old(command,args);
  };window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
}
const report={status:'running',checks:[],errors:[],external:[],scope:'真实PC React入口/Chrome和独立合成IPC；原生文件读取由Rust专项另验'};
const browser=await chromium.launch({headless:true,channel:'chrome'});
const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();report.external.push(route.request().url());return route.abort();});
await context.addInitScript({content:'('+interactionBackendFixture.toString()+')();('+supplement.toString()+')();'});
const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>report.errors.push(error.message));
let phase='startup';const progress=setInterval(()=>{void writeFile(path.join(out,'phase.json'),JSON.stringify({phase,at:new Date().toISOString()}));},5000);
const directory = process.argv.includes('--directory');
const visual = directory || process.argv.includes('--visual');
const six = visual || process.argv.includes('--workbench-six');
if (!six) await page.coverage.startJSCoverage({resetOnNavigation:false});
try{
  await page.goto(origin);const input=page.locator('#chatInput.cg-composer-editor');await input.waitFor();
  if (visual) {
    const { checkConversationLayout } = await import('./conversation-layout-checks.mjs');
    await checkConversationLayout(page, out, { directoryOnly: directory });
    if (directory) report.checks.push('工作面板双栏切换、会话目录、消息跳转、分页与焦点返回');
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.external, []);
    report.status='passed';
  } else {
  if (process.argv.includes('--workbench-six')) await page.getByText('本轮变更与审查',{exact:true}).click();
  await page.getByRole('button',{name:'src/main.ts',exact:true}).waitFor();
  if (process.argv.includes('--workbench-six')) {
    await checkWorkbenchSix(page, out);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.external, []);
    report.status='passed';
    report.checks.push('工作台主题、目录、双栏批注、剪贴板与审批');
  } else {
  await page.screenshot({path:path.join(out,'pc-chat.png')});
  const slots=await page.locator('.cg-composer-toolbar > .ctrl-grp').evaluateAll(nodes=>nodes.map(node=>node.className));
  assert.ok(slots.includes('ctrl-grp ctrl-models'));
  assert.equal(await page.locator('.ctrl-models .agent-select').count(),0);
  await input.fill('整理本地历史加载问题');await page.getByRole('button',{name:'增强提示词',exact:true}).click();
  await page.getByRole('button',{name:'采用增强',exact:true}).click();assert.match(await input.inputValue(),/## 任务目标/);
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByRole('button',{name:'撤销增强',exact:true}).click();
  assert.equal(await input.inputValue(),'整理本地历史加载问题');report.checks.push('PC共用输入槽位与增强预览/采用/撤销，模型后无Agent空白选择框');
  await page.getByRole('button',{name:'添加内容',exact:true}).click();await page.getByRole('combobox',{name:'选择自定义 Agent',exact:true}).click();
  await page.getByRole('option',{name:'合成审查',exact:true}).click();await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'添加内容',exact:true}).click();await page.getByRole('combobox',{name:'选择自定义 Agent',exact:true}).click();await page.getByRole('option',{name:'无描述审查',exact:true}).click();await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'添加内容',exact:true}).click();await page.getByRole('combobox',{name:'选择自定义 Agent',exact:true}).click();await page.getByRole('option',{name:'不使用自定义 Agent',exact:true}).click();await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'src/main.ts',exact:true}).hover();await page.locator('.cg-change-hover').waitFor();
  await page.getByRole('button',{name:'src/main.ts',exact:true}).click();await page.getByRole('dialog').waitFor();
  assert.match(await page.getByRole('dialog').innerText(),/const pc = 2/);
  await page.getByRole('button',{name:'保留此文件',exact:true}).click();await page.getByRole('button',{name:'确认保留',exact:true}).click();
  await page.getByRole('status').filter({hasText:'已保留 1 个记录文件'}).waitFor();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();report.checks.push('PC结果末尾Hover与对话内全屏复用审查，保留操作携带真实指纹合同');
  await page.getByRole('button',{name:'收起工作面板',exact:true}).click();await page.getByRole('button',{name:'展开工作面板',exact:true}).click();
  const gitTab=page.getByRole('tab',{name:'Git 历史',exact:true});await gitTab.focus();await page.keyboard.press('End');await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowLeft');
  await page.getByRole('tab',{name:'Git 历史',exact:true}).waitFor();assert.equal(await page.getByRole('tab',{name:'变更审查',exact:true}).count(),0);
  await page.getByText('合成提交',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__interactionBackend.gitFailure=true;});await page.getByRole('button',{name:'刷新 Git 历史'}).click();await page.getByRole('alert').filter({hasText:'合成Git读取失败'}).waitFor();
  await page.evaluate(()=>{window.__interactionBackend.gitFailure='string';});await page.getByRole('button',{name:'刷新 Git 历史'}).click();await page.getByRole('alert').filter({hasText:'合成非Error读取失败'}).waitFor();
  await page.evaluate(()=>{Object.assign(window.__interactionBackend,{gitFailure:false,gitEmpty:true});});await page.getByRole('button',{name:'刷新 Git 历史'}).click();await page.getByText('暂无提交历史。',{exact:true}).waitFor();
  await page.evaluate(()=>{Object.assign(window.__interactionBackend,{gitEmpty:false,gitMore:true});});await page.getByRole('button',{name:'刷新 Git 历史'}).click();await page.getByRole('button',{name:'加载更多提交'}).click();
  await page.waitForFunction(()=>window.__interactionBackend.layerCalls.some(call=>call.command==='git_list_commits'&&call.args.limit===150));
  await page.getByRole('tab',{name:'本机文件',exact:true}).click();
  await page.evaluate(()=>{window.__interactionBackend.cancelPicker=true;});await page.getByRole('button',{name:'选择目录',exact:true}).click();
  await page.evaluate(()=>{window.__interactionBackend.cancelPicker=false;});
  await page.getByRole('button',{name:'选择目录',exact:true}).click();await page.getByRole('button',{name:'demo.ts',exact:true}).click();
  await page.getByRole('dialog').waitFor();assert.match(await page.getByRole('dialog').innerText(),/const localPreview = true/);
  const boxes=await page.getByRole('dialog').evaluate(element=>{const a=element.getBoundingClientRect(),b=document.querySelector('.chat').getBoundingClientRect();return {left:a.left,right:a.right,chatLeft:b.left,chatRight:b.right};});
  assert.ok(boxes.left>=boxes.chatLeft-1&&boxes.right<=boxes.chatRight+1);
  await page.screenshot({path:path.join(out,'local-file.png')});
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));
  await page.getByRole('button',{name:'复制文件路径',exact:true}).click();await page.getByRole('status').filter({hasText:'剪贴板不可用'}).waitFor();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('fixture');}}}));
  await page.getByRole('button',{name:'复制文件路径',exact:true}).click();await page.getByRole('status').filter({hasText:'复制失败'}).waitFor();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{}}}));
  await page.getByRole('button',{name:'复制文件路径',exact:true}).click();await page.getByRole('status').filter({hasText:'路径已复制'}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>window.__workbenchPC.snapshot().workspacePath),'D:/fixture/interaction-project');
  await page.getByRole('button',{name:'image.png',exact:true}).click();await page.getByRole('dialog').locator('img').waitFor();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await page.evaluate(()=>{window.__interactionBackend.failFile=true;});await page.getByRole('button',{name:'demo.ts',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'合成文件暂不可读'}).waitFor();await page.getByRole('button',{name:'demo.ts',exact:true}).click();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await page.evaluate(()=>{window.__interactionBackend.failFile='string';});await page.getByRole('button',{name:'demo.ts',exact:true}).click();await page.getByRole('alert').filter({hasText:'合成非Error文件故障'}).waitFor();
  await page.getByRole('button',{name:'nested',exact:true}).click();await page.getByRole('button',{name:'inside.md',exact:true}).waitFor();
  await page.getByRole('button',{name:'返回上级目录',exact:true}).click();await page.getByRole('button',{name:'demo.ts',exact:true}).waitFor();
  await page.evaluate(()=>{Object.assign(window.__interactionBackend,{emptyDirectory:true,omittedDirectory:true});});await page.getByRole('button',{name:'刷新文件列表',exact:true}).click();
  await page.getByText('目录为空，或仅包含链接文件。',{exact:true}).waitFor();await page.getByText('目录较大，仅展示部分文件；请进入子目录浏览。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭目录',exact:true}).click();await page.getByRole('button',{name:'选择本机目录',exact:true}).click();
  phase='legacy-inline';await page.evaluate(()=>window.__workbenchPC.showLegacy(true));await page.locator('.legacy-review-fixture').getByText('比较任务',{exact:true}).waitFor();
  await page.locator('.legacy-review-fixture .task-change-file summary').first().click();assert.match(await page.locator('.legacy-review-fixture').innerText(),/const pc = 2/);
  phase='legacy-docked';await page.evaluate(()=>{window.__interactionBackend.singleFile=true;window.__workbenchPC.showLegacy('docked');});await page.locator('.legacy-review-fixture .task-change-open').waitFor();
  phase='archive';await page.evaluate(()=>window.__workbenchPC.showLegacy(false));
  await page.evaluate(()=>{const current=window.__workbenchPC.snapshot();window.__workbenchPC.set({sessions:{...current.sessions,work:current.sessions.work.map(item=>item.id==='pc-layers'?{...item,archivedAt:'2026-12-05T00:00:00Z'}:item)}});});
  await page.getByPlaceholder('此会话已归档，请先恢复后继续',{exact:true}).waitFor();
  report.checks.push('只读本机文件与图片在对话内预览，目录导航/错误恢复保留项目绑定');
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.status='passed';
  }
  }
}catch(error){report.status='failed';report.failure=String(error);report.diagnostics=await page.evaluate(()=>({calls:window.__interactionBackend.layerCalls.filter(item=>['review_checkpoint','workspace_lock_acquire','workspace_lock_release'].includes(item.command)),changes:[...document.querySelectorAll('.task-changes')].map(node=>node.innerText),dialog:document.querySelector('.cg-file-dialog')?.innerText}));await page.screenshot({path:path.join(out,'failure.png')});process.exitCode=1;}
finally{phase='coverage-and-cleanup';if (!six) await writeFile(path.join(out,'coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));clearInterval(progress);await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
