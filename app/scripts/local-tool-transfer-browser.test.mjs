import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const cli=process.env.CODEGHOST_BROWSER_CLI;const executable=process.env.CODEGHOST_BROWSER_EXECUTABLE;
if(!cli||!executable)throw Error('设置独立浏览器CLI与Chrome路径');const base=process.env.CODEGHOST_PREVIEW_URL||'http://127.0.0.1:5173';assert.equal(new URL(base).hostname,'127.0.0.1');
const evidence=path.resolve('../.dgb-local/task-x-20261102/browser/run-'+Date.now());mkdirSync(evidence,{recursive:true});const session='codeghost-transfer-'+process.pid;const checks=[];let sequence=0;
function browser(...args){const log=path.join(evidence,'command-'+(++sequence)+'.log');const descriptor=openSync(log,'w');try{const result=spawnSync(cli,['--session',session,...args],{windowsHide:true,timeout:45000,stdio:['ignore',descriptor,descriptor]});if(result.error||result.status!==0)throw Error(args[0]+': '+(result.error?.message||readFileSync(log,'utf8')));return readFileSync(log,'utf8');}finally{closeSync(descriptor);}}
function evaluate(body){return browser('eval','(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};'+body+';return "passed"})()');}
function check(label,body){assert.match(evaluate(body),/passed/);checks.push(label);}
function click(name){browser('find','role','button','click','--name',name,'--exact');}
const section=number=>'.local-tool-transfer .local-tool-section:nth-of-type('+number+')';
try{
  browser('--executable-path',executable,'--allowed-domains','127.0.0.1','open',base);browser('wait','#chatInput');check('首次页无侧栏','check(!document.querySelector(".sidebar-column"),"sidebar hidden")');
  evaluate('window.dispatchEvent(new CustomEvent("codeghost:local-tool-transfer"))');browser('wait','.local-tool-transfer .local-tool-error');check('无原生能力不伪造导入','check(!document.querySelector(".local-tool-transfer .local-tool-section"),"no fabricated package")');click('关闭开放资产');browser('wait','.local-tool-library');click('返回对话');
  evaluate('const module=await import("/src/__tests__/local-tool-transfer.browser.tsx");module.mountLocalToolTransferFixture("export")');browser('wait','.local-tool-transfer .local-tool-section');
  check('StrictMode仅一次打开且样本默认排除','check(window.localToolTransferFixture.fixture.calls.filter(item=>item.command.endsWith("_begin")).length===1,"one begin");check(window.localToolTransferFixture.fixture.view.review.package.blobs.every(blob=>blob.content===null),"samples excluded");check(![...document.querySelectorAll(".local-tool-transfer input")].some(item=>item.checked),"no preauthorization")');
  check('实际JSON和仅元数据历史可审阅','check(document.querySelector(".local-tool-transfer pre").textContent.includes("codeghost-open-tool-v1"),"public format");check(document.querySelector(".local-tool-transfer").textContent.includes("不可恢复/执行"),"history boundary");check(document.querySelector(".local-tool-transfer .icon-btn svg use").getAttribute("href")==="#i-x","real close icon")');
  browser('check',section(1)+' > .local-tool-check:nth-of-type(2) input');
  check('样本选择改变先撤销旧预览确认','check(document.querySelector(".local-tool-transfer").textContent.includes("选择已变化"),"pending visible");check([...document.querySelectorAll(".local-tool-transfer button")].find(item=>item.textContent==="确认导出开放包与静态源码").disabled,"cannot export stale")');
  browser('check',section(1)+' > .local-tool-check:nth-of-type(4) input');click('更新实际导出预览');click('选择本次新空目录');
  browser('check',section(1)+' > .local-tool-check:last-of-type input');
  browser('screenshot',path.join(evidence,'desktop-export.png'));click('确认导出开放包与静态源码');
  check('二次确认后导出且锁释放','check(window.localToolTransferFixture.fixture.view.completed,"completed");check(window.localToolTransferFixture.fixture.leases===window.localToolTransferFixture.fixture.released,"lease released");check(document.querySelector(".local-tool-transfer").textContent.includes("本次成果与散列"),"artifact entry")');click('关闭开放资产');
  evaluate('const module=await import("/src/__tests__/local-tool-transfer.browser.tsx");module.mountLocalToolTransferFixture("import")');browser('wait','.local-tool-transfer .local-tool-section');
  check('导入需独立读取授权且缺失来源不执行','check([...document.querySelectorAll(".local-tool-transfer button")].find(item=>item.textContent==="选择开放包并隔离核验").disabled,"pick needs consent");check([...document.querySelectorAll(".local-tool-transfer button")].find(item=>item.textContent==="本机重验全部案例").disabled,"missing blobs block")');
  browser('check','.local-tool-transfer-binding:first-of-type input');
  evaluate('const input=document.querySelector(".local-tool-transfer-binding input");if(input&&!input.checked)input.click()');
  evaluate('await window.localToolTransferFixture.controller.action({kind:"bind",sha256:"c".repeat(64),confirmed:true});await window.localToolTransferFixture.controller.action({kind:"bind",sha256:"d".repeat(64),confirmed:true})');click('选择本次新空目录');
  evaluate('window.localToolTransferFixture.fixture.failedProof=true');click('本机重验全部案例');check('失败红色且无激活','check(document.querySelector(".local-tool-transfer .local-tool-error"),"failure visible");check(![...document.querySelectorAll(".local-tool-transfer button")].some(item=>item.textContent==="独立重验并登记新副本"),"no activate")');
  evaluate('window.localToolTransferFixture.fixture.failedProof=false');click('本机重验全部案例');
  check('本机通过绿色但仍需独立确认','check(document.querySelectorAll(".local-tool-transfer .local-tool-success").length===2,"green proofs");check([...document.querySelectorAll(".local-tool-transfer button")].find(item=>item.textContent==="独立重验并登记新副本").disabled,"independent consent")');
  browser('fill',section(3)+' label:first-of-type input','stock-new-copy');browser('fill',section(3)+' label:nth-of-type(2) input','独立迁移副本');
  check('未保存副本编辑不能复用通过状态','check(document.querySelector(".local-tool-transfer").textContent.includes("尚未保存"),"dirty visible");check([...document.querySelectorAll(".local-tool-transfer button")].find(item=>item.textContent==="本机重验全部案例").disabled,"dirty cannot verify")');click('保存新副本标识');click('本机重验全部案例');
  evaluate('document.querySelector(".local-tool-body").scrollTop=document.querySelector(".local-tool-body").scrollHeight');browser('screenshot',path.join(evidence,'import-proof.png'));
  browser('set','viewport','390','844');evaluate('document.querySelector(".local-tool-body").scrollTop=0');check('窄屏散列和JSON不横向溢出','check(document.documentElement.scrollWidth<=innerWidth,"page width");check(document.querySelector(".local-tool-body").scrollWidth<=document.querySelector(".local-tool-body").clientWidth,"body width")');browser('screenshot',path.join(evidence,'narrow-import.png'));
  browser('check',section(4)+' .local-tool-check input');click('独立重验并登记新副本');check('登记后关闭释放且无异常','check(window.localToolTransferFixture.fixture.view.completed,"activated");check(!window.localToolTransferFixture.errors.length,JSON.stringify(window.localToolTransferFixture.errors))');click('关闭开放资产');
  check('会话清理','check(window.localToolTransferFixture.fixture.calls.some(item=>item.command.endsWith("_close")),"closed")');
  writeFileSync(path.join(evidence,'results.json'),JSON.stringify({evidenceKind:'browser_fixture_not_tauri_provider_or_cross_machine',checks},null,2));console.log(JSON.stringify({passed:checks.length,checks},null,2));
}finally{browser('close');}
