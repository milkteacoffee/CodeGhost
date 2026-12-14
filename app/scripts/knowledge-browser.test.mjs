import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
assert.ok(executable, '需要独立Chromium路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const evidenceRoot = fileURLToPath(new URL('../../.dgb-local/knowledge-layer-20261028/browser/', import.meta.url));
mkdirSync(evidenceRoot, { recursive: true });
const evidence = mkdtempSync(path.join(evidenceRoot, 'attempt-'));
const require = createRequire(process.env.CODEGHOST_PLAYWRIGHT_PACKAGE || new URL('../../.dgb-local/browser-runtime/package.json', import.meta.url));
const { chromium } = require('playwright');
const instance = await chromium.launch({ executablePath: executable, headless: true });
const page = await instance.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const results = [];
async function browser(...args) {
  switch (args[0]) {
    case '--executable-path': await page.goto(base); return '';
    case 'wait': await page.locator(args[1]).waitFor(); return '';
    case 'click': await page.locator(args[1]).click(); return '';
    case 'fill': await page.locator(args[1]).fill(args[2]); return '';
    case 'eval': return page.evaluate(args[1]);
    case 'set': await page.setViewportSize({ width: Number(args[2]), height: Number(args[3]) }); return '';
    case 'screenshot': await page.screenshot({ path: args[1], fullPage: false }); return '';
    case 'snapshot': return page.locator('body').innerText();
    case 'close': await instance.close(); return '';
    default: throw Error('unsupported browser test operation');
  }
}
async function check(label, body) {
  const result = await browser('eval', '(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));' + body + ';return "passed"})()');
  assert.match(result, /passed/); results.push(label); console.log('PASS: ' + label);
}
async function clickText(text) {
  await check('点击 ' + text, 'const button=[...document.querySelectorAll("#knowledge-fixture button")].find(button=>button.textContent.trim()===' + JSON.stringify(text) + ');check(button&&!button.disabled,"按钮可用");button.click()');
}
try {
  await browser('--executable-path');
  await browser('wait', '#chatInput');
  await check('挂载真实知识组件，宿主调用明确为离线夹具', String.raw`
    const {default:react}=await import('/node_modules/.vite/deps/react.js');
    const {default:{createRoot}}=await import('/node_modules/.vite/deps/react-dom_client.js');
    const {KnowledgeSettings}=await import('/src/components/KnowledgeSettings.tsx');
    const host=document.createElement('div');host.id='knowledge-fixture';host.style.cssText='position:fixed;inset:0;z-index:100000;background:var(--canvas);display:flex;justify-content:center;padding:12px';document.body.append(host);
    const revision={sha256:'hash-1',modifiedNs:'1',workspaceIdentity:'workspace-hash',directoryIdentity:'directory-hash',fileIdentity:'file-hash'};
    const documentFixture={path:'.codeghost/knowledge/architecture.md',title:'界面与编排分层',category:'decision',content:'外部原始版本',revision,metadataInferred:false};
    const fixture={docs:[documentFixture],writes:0,calls:[],failSave:false,failList:false,root:createRoot(host)};
    fixture.render=(workspacePath='D:/isolated-knowledge-fixture')=>fixture.root.render(react.createElement('div',{className:'modal modal-settings'},react.createElement('div',{className:'settings-content',style:{overflowY:'auto'}},react.createElement(KnowledgeSettings,{key:workspacePath,workspacePath,messages:[{role:'user',text:'项目约定：所有诊断必须明确展示失败和未验证状态。'},{role:'assistant',text:'架构决策：这条模型猜测不应自动沉淀。'}]}))));
    window.__TAURI_INTERNALS__={...window.__TAURI_INTERNALS__,invoke:async(command,args)=>{
      if(command!=='knowledge_operation')return null;
      const request=args.request;fixture.calls.push(request.operation);
      if(request.operation==='list'){if(fixture.failList)throw Error('显式列表失败');return {items:fixture.docs,total:fixture.docs.length,returned:fixture.docs.length,omitted:0,offset:0,nextOffset:null,skipped:[],note:'离线宿主夹具'};}
      if(request.operation==='read')return structuredClone(fixture.docs.find(item=>item.path===request.path));
      if(request.operation==='search')return {items:fixture.docs,total:fixture.docs.length,returned:fixture.docs.length,omitted:0,sourceFiles:fixture.docs.length,ignored:0,skipped:[],omittedTerms:0,note:'离线宿主夹具'};
      if(fixture.failSave)throw Error('显式保存失败');
      if(request.operation==='update'){
        const latest=fixture.docs.find(item=>item.path===request.path);
        if(!latest||latest.revision.sha256!==request.expected.sha256)return {status:'conflict',latest:latest??null,error:'外部编辑已改变文件'};
        fixture.writes++;const saved={...latest,...request.draft,revision:{...latest.revision,sha256:'saved-'+fixture.writes,modifiedNs:String(fixture.writes+2)}};fixture.docs=[saved];return {status:'saved',document:structuredClone(saved)};
      }
      if(request.operation==='create'){fixture.writes++;const saved={...documentFixture,...request.draft,path:'.codeghost/knowledge/new.md',revision:{...revision,sha256:'created-'+fixture.writes}};fixture.docs.push(saved);return {status:'saved',document:structuredClone(saved)};}
      throw Error('不支持的夹具操作');
    }};
    fixture.react=react;fixture.createRoot=createRoot;fixture.host=host;window.knowledgeFixture=fixture;fixture.render();
  `);
  await browser('wait', '.knowledge-list-item');
  await browser('click', '.knowledge-list-item');
  await browser('fill', '[aria-label="知识正文"]', '本地草稿：保留任务编排边界。');
  await check('外部编辑在保存前发生', 'const fixture=window.knowledgeFixture;fixture.docs[0]={...fixture.docs[0],content:"外部最新版本：保留只读边界。",revision:{...fixture.docs[0].revision,sha256:"hash-2",modifiedNs:"2"}};check(fixture.writes===0,"没有静默写入")');
  await clickText('确认保存知识');
  await browser('wait', '.knowledge-conflict');
  await check('冲突保留本地草稿与最新版本', 'check(document.querySelector("[aria-label=知识正文]").value.includes("本地草稿"),"保留草稿");check(document.querySelector("[aria-label=知识最新版本]").textContent.includes("外部最新版本"),"显示最新版本");check(window.knowledgeFixture.writes===0,"冲突不写入")');
  for (const theme of ['dark', 'light']) {
    await browser('eval', 'document.documentElement.dataset.theme=' + JSON.stringify(theme));
    for (const width of [1280, 760, 390]) {
      await browser('set', 'viewport', String(width), '800');
      await check('知识冲突界面 ' + theme + ' ' + width, 'const panel=document.querySelector("#knowledge-fixture .settings-content");check(panel.scrollWidth<=panel.clientWidth+2,"内容不横溢");for(const button of panel.querySelectorAll("button")){if(!button.clientWidth)continue;check(button.scrollWidth<=button.clientWidth+2,"按钮不挤压："+button.textContent)};check(document.querySelector(".knowledge-conflict"),"冲突不隐藏")');
      await browser('screenshot', path.join(evidence, 'conflict-' + theme + '-' + width + '.png'));
      await page.locator('.knowledge-conflict').scrollIntoViewIfNeeded();
      await browser('screenshot', path.join(evidence, 'conflict-detail-' + theme + '-' + width + '.png'));
    }
  }
  await browser('set', 'viewport', '1280', '800');
  await clickText('保留草稿，手动合并');
  await check('重基准不自动覆盖', 'check(window.knowledgeFixture.writes===0,"没有写入");check(document.querySelector(".knowledge-baseline pre").textContent.includes("外部最新版本"),"最新版本仍在保存基准中")');
  await browser('fill', '[aria-label="知识正文"]', '本地草稿：保留任务编排边界。\n外部最新版本：保留只读边界。');
  await clickText('确认保存知识');
  await check('手动合并后保存两份内容', 'check(window.knowledgeFixture.writes===1,"仅确认后写入一次");check(window.knowledgeFixture.docs[0].content.includes("本地草稿")&&window.knowledgeFixture.docs[0].content.includes("外部最新版本"),"两份修改均保留")');
  await browser('fill', '[aria-label="知识正文"]', '失败后仍保留的草稿');
  await browser('eval', 'window.knowledgeFixture.failSave=true');
  await clickText('确认保存知识');
  await check('保存失败不丢草稿、不自动重试', 'check(document.querySelector("[aria-label=知识正文]").value==="失败后仍保留的草稿","草稿保留");check(document.querySelector(".knowledge-editor").textContent.includes("未自动重试"),"失败可见");check(window.knowledgeFixture.writes===1,"未新增写入")');
  await check('关闭重开组件保留草稿（只在当前进程内存）', 'const fixture=window.knowledgeFixture;fixture.root.unmount();fixture.root=fixture.createRoot(fixture.host);fixture.render();');
  await browser('wait', '[aria-label="知识正文"]');
  await check('重新打开后草稿仍在', 'check(document.querySelector("[aria-label=知识正文]").value==="失败后仍保留的草稿","跨页面保留草稿")');
  await clickText('新建知识');
  await browser('wait', '.knowledge-alert:has(button)');
  await clickText('继续编辑草稿');
  await check('取消切换不丢草稿', 'check(document.querySelector("[aria-label=知识正文]").value==="失败后仍保留的草稿","取消保留")');
  await browser('eval', 'window.knowledgeFixture.failSave=false;window.knowledgeFixture.docs=[]');
  await clickText('确认保存知识');
  await browser('wait', '.knowledge-conflict');
  await check('外部删除只提示冲突，不自动重建', 'check(document.querySelector(".knowledge-conflict").textContent.includes("转为新建草稿"),"提供明确另存入口");check(window.knowledgeFixture.writes===1,"未自动重建")');
  await clickText('提取知识候选');
  await check('候选提取不写入，模型推测不成为事实', 'check(document.querySelectorAll(".knowledge-candidate").length===1,"仅用户明确约定");check(window.knowledgeFixture.writes===1,"没有静默沉淀")');
  await clickText('检查并编辑候选');
  await clickText('放弃草稿并切换');
  await check('候选只进入编辑草稿', 'check(document.querySelector("[aria-label=知识正文]").value.includes("项目约定"),"候选可编辑");check(window.knowledgeFixture.writes===1,"尚未保存")');
  await browser('eval', 'window.knowledgeFixture.failList=true');
  await clickText('确认保存知识');
  await check('保存成功但刷新失败，不恢复已过期草稿', 'check(window.knowledgeFixture.writes===2,"已保存");check(document.querySelector(".knowledge-editor-heading").textContent.includes("未改动"),"保持已保存状态");check(document.querySelector(".knowledge-alert").textContent.includes("已保存"),"列表失败独立披露")');
  await check('知识审批组件只确认当前一份', 'const fixture=window.knowledgeFixture;fixture.root.unmount();fixture.root=fixture.createRoot(fixture.host);const {ModalApproval}=await import("/src/components/ModalApproval.tsx");fixture.approvals=0;fixture.root.render(fixture.react.createElement(ModalApproval,{pending:{toolName:"write_knowledge",summary:"保存长期项目知识",highRisk:true,detail:"明确候选正文"},onApprove:()=>fixture.approvals++,onReject(){},onApproveAll:()=>{throw Error("不得批量批准")}}));');
  await browser('wait', '.approval-modal');
  await check('知识确认不提供全部放行', 'const modal=document.querySelector(".approval-modal");check(!modal.textContent.includes("全部放行"),"无批量批准");check(modal.textContent.includes("确认保存这一份"),"当前候选确认")');
  await browser('screenshot', path.join(evidence, 'knowledge-approval.png'));
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ boundary: '真实React组件，隔离Chromium与显式宿主夹具；不是Tauri桌面、真实Provider或新手验收', results }, null, 2));
  console.log('Evidence: ' + evidence);
} catch (error) {
  try { writeFileSync(path.join(evidence, 'failure.txt'), await browser('snapshot')); await browser('screenshot', path.join(evidence, 'failure.png')); } catch {}
  throw error;
} finally { writeFileSync(path.join(evidence, 'page-errors.json'), JSON.stringify(errors)); await browser('close'); }
