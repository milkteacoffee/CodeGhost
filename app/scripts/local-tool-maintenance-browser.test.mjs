import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置独立浏览器 CLI 与 Chromium 路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const session = 'codeghost-maintenance-' + process.pid;
const evidence = path.resolve('../.dgb-local/task-w-20261101/browser/run-' + Date.now());
mkdirSync(evidence, { recursive: true });
const checks = []; let sequence = 0;
function browser(...args) {
  const log = path.join(evidence, 'command-' + (++sequence) + '.log'); const descriptor = openSync(log, 'w');
  try {
    const result = spawnSync(cli, ['--session', session, ...args], { windowsHide: true, timeout: 45000, stdio: ['ignore', descriptor, descriptor] });
    if (result.error || result.status !== 0) throw new Error(args[0] + ': ' + (result.error?.message || readFileSync(log, 'utf8')));
    return readFileSync(log, 'utf8');
  } finally { closeSync(descriptor); }
}
function evaluate(body) { return browser('eval', '(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};' + body + ';return "passed"})()'); }
function check(label, body) { assert.match(evaluate(body), /passed/); checks.push(label); }
function click(name) { browser('find', 'role', 'button', 'click', '--name', name, '--exact'); }
const section = number => '.local-tool-maintenance .local-tool-section:nth-of-type(' + number + ')';
function addCase(label, role) {
  browser('fill', section(2) + ' .local-tool-grid label:first-child input', label);
  browser('select', section(2) + ' .local-tool-grid label:nth-child(2) select', role);
  browser('check', section(2) + ' > .local-tool-check input'); click('选择案例文件');
}
try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base); browser('wait', '#chatInput');
  check('首次页仍不出现侧栏', 'check(!document.querySelector(".sidebar-column"),"sidebar hidden")');
  evaluate('window.dispatchEvent(new CustomEvent("codeghost:local-tool-maintenance",{detail:{registrationId:"a".repeat(64)}}))');
  browser('wait', '.local-tool-maintenance .local-tool-error');
  check('普通浏览器无原生能力时不伪造维护记录', 'check(!document.querySelector(".local-tool-maintenance .local-tool-section"),"no fabricated version");check(document.querySelector(".local-tool-error").textContent.length>0,"explicit native error")');
  click('关闭维护');
  browser('wait', '.local-tool-library'); click('返回对话');
  evaluate('const fixture=await import("/src/__tests__/local-tool-maintenance.browser.tsx");fixture.mountLocalToolMaintenanceFixture()');
  browser('wait', '.local-tool-maintenance .local-tool-section');
  check('StrictMode 仅开启一次且基线标识只读', 'check(window.localToolMaintenanceFixture.fixture.calls.filter(item=>item.command.endsWith("_begin")).length===1,"one begin");check(document.querySelector(".local-tool-rules .local-tool-grid label:nth-child(2) input").disabled,"tool id locked")');
  browser('fill', section(1) + ' textarea', '保持现有业务行为，只改可读名称并保存例外');
  browser('check', section(1) + ' fieldset .local-tool-maintenance-scopes label:first-child input');
  browser('fill', '.local-tool-rules .local-tool-grid label:first-child input', '库存整理维护版');
  click('检查授权并保存草稿（不激活）');
  addCase('本次新规则', 'newRule'); addCase('历史错误例外', 'historyError'); addCase('本次独立保留', 'holdout');
  click('按旧规则诊断变化（不授权维护）');
  check('四类证据入口和案例角色可读，诊断不会自动冻结', 'check(document.querySelectorAll(".local-tool-maintenance-cases article").length===4,"all cases");check(document.querySelector(".local-tool-maintenance-cases").textContent.includes("不是维护授权"),"evidence shown");check(!window.localToolMaintenanceFixture.fixture.view.candidate,"no automatic candidate")');
  evaluate('document.querySelector(".local-tool-body").scrollTop=0');
  browser('screenshot', path.join(evidence, 'desktop-maintenance.png'));
  check('关闭按钮使用现有 SVG 雪碧图而非缺失符号', 'check(document.querySelector("[aria-label=关闭维护] use").getAttribute("href")==="#i-x","existing close symbol")');
  browser('check', section(3) + ' fieldset label:first-of-type input'); click('预览实际发送请求');
  check('发送预览、费用与独立授权先于请求', 'check(document.querySelector("pre[aria-label=实际维护模型请求]").textContent.includes("allowedScopes"),"actual preview");check(!window.localToolMaintenanceFixture.fixture.proposals,"not sent");check(document.querySelector(".local-tool-maintenance").textContent.includes("测试价格预览"),"cost preview");check(document.querySelectorAll("' + section(3) + ' fieldset input").length===2,"holdout and inherited excluded")');
  browser('check', section(3) + ' > .local-tool-check input'); click('仅本次授权模型建议');
  check('模型只建议合同，不改原预期或假称激活', 'check(window.localToolMaintenanceFixture.fixture.proposals===1,"one model fixture call");check(window.localToolMaintenanceFixture.fixture.view.cases[0].revisions.length===0,"expected unchanged");check(!window.localToolMaintenanceFixture.fixture.view.activated,"not activated")');
  click('选择新版本空资产目录'); browser('check', section(4) + ' > .local-tool-check:first-of-type input'); click('冻结独立候选');
  evaluate('window.localToolMaintenanceFixture.fixture.failRegression=true'); click('执行全部旧新案例回归（0/3）');
  check('失败保持旧版且不能确认切换', 'check(document.querySelector(".local-tool-status.failed"),"red failure");check(document.querySelector(".local-tool-primary").disabled,"activation blocked");check(!window.localToolMaintenanceFixture.fixture.view.activated,"old active")');
  evaluate('window.localToolMaintenanceFixture.fixture.failRegression=false'); click('执行全部旧新案例回归（1/3）');
  check('通过展示绿色与全部样本影响，未确认不激活', 'check(document.querySelector(".local-tool-status.passed"),"green pass");check(document.querySelector(".local-tool-primary").disabled,"separate consent");check(!window.localToolMaintenanceFixture.fixture.view.activated,"still old")');
  evaluate('document.querySelector(".local-tool-status.passed").scrollIntoView({block:"start"})');
  browser('screenshot', path.join(evidence, 'regression-impact.png'));
  browser('check', section(4) + ' > .local-tool-check:last-of-type input'); click('独立重验并激活新版本');
  check('激活完成保留旧版，工作区锁释放', 'check(window.localToolMaintenanceFixture.fixture.view.versions.length===2,"old version retained");check(window.localToolMaintenanceFixture.fixture.releases===1,"lease released");check(document.querySelector(".local-tool-success[role=status]"),"activation visible")');
  click('关闭维护');
  evaluate('const fixture=await import("/src/__tests__/local-tool-maintenance.browser.tsx");fixture.mountLocalToolMaintenanceFixture()'); browser('wait', '.local-tool-maintenance .local-tool-section');
  evaluate('const controller=window.localToolMaintenanceFixture.controller;const draft=controller.getSnapshot().draft;controller.edit({...draft,intent:{...draft.intent,notes:"明确旧格式不兼容，逐项修订预期",allowed:["expectations"],compatibility:"explicitBreaking"}});await controller.save()');
  click('单独审阅预期修订');
  browser('fill', '.local-tool-maintenance-cases .local-tool-warning textarea', '新版本只接受新结构，明确旧输入应拒绝；保留旧期望');
  browser('check', '.local-tool-maintenance-cases .local-tool-warning label:nth-of-type(2) input');
  check('预期修订缺少独立确认时不能提交', 'check([...document.querySelectorAll("button")].find(button=>button.textContent==="确认本项预期修订").disabled,"separate expectation confirmation")');
  browser('check', '.local-tool-maintenance-cases .local-tool-warning .local-tool-check:last-of-type input'); click('确认本项预期修订');
  check('用户逐项修订保留旧预期与原因', 'const item=window.localToolMaintenanceFixture.fixture.view.cases[0];check(item.expected.kind==="reject","new explicit reject");check(item.revisions[0].previous.kind==="output","old expected retained");check(item.revisions[0].reason.includes("新结构"),"reason retained")');
  evaluate('await window.localToolMaintenanceFixture.controller.action({kind:"reviewVersion",id:"previous"})');
  browser('fill', section(5) + ' .local-tool-warning input:not([type])', '恢复已验证的旧业务版本');
  browser('check', section(5) + ' .local-tool-warning .local-tool-check input'); click('确认切换活动版本');
  check('版本审阅后二次确认切换且披露不撤销成果', 'check(window.localToolMaintenanceFixture.fixture.view.activated,"switched");check(document.querySelector(".local-tool-maintenance").textContent.includes("旧成果不撤销"),"rollback boundary")');
  click('关闭维护');
  evaluate('const fixture=await import("/src/__tests__/local-tool-maintenance.browser.tsx");fixture.mountLocalToolMaintenanceFixture()'); browser('wait', '.local-tool-maintenance .local-tool-section');
  evaluate('await window.localToolMaintenanceFixture.controller.action({kind:"reviewPurge",id:"inactive-v2"})');
  check('删除前精确清单和不可逆后果可见', 'check(document.querySelector(".local-tool-maintenance").textContent.includes("旧版本将无法重验"),"purge consequence");check(!window.localToolMaintenanceFixture.fixture.calls.some(item=>item.args?.action?.kind==="purge"),"not deleted")');
  browser('set', 'viewport', '390', '844');
  evaluate('document.querySelector(".local-tool-body").scrollTop=0');
  browser('screenshot', path.join(evidence, 'narrow-before-check.png'));
  check('窄屏无页面和对话框横向溢出', 'check(document.documentElement.scrollWidth<=innerWidth,"page width");check(document.querySelector(".local-tool-maintenance").getBoundingClientRect().right<=innerWidth,"dialog width");check(document.querySelector(".local-tool-body").scrollWidth<=document.querySelector(".local-tool-body").clientWidth,"body width")');
  browser('screenshot', path.join(evidence, 'narrow-maintenance.png'));
  click('关闭维护');
  check('无浏览器异常且关闭释放会话', 'check(!window.localToolMaintenanceFixture.errors.length,JSON.stringify(window.localToolMaintenanceFixture.errors));check(window.localToolMaintenanceFixture.fixture.calls.some(item=>item.command.endsWith("_close")),"closed")');
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ evidenceKind: 'browser_fixture_not_tauri_provider_or_cross_machine', checks }, null, 2));
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally { browser('close'); }
