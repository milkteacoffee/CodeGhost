import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
assert.ok(cli && executable, '设置独立浏览器 CLI 与 Chromium 路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const evidenceRoot = fileURLToPath(new URL('../../.dgb-local/interface-refinement-20261028/browser/', import.meta.url));
mkdirSync(evidenceRoot, { recursive: true });
const evidence = mkdtempSync(path.join(evidenceRoot, 'attempt-'));
const session = 'codeghost-interface-' + process.pid;
const results = [];
const pages = ['general', 'models', 'usage', 'diagnostics', 'about', 'generation', 'agent', 'language', 'mcp', 'search', 'shortcuts'];

function browser(...args) {
  if (args[0] === 'click') browser('scrollintoview', args[1]);
  if (args[0] === '--executable-path') {
    const descriptor = openSync(path.join(evidence, 'launch.log'), 'w');
    try {
      const result = spawnSync(cli, ['--session', session, '--pin-tab', ...args], {
        timeout: 45000, windowsHide: true, stdio: ['ignore', descriptor, descriptor],
      });
      assert.equal(result.status, 0, result.error?.message || readFileSync(path.join(evidence, 'launch.log'), 'utf8'));
      return '';
    } finally { closeSync(descriptor); }
  }
  const result = spawnSync(cli, ['--session', session, '--pin-tab', ...args], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(result.status, 0, args[0] + ': ' + (result.error?.message || result.stderr || result.stdout));
  return result.stdout;
}

function check(label, body) {
  const output = browser('eval', '(async()=>{const check=(condition,message)=>{if(!condition)throw Error(message)};'
    + 'await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));' + body + ';return "passed"})()');
  assert.match(output, /passed/);
  results.push(label);
  console.log('PASS: ' + label);
}

function layout(label) {
  check(label,

    'const modal=document.querySelector(".modal-settings");'
    + 'const box=modal.getBoundingClientRect(),panel=document.querySelector(".settings-content");'
    + 'check(box.left>=0&&box.top>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,"弹窗边界");'
    + 'check(panel.scrollWidth<=panel.clientWidth+2,"设置内容横向溢出");'
    + 'check(document.documentElement.scrollWidth<=innerWidth+1,"页面横向溢出");'
    + 'check(document.querySelectorAll("[role=tab][aria-selected=true]").length===1,"唯一选中页");'
    + 'const failures=[];for(const button of modal.querySelectorAll(".btn,.settings-tabs button")){'
    + 'if(!button.getBoundingClientRect().width)continue;'
    + 'if(button.scrollWidth>button.clientWidth+2)failures.push(button.textContent.trim());}'
    + 'check(!failures.length,"按钮文字挤压："+failures.join("、"));'
    + 'for(const head of panel.querySelectorAll(".settings-section-head")){const next=head.nextElementSibling;'
    + 'check(!head.firstElementChild||Math.abs(head.firstElementChild.getBoundingClientRect().left-head.getBoundingClientRect().left)<=2,"分组标题偏离左对齐");'
    + 'if(next)check(head.getBoundingClientRect().bottom<=next.getBoundingClientRect().top+1,"标题与下方内容重叠");}'
    + 'check(![...modal.querySelectorAll(".tooltip-inline")].some(item=>/ i$/.test(item.textContent)),"裸字母i");'
    + 'for(const trigger of modal.querySelectorAll(".setting-tip-trigger,.tooltip-inline"))'
    + 'check(trigger.querySelector("use")?.getAttribute("href")==="#i-info","帮助图标缺失");');
}

try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '#chatInput');
  check('全新首页只有输入框', 'check(document.querySelector(".chat--first-conversation"),"首次输入页");'
    + 'check(!document.querySelector(".sidebar-column,.review-column,.chat-head,.empty-hints"),"不显示旁栏与历史");');
  check('隔离浏览器写入纯布局样例，无真实模型与凭据',
    'localStorage.setItem("codeghost.sessions",JSON.stringify({work:[{id:"interface-fixture",title:"界面布局验证",'
    + 'model:"fixture",time:"2026-10-28",status:"done",badge:["done","已完成"],meta:"离线布局样例",chips:[],files:[],messages:['
    + '{id:"user-1",t:"user",text:"检查布局与阅读层级。"},{id:"reply-1",t:"text",text:"已保留结果与操作入口。\\n\\n这是隔离浏览器样例，不是真实开发验收。"}]}]}));');
  browser('reload');
  browser('wait', '[aria-label="打开设置"]');
  browser('click', '[aria-label="打开设置"]');
  browser('click', '[aria-label="高级功能"]');
  browser('set', 'viewport', '1280', '800');
  browser('click', '#settings-tab-agent');
  for (const label of ['新建斜杠命令', '新建 Hook', '新建自定义 Agent']) {
    check('新增表单：' + label, 'const button=document.querySelector(' + JSON.stringify('button[aria-label="' + label + '"]') + ');'
      + 'check(button,"操作入口");button.click();');
  }
  for (const [width, height] of [[1280, 800], [1024, 640], [760, 600], [620, 650], [390, 700]]) {
    browser('set', 'viewport', String(width), String(height));
    for (const page of pages) {
      browser('click', '#settings-tab-' + page);
      layout(page + ' ' + width + '×' + height);
      check('切页滚动复位 ' + page + ' ' + width, 'check(document.querySelector(".settings-content").scrollTop===0,"旧页滚动未复位");');
      if (['general', 'generation', 'agent', 'mcp'].includes(page)) {
        browser('mouse', 'move', '2', '2');
        browser('eval', 'document.activeElement?.blur()');
        browser('screenshot', path.join(evidence, page + '-dark-' + width + '.png'));
      }
      check('滚动到页末 ' + page + ' ' + width,
        'const panel=document.querySelector(".settings-content");panel.scrollTop=panel.scrollHeight;'
        + 'check(panel.getBoundingClientRect().height>100,"内容区可读高度");');
    }
  }
  browser('set', 'viewport', '1280', '800');
  for (const theme of ['light', 'minimal']) {
    check('主题切换 ' + theme, 'document.querySelector("#app").dataset.theme=' + JSON.stringify(theme));
    for (const page of ['general', 'generation', 'agent', 'mcp']) {
      browser('click', '#settings-tab-' + page);
      layout(page + ' ' + theme);
      browser('mouse', 'move', '2', '2');
      browser('eval', 'document.activeElement?.blur()');
      browser('screenshot', path.join(evidence, page + '-' + theme + '.png'));
    }
  }
  browser('click', '#settings-tab-general');
  check('键盘分类导航', 'document.querySelector("#settings-tab-general").focus();');
  browser('press', 'ArrowDown');
  check('方向键选择模型', 'check(document.querySelector("#settings-tab-models").getAttribute("aria-selected")==="true","方向键");');
  browser('press', 'End');
  check('End选择末页', 'check(document.querySelector("#settings-tab-shortcuts").getAttribute("aria-selected")==="true","End");');
  browser('press', 'Home');
  check('Home回到通用', 'check(document.querySelector("#settings-tab-general").getAttribute("aria-selected")==="true","Home");');
  browser('click', '#settings-tab-agent');
  browser('click', '[aria-label="高级功能"]');
  check('收起高级设置不留下孤立页', 'check(!document.querySelector("#settings-tab-agent"),"隐藏进阶分类");'
    + 'check(document.querySelector("#settings-tab-general").getAttribute("aria-selected")==="true","返回通用");');
  browser('click', '[aria-label="关闭窗口"]');
  browser('click', '[aria-label="展开会话侧栏"]');
  browser('click', '.session-item');
  check('主会话显示最终答复', 'check(document.querySelector(".task-result-heading strong")?.textContent==="最终答复","最终答复层级");');
  browser('set', 'viewport', '1024', '640');
  browser('mouse', 'move', '2', '2');
  browser('eval', 'document.activeElement?.blur()');
  browser('screenshot', path.join(evidence, 'main-1024.png'));
  browser('click', '[aria-label="打开模型中心"]');
  browser('wait', '.paste-config-advanced > summary');
  browser('click', '.paste-config-advanced > summary');
  browser('wait', '.modal-models');
  for (const width of [1280, 620, 390]) {
    browser('set', 'viewport', String(width), '720');
    check('模型中心 ' + width, 'const modal=document.querySelector(".modal-lg"),box=modal.getBoundingClientRect();'
      + 'check(box.left>=0&&box.right<=innerWidth+1,"模型中心边界");'
      + 'check(document.querySelector(".modal-models").scrollWidth<=document.querySelector(".modal-models").clientWidth+2,"模型中心溢出");');
    browser('screenshot', path.join(evidence, 'models-' + width + '.png'));
  }
  browser('click', '[aria-label="关闭模型中心"]');
  browser('eval', 'window.dispatchEvent(new Event("codeghost:command-palette"))');
  browser('wait', '.command-palette');
  for (const width of [1280, 620, 390]) {
    browser('set', 'viewport', String(width), '720');
    check('命令面板 ' + width, 'const modal=document.querySelector(".command-palette"),box=modal.getBoundingClientRect();'
      + 'check(box.left>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,"命令面板边界");'
      + 'check(modal.scrollWidth<=modal.clientWidth+2,"命令面板横向溢出");'
      + 'for(const button of modal.querySelectorAll(".command-item"))check(button.scrollWidth<=button.clientWidth+2,"命令项文字溢出");');
    browser('screenshot', path.join(evidence, 'commands-' + width + '.png'));
  }
  browser('press', 'Escape');
  check('读取、编写、执行与最终答复离线样例', String.raw`
    const {createActivityStore}=await import('/src/api/agentActivity.ts');
    let clock=1000;const store=createActivityStore(()=>clock+=100);
    const trace=store.begin('interface-output','D:/interface-fixture');
    for(const name of ['read_file','write_file'])for(const file of ['src/main.ts','src/very-long-module-name-for-ui-boundary.ts']){
      const call={name,arguments:{path:file,content:'layout fixture'}};
      trace.toolStarted(call);trace.toolFinished(call,{success:true});
    }
    const command={name:'exec_command',arguments:{cmd:'node',args:['--test'],cwd:'D:/interface-fixture'}};
    trace.toolStarted(command);trace.toolFinished(command,{success:false,error:'fixture failure',result:{exit_code:1,stdout:'fail 1',stderr:'Expected 4, received 5'}});
    trace.toolStarted(command);trace.toolFinished(command,{success:true,result:{exit_code:0,stdout:'pass 3',stderr:''}});
    trace.finish('done','验证通过');
    localStorage.setItem('codeghost.sessions',JSON.stringify({work:[{id:'interface-output',title:'结果与操作布局样例',model:'fixture',time:'2026-10-28',
      status:'done',badge:['done','已完成'],meta:'离线布局样例，不是真实模型验收',chips:[],files:[],messages:[
      {id:'user-layout',t:'user',text:'修复计算并验证。'},
      {id:'activity-layout',t:'activity',activity:store.get('interface-output')},
      {id:'result-layout',t:'text',text:'已修复计算结果。\n\n| 检查 | 结果 |\n| --- | --- |\n| 边界值 | 通过 |',
       artifacts:[{id:'change:main',kind:'change',path:'src/main.ts',title:'src/main.ts',status:'ok',preview:'code'}],
       verification:{status:'passed',command:'node --test',exitCode:0,attempts:2,repairRounds:1},
       usage:{inputTokens:1000,outputTokens:200},durationMs:6000}]}]}));`);
  browser('reload');
  browser('wait', '[aria-label="展开会话侧栏"]');
  browser('click', '[aria-label="展开会话侧栏"]');
  browser('wait', '.session-item');
  browser('click', '.session-item');
  browser('wait', '.task-result-heading');
  check('已恢复的失败过程默认收起，成果与用量轻量展示',
    'check(document.querySelector(".development-process-toggle").getAttribute("aria-expanded")==="false","成功后的历史过程默认收起");'
    + 'check(document.querySelector(".development-history-failures")?.textContent.includes("历史失败 1"),"保留历史失败数量");'
    + 'check(!document.querySelector(".task-artifacts-details").open,"成功文件默认收起");'
    + 'check(document.querySelector(".task-usage")&&!document.querySelector(".task-usage").open,"用量默认收起");'
    + 'check(document.querySelector(".task-result-heading strong").textContent==="最终答复","答复与过程区分");');
  browser('click', '.development-process-toggle');
  check('读写执行有独立SVG分类标记', 'for(const category of ["read","edit","run"])'
    + 'check(document.querySelector("[data-category="+category+"] .activity-category-mark use"),category+" 分类图标");');
  for (const width of [1280, 1024, 760]) {
    browser('set', 'viewport', String(width), '800');
    check('主会话成果与过程 ' + width, 'const chat=document.querySelector(".chat");'
      + 'check(chat.scrollWidth<=chat.clientWidth+2,"主会话横向溢出");'
      + 'for(const section of document.querySelectorAll(".assistant-conclusion,.development-activity"))'
      + 'check(section.scrollWidth<=section.clientWidth+2,"结果或过程内容溢出");');
    browser('screenshot', path.join(evidence, 'result-' + width + '.png'));
  }
  for (const toolName of ['exec_command', 'task_budget_continue']) {
    check('独立审批组件样例 ' + toolName, 'const {default:react}=await import("/node_modules/.vite/deps/react.js");'
      + 'const {default:{createRoot}}=await import("/node_modules/.vite/deps/react-dom_client.js");'
      + 'const {ModalApproval}=await import("/src/components/ModalApproval.tsx");'
      + 'const host=document.createElement("div");host.id="interface-approval-fixture";document.querySelector("#app").append(host);'
      + 'window.interfaceApproval=createRoot(host);window.interfaceApproval.render(react.createElement(ModalApproval,{pending:{toolName:'
      + JSON.stringify(toolName) + ',summary:"本地离线审批布局验证，不会实际执行命令或付费请求。",highRisk:true,detail:"node --test D:/interface-fixture/very-long-path-to-check-layout/main.test.mjs"},onApprove(){},onReject(){},onApproveAll(){}}));');
    browser('wait', '.approval-modal');
    for (const width of [1280, 620, 390]) {
      browser('set', 'viewport', String(width), '720');
      check('审批弹窗 ' + toolName + ' ' + width,
        'const modal=document.querySelector(".approval-modal"),box=modal.getBoundingClientRect();'
        + 'check(box.left>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,"审批弹窗边界");'
        + 'check(modal.scrollWidth<=modal.clientWidth+2,"审批横向溢出");'
        + 'for(const button of modal.querySelectorAll(".btn"))check(button.scrollWidth<=button.clientWidth+2,"审批按钮文字挤压");');
      browser('screenshot', path.join(evidence, 'approval-' + toolName + '-' + width + '.png'));
    }
    browser('eval', 'window.interfaceApproval.unmount();document.querySelector("#interface-approval-fixture").remove()');
  }
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ boundary: 'isolated Chromium, real components; not native desktop or Provider acceptance', results }, null, 2));
  console.log('Evidence: ' + evidence);
} catch (error) {
  try {
    writeFileSync(path.join(evidence, 'failure-snapshot.txt'), browser('snapshot', '-i'));
    writeFileSync(path.join(evidence, 'failure-page.json'), browser('eval', 'JSON.stringify({url:location.href,title:document.title,ready:document.readyState,body:document.body.innerHTML})'));
    writeFileSync(path.join(evidence, 'browser-errors.txt'), browser('errors'));
    browser('screenshot', path.join(evidence, 'failure.png'));
  } catch (captureError) { console.error(captureError.message); }
  throw error;
} finally { browser('close'); }
