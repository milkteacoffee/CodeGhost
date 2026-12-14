import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置独立浏览器 CLI 与 Chromium 路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const session = 'codeghost-library-' + process.pid;
const evidence = path.resolve('../.dgb-local/task-v-20261101/browser');
mkdirSync(evidence, { recursive: true });
const checks = []; let sequence = 0;
function browser(...args) {
  const log = path.join(evidence, 'command-' + (++sequence) + '.log');
  const descriptor = openSync(log, 'w');
  try {
    const result = spawnSync(cli, ['--session', session, ...args], {
      windowsHide: true, timeout: 45000, stdio: ['ignore', descriptor, descriptor],
    });
    if (result.error || result.status !== 0) throw new Error(args[0] + ': ' + (result.error?.message || readFileSync(log, 'utf8')));
    return readFileSync(log, 'utf8');
  } finally { closeSync(descriptor); }
}
function evaluate(body) { return browser('eval', '(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};' + body + ';return "passed"})()'); }
function check(label, body) { assert.match(evaluate(body), /passed/); checks.push(label); }
function click(name) { browser('find', 'role', 'button', 'click', '--name', name, '--exact'); }
function batch() { click('选择新输入'); click('选择空目录'); click('预检本批输入'); }
try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '#chatInput');
  check('首次对话仍只有输入区，没有工具侧栏', 'check(!document.querySelector(".sidebar-column"),"unexpected sidebar")');
  browser('press', 'Control+k'); browser('wait', '.command-palette'); browser('fill', '.command-search input', '我的本地小工具');
  browser('click', '.command-item'); browser('wait', '.local-tool-library'); browser('wait', '.local-tool-footer [role=alert]');
  check('普通浏览器原生不可用明确报错，不伪造登记', 'check(document.querySelector(".local-tool-footer").textContent.includes("返回对话"),"dialog alive");check(!document.querySelector(".local-tool-library-card"),"no fake tool")');
  click('返回对话');
  evaluate('const fixture=await import("/src/__tests__/local-tool-library.browser.tsx");fixture.mountLocalToolLibraryFixture()');
  browser('wait', '.local-tool-library'); browser('wait', '.local-tool-library-empty');
  browser('screenshot', path.join(evidence, 'empty-library.png'));
  check('StrictMode 不重复开会话，登记前单独授权', 'check(window.localToolLibraryFixture.calls.filter(call=>call.command==="local_tool_library_begin").length===1,"one begin");check(document.querySelector(".local-tool-section>button").disabled,"register needs consent")');
  browser('check', '.local-tool-section:first-child .local-tool-check input'); click('选择首版本清单并登记'); browser('wait', '.local-tool-library-card');
  click('使用此固定版本'); batch();
  check('预检结果与正式运行分开，未确认不能运行', 'check(document.querySelector(".local-tool-primary").disabled,"run must wait");check(!window.localToolLibraryFixture.calls.some(call=>call.command==="local_tool_library_run"),"no execution")');
  browser('check', '[aria-label="本批预检报告"] .local-tool-check input'); click('确认运行本批'); browser('wait', '#local-tool-daily-result-title');
  check('成功结果绿色且下一批不能复用旧授权', 'check(document.querySelector("#local-tool-daily-result-title .passed"),"green success");check(!document.querySelector("[aria-label=本批预检报告]"),"old proof consumed");check(window.localToolLibraryFixture.releases===1,"lock released")');
  check('正式 CSV 与运行回执直接展示，可定位但不自动打开', 'check(document.querySelector(".task-artifacts-details").open,"formal files expanded");check(document.querySelector(".task-artifacts-details").textContent.includes(".result.csv"),"csv visible");check(document.querySelector(".task-artifacts-details").textContent.includes(".run.json"),"receipt visible")');
  evaluate('document.querySelector("#local-tool-daily-result-title").scrollIntoView()');
  browser('screenshot', path.join(evidence, 'daily-result.png'));
  for (let index = 0; index < 2; index += 1) {
    batch(); browser('check', '[aria-label="本批预检报告"] .local-tool-check input'); click('确认运行本批');
  }
  check('连续三批无模型接口，历史完成需要复核', 'check(window.localToolLibraryFixture.calls.filter(call=>call.command==="local_tool_library_run").length===3,"three batches");check(window.localToolLibraryFixture.calls.every(call=>call.command.startsWith("local_tool_library_")),"no model command");check(document.querySelector(".local-tool-library-history").textContent.includes("成果待复核"),"history not auto green")');
  evaluate('window.localToolLibraryFixture.failPreflight=true'); batch();
  check('缺列明确停止，无确认运行或自动付费修复', 'check(document.querySelector("[aria-label=本批预检报告]").textContent.includes("warehouse"),"missing column visible");check(!document.querySelector(".local-tool-primary"),"no run button");check(window.localToolLibraryFixture.calls.filter(call=>call.command==="local_tool_library_run").length===3,"still three")');
  click('返回对话');
  evaluate('const fixture=await import("/src/__tests__/local-tool-library.browser.tsx");fixture.mountLocalToolLibraryFixture()');
  browser('wait', '.local-tool-library-card'); browser('wait', '.local-tool-library-history article');
  check('关闭重开夹具保留登记和三条历史，未把夹具当真实进程重启', 'check(document.querySelectorAll(".local-tool-library-history article").length===3,"history persisted");check(!document.querySelector(".local-tool-library-history .passed"),"pending recheck")');
  browser('set', 'viewport', '390', '844');
  evaluate('document.querySelector(".local-tool-body").scrollTop=0');
  check('窄屏工具卡和页面无横向溢出', 'check(document.documentElement.scrollWidth<=innerWidth,"page overflow");check(document.querySelector(".local-tool-library").getBoundingClientRect().right<=innerWidth,"dialog overflow")');
  browser('screenshot', path.join(evidence, 'narrow-library.png'));
  browser('click', '.local-tool-library-history article:first-child .local-tool-library-actions button:last-child');
  check('清理前显示准确范围且必须再次确认', 'check(document.querySelector("[aria-label=清理范围确认]").textContent.includes("不会删除原 CSV"),"scope visible");check(!window.localToolLibraryFixture.removed.length,"not yet removed")');
  browser('check', '[aria-label="清理范围确认"] .local-tool-check input'); click('确认清理此对象');
  check('只清理确认的一条历史且关闭释放会话', 'check(document.querySelectorAll(".local-tool-library-history article").length===2,"one record removed");check(document.querySelectorAll(".local-tool-library-card").length===1,"tool retained")');
  click('返回对话');
  check('无浏览器异常且两个夹具窗口均释放', 'check(!window.localToolLibraryFixture.errors.length,JSON.stringify(window.localToolLibraryFixture.errors));check(window.localToolLibraryFixture.calls.filter(call=>call.command==="local_tool_library_close").length===2,"two closes")');
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ evidenceKind: 'browser_fixture_not_tauri_provider_or_real_restart', checks }, null, 2));
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally { browser('close'); }
