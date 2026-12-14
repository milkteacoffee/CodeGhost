import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置独立浏览器 CLI 与 Chromium 路径');
const session = `codeghost-tooltip-test-${process.pid}`;
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420';
assert.equal(new URL(base).hostname, '127.0.0.1');
const evidence = fileURLToPath(new URL('../../.dgb-local/tooltip', import.meta.url));
mkdirSync(evidence, { recursive: true });

function browser(...args) {
  const log = path.join(evidence, 'browser-command.log');
  const descriptor = openSync(log, 'w');
  try {
    const result = spawnSync(cli, ['--session', session, ...args], {
      timeout: 25000, windowsHide: true, stdio: ['ignore', descriptor, descriptor],
    });
    const output = readFileSync(log, 'utf8');
    assert.equal(result.status, 0, `${args[0]}: ${result.error?.message || output}`);
    return output;
  } finally { closeSync(descriptor); }
}

const evaluate = body => browser('eval', `(async()=>{
  const check=(condition,message)=>{if(!condition)throw Error(message)};
  const settle=()=>new Promise(resolve=>setTimeout(resolve,300));
  ${body};return 'passed';
})()`);

try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '.chat');
  // 独立页面挂载真实 Tooltip，仅模拟按钮启用状态，不调用模型或原生工具。
  evaluate(`
    const source=await(await fetch('/src/components/Tooltip.tsx')).text();
    const main=await(await fetch('/src/main.tsx')).text();
    const dependency=(text,part)=>[...text.matchAll(/from "([^"]+)"/g)]
      .map(match=>match[1]).find(url=>url.includes(part));
    const React=(await import(dependency(source,'/react.js'))).default;
    const {createRoot}=(await import(dependency(main,'/react-dom_client.js'))).default;
    const {Tooltip}=await import('/src/components/Tooltip.tsx');
    document.getElementById('root').remove();
    const host=document.createElement('div');host.id='root';document.body.append(host);
    window.tooltipFixture={clicks:0,keys:0};
    function Fixture(){
      const [disabled,setDisabled]=React.useState(false);
      const [visible,setVisible]=React.useState(true);
      window.tooltipFixture.disable=setDisabled;window.tooltipFixture.mount=setVisible;
      return React.createElement('main',{style:{padding:100}},
        visible&&React.createElement(Tooltip,{label:'测试操作',description:'只验证提示浮层',delay:50},
          React.createElement('button',{id:'tooltip-trigger',disabled,
            onClick:()=>{window.tooltipFixture.clicks+=1},
            onKeyDown:()=>{window.tooltipFixture.keys+=1}},'测试操作')),
        React.createElement('input',{id:'outside',style:{marginLeft:200},'aria-label':'外部输入'}));
    }
    createRoot(host).render(React.createElement(Fixture));
  `);
  browser('wait', '#tooltip-trigger');
  browser('hover', '#tooltip-trigger');
  browser('wait', '[role="tooltip"]');
  browser('click', '#tooltip-trigger');
  evaluate(`await settle();check(!document.querySelector('[role=tooltip]'),'点击后隐藏，取消待触发计时器');
    check(tooltipFixture.clicks===1,'原点击回调只执行一次');`);

  browser('click', '#outside');
  browser('hover', '#tooltip-trigger');
  browser('wait', '[role="tooltip"]');
  evaluate(`tooltipFixture.disable(true);await settle();
    check(!document.querySelector('[role=tooltip]'),'按钮变禁用时移除旧提示');`);
  browser('hover', '#outside');
  browser('hover', '.tooltip-disabled-trigger');
  browser('wait', '[role="tooltip"]');
  evaluate(`const proxy=document.querySelector('.tooltip-disabled-trigger');proxy.click();
    proxy.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await settle();
    check(tooltipFixture.clicks===1&&tooltipFixture.keys===0,'禁用代理不得调用按钮业务回调');
    check(!document.querySelector('[role=tooltip]'),'禁用代理点击也关闭提示');`);
  browser('hover', '#outside');
  browser('hover', '.tooltip-disabled-trigger');
  browser('wait', '[role="tooltip"]');
  evaluate(`check(document.querySelector('.tooltip-disabled-trigger').tabIndex===0,'禁用说明仍可聚焦');
    tooltipFixture.disable(false);await settle();
    check(!document.querySelector('[role=tooltip]'),'重新启用时清除代理旧提示');`);

  browser('focus', '#tooltip-trigger');
  browser('wait', '[role="tooltip"]');
  browser('press', 'ArrowRight');
  evaluate(`check(!!document.querySelector('[role=tooltip]'),'普通键盘操作不关闭提示');`);
  browser('press', 'Escape');
  evaluate(`await settle();check(!document.querySelector('[role=tooltip]'),'Escape 关闭键盘提示');
    check(tooltipFixture.keys===2,'保留原键盘回调');`);
  browser('click', '#outside');
  browser('focus', '#tooltip-trigger');
  browser('wait', '[role="tooltip"]');
  evaluate(`document.querySelector('#outside').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    await settle();check(!document.querySelector('[role=tooltip]'),'外部按下不依赖失焦即可关闭提示');`);
  browser('click', '#outside');
  evaluate(`await settle();check(!document.querySelector('[role=tooltip]'),'外部操作关闭提示');`);

  browser('hover', '#tooltip-trigger');
  browser('wait', '[role="tooltip"]');
  browser('hover', '#outside');
  evaluate(`await settle();check(!document.querySelector('[role=tooltip]'),'离开仍关闭提示');`);
  evaluate(`const trigger=document.querySelector('#tooltip-trigger');trigger.focus();
    tooltipFixture.mount(false);await settle();
    check(!document.querySelector('[role=tooltip]'),'卸载取消待触发提示');
    tooltipFixture.mount(true);await settle();`);
  browser('screenshot', path.join(evidence, 'dismissed.png'));
  console.log('Tooltip 真实浏览器回归通过：点击、禁用/启用切换、键盘、外部操作、离开及卸载。未调用 Provider。');
} finally {
  try { browser('close'); }
  catch (error) { console.error('关闭独立浏览器失败', error.message); process.exitCode = 1; }
}
