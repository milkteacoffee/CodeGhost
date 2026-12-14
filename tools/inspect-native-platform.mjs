import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
const exe = process.argv[2];
const output = process.argv[3];
const child = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9357 --remote-debugging-address=127.0.0.1' }, stdio: 'ignore' });
let ws;
try {
  let pages;
  for (let i = 0; i < 30; i++) {
    try { pages = await (await fetch('http://127.0.0.1:9357/json/list')).json(); if (pages.some(p => p.type === 'page' && /tauri/.test(p.url))) break; } catch {}
    if (child.exitCode !== null) throw new Error('desktop exited: ' + child.exitCode);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const page = pages?.find(p => p.type === 'page' && /tauri/.test(p.url)) || pages?.find(p => p.type === 'page');
  if (!page) throw new Error('desktop debug page unavailable');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let result;
  for (let attempt = 0; attempt < 5; attempt++) {
  result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DOM read timeout')), 15000);
    ws.onmessage = event => { const message = JSON.parse(event.data); if (message.id === 1) { clearTimeout(timer); resolve(message); } };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(async()=>{for(let i=0;i<80&&!document.querySelector('button');i++)await new Promise(r=>setTimeout(r,100));await new Promise(r=>setTimeout(r,2500));document.querySelector('button[aria-label="打开模型中心"]')?.click();for(let i=0;i<50&&(!document.body.innerText.includes('API')||document.body.innerText.includes('正在加载模型配置'));i++)await new Promise(r=>setTimeout(r,100));return JSON.stringify({title:document.title,text:document.body.innerText.slice(0,24000),buttons:[...document.querySelectorAll('button')].map(b=>({text:b.innerText,title:b.title,aria:b.getAttribute('aria-label')}))})})()`, awaitPromise: true, returnByValue: true } }));
  });
  if (!result.error) break;
  }
  if (result.error) throw new Error(JSON.stringify(result.error));
  if (process.argv.includes('--test-connection')) {
    result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.send(JSON.stringify({ id: 3, method: 'Runtime.evaluate', params: { expression: "JSON.stringify({evidence:[...new Set(window.__connectionEvidence||[])],text:document.body.innerText.slice(-5000)})", returnByValue: true } }));
      }, 45000);
      ws.onmessage = event => { const message = JSON.parse(event.data); if (message.id === 2 || message.id === 3) { clearTimeout(timer); resolve(message); } };
      ws.send(JSON.stringify({ id: 2, method: 'Runtime.evaluate', params: { expression: `(async()=>{let b;for(let i=0;i<200;i++){b=document.querySelector('button[aria-label="测试连接"]');if(b&&!b.disabled)break;await new Promise(r=>setTimeout(r,100));}if(!b||b.disabled)throw Error('connection button disabled after credential loading');window.__connectionEvidence=[];new MutationObserver(()=>{const t=document.body.innerText;const hits=t.split('\\n').filter(x=>/连接正常|API_401|Incorrect API key|连接失败|API Key|未配置/.test(x));window.__connectionEvidence.push(...hits);}).observe(document.body,{childList:true,subtree:true,characterData:true});b.click();for(let i=0;i<600;i++){await new Promise(r=>setTimeout(r,100));const t=document.body.innerText;if(/API_401|Incorrect API key|连接正常|连接成功|连接失败|测试成功/.test(t))return JSON.stringify({text:t.slice(t.lastIndexOf('模型中心'))});}throw Error('no connection result');})()`, awaitPromise: true, returnByValue: true } }));
    });
  }
  const text = JSON.stringify({ exe, pid: child.pid, page: page.url, result }, null, 2).replace(/sk-(?:ws-|sp-)?[A-Za-z0-9._-]{12,}/g, '[REDACTED]');
  await writeFile(output, text);
  console.log(text);
} finally { ws?.close(); if (child.exitCode === null) child.kill(); }
