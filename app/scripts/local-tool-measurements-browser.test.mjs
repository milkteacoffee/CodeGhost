import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw Error('请指定独立测试浏览器 CLI 与 Chrome，不复用个人配置');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const evidence = path.resolve('../.dgb-local/task-y-20261102/browser/run-' + Date.now());
mkdirSync(evidence, { recursive: true });
const session = 'codeghost-measurements-' + process.pid;
const checks = []; let sequence = 0;
function browser(...args) {
  const log = path.join(evidence, 'command-' + (++sequence) + '.log'); const descriptor = openSync(log, 'w');
  try {
    const result = spawnSync(cli, ['--session', session, ...args], { windowsHide: true, timeout: 45000,
      stdio: ['ignore', descriptor, descriptor] });
    if (result.error || result.status !== 0) throw Error(args[0] + ': ' + (result.error?.message || readFileSync(log, 'utf8')));
    return readFileSync(log, 'utf8');
  } finally { closeSync(descriptor); }
}
const evaluate = body => browser('eval', '(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};' + body + ';return "passed"})()');
function check(label, body) { assert.match(evaluate(body), /passed/); checks.push(label); }
const click = name => browser('find', 'role', 'button', 'click', '--name', name, '--exact');
const active = '.local-tool-measurement-activity:last-of-type';
const form = active + ' .local-tool-measurement-annotation';
try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '#chatInput');
  check('首次页保持无侧栏', 'check(!document.querySelector(".sidebar-column"),"sidebar hidden")');
  evaluate('window.dispatchEvent(new CustomEvent("codeghost:local-tool-library"))');
  browser('wait', '.local-tool-library'); click('长期复用度量'); browser('wait', '.local-tool-measurements');
  check('工具库真实入口可打开度量而不要求模型', 'check(document.querySelector(".local-tool-measurement-title")||document.querySelector("#local-tool-measurement-title"),"measurements opened");check(!document.querySelector(".local-tool-measurements [role=alert]"),"isolated local storage available")');
  click('关闭复用度量'); click('返回对话');
  evaluate('const module=await import("/src/__tests__/local-tool-measurements.browser.tsx");module.mountLocalToolMeasurementsFixture()');
  browser('wait', '.local-tool-measurement-total');
  check('自动完成不冒充正确，失败费用与研究状态可见', 'const text=document.querySelector(".local-tool-measurements").textContent;check(text.includes("无成功结果"),"no reviewed success");check(text.includes("2.000000"),"failed model cost included");check(text.includes("未执行 8 人/四周"),"study not run")');
  browser('set', 'viewport', '1440', '1000'); browser('screenshot', path.join(evidence, 'summary.png'));
  browser('click', active + ' > summary');
  browser('select', form + ' label:nth-child(1) select', 'correct');
  browser('select', form + ' label:nth-child(2) select', 'independent');
  browser('fill', form + ' label:nth-child(3) input', '3.5');
  browser('fill', form + ' label:nth-child(4) input', '0');
  browser('fill', form + ' label:nth-child(6) input', 'P01');
  browser('fill', form + ' label:nth-child(7) input', 'OBS01');
  browser('select', form + ' label:nth-child(9) select', 'invoice');
  browser('fill', form + ' label:nth-child(10) input', '0');
  browser('click', form + ' button'); browser('wait', '.local-tool-notice');
  check('人工正确与时间保留来源，失败制作费用计入单次复用', 'const summary=window.localToolMeasurementsFixture.controller.getSnapshot().summary;check(summary.total.independentCorrectReuses===1,"one independent correct reuse");check(summary.perCorrectReuse.knownCny===2,"failed maintenance cost counted");check(summary.total.humanMinutes===5.5,"human minutes separated");check(document.querySelector(".local-tool-measurements").textContent.includes("追加人工标注"),"annotation UI")');
  browser('fill', form + ' label:nth-child(3) input', '4'); browser('click', form + ' button');
  check('人工修正追加而非改写', 'const events=window.localToolMeasurementsFixture.getJournal().events.filter(event=>event.kind==="annotation"&&event.activityId==="activity-1");check(events.length===2,"two revisions");check(events[1].supersedes===events[0].id,"revision source kept")');
  click('生成完整脱敏预览'); browser('wait', '.local-tool-measurement-preview');
  check('完整脱敏预览与导出确认', 'const text=document.querySelector(".local-tool-measurement-preview").textContent;check(!text.includes("private-client-tool")&&!text.includes("PRIVATE_RECEIPT")&&!text.includes("P01"),"identities replaced");check([...document.querySelectorAll("button")].find(button=>button.textContent==="选择新空目录并导出").disabled,"explicit confirmation")');
  browser('set', 'viewport', '390', '844');
  evaluate('document.querySelector(".local-tool-measurements .local-tool-body").scrollTop=999999');
  check('窄屏不横向溢出', 'const body=document.querySelector(".local-tool-measurements .local-tool-body");check(document.documentElement.scrollWidth<=innerWidth,"viewport width");check(body.scrollWidth<=body.clientWidth,"body width")');
  browser('screenshot', path.join(evidence, 'narrow-preview.png'));
  browser('check', '.local-tool-measurements .local-tool-section:last-child .local-tool-check input');
  click('选择新空目录并导出');
  check('本地导出回执，不上传', 'check(window.localToolMeasurementsFixture.fixture.exported.length===1,"one export");check(document.querySelector(".local-tool-notice").textContent.includes("未上传"),"local only")');
  evaluate('window.localToolMeasurementsFixture.setRaw("{broken")'); click('刷新本地记录');
  check('损坏可见且不清空原记录', 'check(document.querySelector(".local-tool-measurements [role=alert]"),"visible storage error");check(window.localToolMeasurementsFixture.controller.getSnapshot().journal.events.length>0,"last snapshot kept")');
  browser('screenshot', path.join(evidence, 'corruption.png')); click('关闭复用度量');
  evaluate('const module=await import("/src/__tests__/local-tool-measurements.browser.tsx");module.mountLocalToolMeasurementsFixture(true)');
  browser('wait', '.local-tool-measurement-total');
  check('空记录不冒充免费或研究完成', 'check(document.querySelector(".local-tool-measurements").textContent.includes("不是零成本或研究完成"),"empty state");check(!window.localToolMeasurementsFixture.errors.length,JSON.stringify(window.localToolMeasurementsFixture.errors))');
  click('关闭复用度量');
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ evidenceKind: 'localhost_fixture_not_tauri_provider_or_user_study', checks }, null, 2));
  console.log(JSON.stringify({ passed: checks.length, checks, evidence }, null, 2));
} finally { browser('close'); }
