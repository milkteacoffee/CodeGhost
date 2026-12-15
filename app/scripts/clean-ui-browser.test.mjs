import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('Set CODEGHOST_BROWSER_CLI and CODEGHOST_BROWSER_EXECUTABLE');
const session = `clean-ui-${process.pid}`;
const output = fileURLToPath(new URL('../../.dgb-local/clean-ui/', import.meta.url));
mkdirSync(output, { recursive: true });
const browser = (...args) => {
  const result = spawnSync(cli, ['--session', session, ...args], { encoding: 'utf8', timeout: 45000, windowsHide: true });
  if (result.status !== 0) throw new Error(`${args[0]}: ${result.error?.message || result.stderr || result.stdout}`);
  return result.stdout;
};
const check = expression => {
  const result = browser('eval', `JSON.stringify((()=>{${expression}})())`);
  assert.ok(!result.includes('FAIL:'), result);
  console.log(result.trim());
};
try {
  browser('--executable-path', executable, 'open', process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173');
  browser('wait', '#chatInput');
  console.log(browser('snapshot', '-i'));
  for (const [width, height] of [[1440, 900], [1024, 640]]) {
    browser('set', 'viewport', String(width), String(height));
    check(`const chat=document.querySelector('.chat').getBoundingClientRect(), input=document.querySelector('#chatInput').getBoundingClientRect();if(chat.width<430||input.right>innerWidth||input.bottom>innerHeight||document.documentElement.scrollWidth>innerWidth)return 'FAIL: layout '+JSON.stringify({chat:chat.toJSON(),input:input.toJSON()});return 'PASS: layout ${width}x${height}';`);
    check(`const title=document.querySelector('.chat-title-button > span > span');if(!title||title.scrollWidth>title.clientWidth+1)return 'FAIL: empty session title clipped';return 'PASS: empty session title ${width}';`);
    browser('screenshot', `${output}dark-${width}.png`);
  }
  browser('click', '[aria-label="收起审查与精灵"]');
  check(`if(document.querySelector('.review-column'))return 'FAIL: collapse';if(!JSON.parse(localStorage.getItem('codeghost.prefs.v1')).reviewCollapsed)return 'FAIL: preference';return 'PASS: collapse and preference';`);
  browser('click', '[aria-label="打开命令面板"]');
  browser('fill', '[aria-label="搜索命令"]', 'Git 暂存与提交历史');
  browser('click', '.command-item');
  check(`if(!document.querySelector('.git-workspace-dialog')||document.querySelector('#right-review-tab'))return 'FAIL: git';return 'PASS: separate git dialog';`);
  browser('click', '[aria-label="关闭 Git 窗口"]');
  browser('click', '[aria-label="打开命令面板"]');
  browser('fill', '[aria-label="搜索命令"]', '切换到浅色主题');
  browser('click', '.command-item');
  check(`if(document.querySelector('#app').dataset.theme!=='light')return 'FAIL: theme';return 'PASS: light theme';`);
  browser('screenshot', `${output}light-1024.png`);
  browser('eval', `localStorage.setItem('codeghost.sessions',JSON.stringify({work:[{id:'clean-ui-fixture',title:'界面验收样例',model:'test-model',time:'2026-09-09 20:00',status:'done',badge:['done','已完成'],meta:'隔离验收样例',chips:[],files:[],messages:[{id:'user-1',t:'user',text:'检查界面布局并保留原有消息。',createdAt:'2026-09-09T12:00:00.000Z'},{id:'reply-1',t:'text',text:'已检查布局。消息引用与编辑仍保留原有历史。',thinking:'这是用于界面验收的示例摘要。',createdAt:'2026-09-09T12:00:01.000Z'}]}]}));`);
  browser('reload');
  browser('wait', '.message-actions');
  browser('click', '[aria-label="编辑并重发"]');
  check(`if(document.querySelector('#chatInput').value!=='检查界面布局并保留原有消息。')return 'FAIL: edit';return 'PASS: edit draft';`);
  browser('eval', `[...document.querySelectorAll('button')].find(b=>b.textContent==='取消编辑').click()`);
  browser('click', '.msg-user [aria-label="引用消息"]');
  check(`const quote=document.querySelector('[aria-label="引用内容 1"]');if(!quote)return 'FAIL: quote';if(getComputedStyle(quote).color==='rgb(0, 0, 0)'||getComputedStyle(quote).backgroundColor==='rgb(255, 255, 255)')return 'FAIL: unstyled quote';return 'PASS: quote draft';`);
  browser('click', '[aria-label="更多会话操作"]');
  check(`const m=document.querySelector('.session-menu').getBoundingClientRect(),s=document.elementFromPoint(m.x+30,m.y+20);if(!s?.closest('.session-menu'))return 'FAIL: clipped menu';return 'PASS: session menu not clipped';`);
  browser('screenshot', `${output}conversation-menu.png`);
  console.log('Clean UI browser checks passed');
} finally {
  try { browser('close'); } catch { /* Browser may already have exited. */ }
}
