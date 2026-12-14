import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置独立浏览器 CLI 与 Chromium 路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const session = 'codeghost-local-tools-' + process.pid;
const evidence = path.resolve('../.dgb-local/task-u-20261101/browser');
mkdirSync(evidence, { recursive: true });
const checks = [];
let commandIndex = 0;
function browser(...args) {
  const log = path.join(evidence, 'command-' + (++commandIndex) + '.log');
  const descriptor = openSync(log, 'w');
  try {
    const result = spawnSync(cli, ['--session', session, ...args], {
      windowsHide: true, timeout: 45000, stdio: ['ignore', descriptor, descriptor],
    });
    if (result.error || result.status !== 0) throw new Error(args[0] + ': ' + (result.error?.message || readFileSync(log, 'utf8')));
    return readFileSync(log, 'utf8');
  } finally { closeSync(descriptor); }
}
function evaluate(body) {
  return browser('eval', '(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};' + body + ';return "passed"})()');
}
function check(label, body) { assert.match(evaluate(body), /passed/); checks.push(label); }
function click(text) { browser('find', 'role', 'button', 'click', '--name', text, '--exact'); }

try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '#chatInput');
  check('首次页不因工具入口显示侧栏', 'check(!document.querySelector(".sidebar-column"),"首次单输入布局")');
  browser('press', 'Control+k'); browser('wait', '.command-palette');
  browser('fill', '.command-search input', '制作本地小工具');
  browser('click', '.command-item'); browser('wait', '.local-tool-maker'); browser('wait', '.local-tool-error');
  check('普通浏览器未伪造原生能力', 'check(document.querySelector(".local-tool-error").textContent.length>0,"原生缺失应有错误")');
  click('返回对话');
  evaluate('const fixture=await import("/src/__tests__/local-tools.browser.tsx");fixture.mountLocalToolFixture()');
  browser('wait', '.local-tool-maker');
  browser('screenshot', path.join(evidence, 'desktop-form.png'));
  check('StrictMode 无重复创建或提前关闭', 'const calls=window.localToolFixture.calls;check(calls.filter(item=>item.command==="local_tool_begin").length===1,"one begin");check(!calls.some(item=>item.command==="local_tool_close"),"not disposed")');
  browser('click', '.local-tool-selection:first-child button');
  click('本地预览制作样本'); click('采用输入列名');
  browser('select', 'select[aria-label="quantity 类型"]', 'nonNegativeInteger');
  browser('check', 'input[aria-label="sku 加入重复键"]'); browser('check', 'input[aria-label="warehouse 加入重复键"]');
  browser('check', '#local-tool-confirm-title ~ .local-tool-check input');
  click('确认并冻结合同'); click('本地试运行与独立校验'); browser('wait', '#local-tool-report-title');
  check('制作与保留样本可区分且成功为绿色', 'check(document.querySelectorAll(".local-tool-status.passed").length===2,"two passed results");check(document.querySelector(".local-tool-counts dd").textContent==="3","actual counts");check(window.localToolFixture.modelCalls===0,"no model calls")');
  browser('scrollintoview', '#local-tool-report-title');
  browser('screenshot', path.join(evidence, 'desktop-results.png'));
  evaluate('const trial=window.localToolFixture.trial;trial.passed=false;trial.training.passed=false;trial.training.differenceCount=1;trial.training.differences=[{row:2,column:1,expected:"0007",actual:"7"}]');
  click('本地试运行与独立校验');
  check('差异失败不出现激活确认，完整预期与实际值可区分', 'check(document.querySelectorAll(".local-tool-status.failed").length===1,"failed report");check(![...document.querySelectorAll("button")].some(item=>item.textContent==="确认激活并保存首版本"),"no activation");check(document.querySelector(".local-tool-verification").textContent.includes("冻结期望"),"expected column")');
  evaluate('const trial=window.localToolFixture.trial;trial.passed=true;trial.training.passed=true;trial.training.differenceCount=0;trial.training.differences=[]');
  click('本地试运行与独立校验');
  evaluate('const body=document.querySelector(".local-tool-body");body.scrollTop=body.scrollHeight');
  browser('check', '.local-tool-section:last-child .local-tool-check input'); click('确认激活并保存首版本'); browser('wait', '.local-tool-success');
  check('必须独立确认才有版本状态', 'check(window.localToolFixture.calls.filter(item=>item.command==="local_tool_run"&&item.args.verificationId).length===1,"one activation");check(document.querySelector(".local-tool-success").textContent.includes("v1"),"version one")');
  browser('set', 'viewport', '390', '844');
  check('窄屏无整页横向溢出', 'check(document.documentElement.scrollWidth<=innerWidth,"page overflow");check(document.querySelector(".local-tool-maker").getBoundingClientRect().right<=innerWidth,"dialog inside viewport")');
  browser('screenshot', path.join(evidence, 'narrow.png'));
  click('返回对话');
  check('关闭释放原生会话且无浏览器异常', 'check(window.localToolFixture.calls.filter(item=>item.command==="local_tool_close").length===1,"one close");check(!window.localToolFixture.errors.length,JSON.stringify(window.localToolFixture.errors))');
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ evidenceKind: 'browser_fixture_not_tauri_or_provider', checks }, null, 2));
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally { browser('close'); }
