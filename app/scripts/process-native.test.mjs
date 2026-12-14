import { runPreparedCommand } from './fixtures/prepared-command.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const output = process.env.CODEGHOST_EVIDENCE_DIR || fileURLToPath(new URL('../../outputs/', import.meta.url));
const workspace = `${root}/.dgb-local/pty-acceptance-${randomUUID()}`;
const exe = process.env.CODEGHOST_ACCEPTANCE_EXE || `${root}/app/src-tauri/target/release/codeghost.exe`;
const port = 9349;
const results = [];
const children = [];
let socket, app, exited = false;
let pending = new Map(), seq = 0;
let launched = false;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function check(name, ok, detail) { results.push({name,ok:!!ok,detail}); console.log(ok?'PASS':'FAIL',name,detail??''); if(!ok)throw Error(name); }
async function until(fn, label, timeout=30000) {
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{const r=await fn();if(r)return r;}catch(e){last=e;}if(exited)throw Error('EXE exited: '+label);await pause(200);}
  throw Error(label+': '+(last?.message||'timeout'));
}
function send(method,params={}) {return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timeout'));},12000);pending.set(id,{resolve:r=>{clearTimeout(timer);resolve(r)},reject:e=>{clearTimeout(timer);reject(e)}});socket.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.exception?.value||JSON.stringify(r.exceptionDetails));return r.result.value;}
const invoke=(name,args={})=>evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`);
try {
  // 不附着现有应用调试端口。
  let occupied=false;try{await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(800)});occupied=true;}catch{}
  if(occupied)throw Error('验收端口已占用，拒绝连接其他实例');
  mkdirSync(output,{recursive:true});mkdirSync(workspace,{recursive:true});
  const env={...process.env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port}`};
  delete env.WEBVIEW2_USER_DATA_FOLDER;
  app=spawn(exe,[],{cwd:root,env,stdio:'ignore'});
  launched=true;app.on('exit',()=>{exited=true;});app.on('error',()=>{exited=true;});
  const target=await until(async()=>{const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(2000)})).json();return targets.find(t=>t.type==='page'&&!t.url.includes('companion=desktop'));},'主窗口调试连接');
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  socket.addEventListener('message',event=>{const r=JSON.parse(event.data);const p=pending.get(r.id);if(p){pending.delete(r.id);r.error?p.reject(Error(JSON.stringify(r.error))):p.resolve(r.result);}});
  await until(()=>evaluate('Boolean(window.__TAURI_INTERNALS__&&document.querySelector("#chatInput"))'),'真实工作台启动');
  check('新候选EXE主工作台启动',true);
  await invoke('authorize_workspace',{path:workspace});
  const file='native-development.cjs';
  check('真实文本写入', (await invoke('write_file',{path:file,content:'module.exports = 1;\n',workspacePath:workspace})).success);
  const read=await invoke('read_file',{path:file,workspacePath:workspace});
  check('真实文本读取',read.success&&read.data==='module.exports = 1;\n');
  const replaced=await invoke('replace_text',{path:file,oldText:'= 1',newText:'= 2',replaceAll:false,workspacePath:workspace});
  check('真实代码替换',replaced.success&&replaced.data===1);
  check('磁盘内容核对',readFileSync(`${workspace}/${file}`,'utf8')==='module.exports = 2;\n');
  const verification=await runPreparedCommand(invoke,{cmd:process.execPath,args:['-e',`require('node:assert/strict').equal(require('./${file}'),2);console.log('native code verified')`],cwd:workspace,workspacePath:workspace,timeoutSecs:30});
  check('真实代码命令验证',verification.success&&verification.exit_code===0&&verification.stdout.includes('native code verified'),verification);
  const marker=randomUUID();
  const program=`const r=require('readline').createInterface({input:process.stdin});console.log('READY-${marker}');r.on('line',s=>{console.log('REPLY:'+s);if(s==='finish'){r.close();process.exit(7)}});setTimeout(()=>process.exit(99),45000);`;
  let p=await invoke('start_process',{cmd:process.execPath,args:['-e',program],cwd:workspace,workspacePath:workspace,pty:true,rows:24,cols:80});children.push(p.id);
  check('真实ConPTY启动',p.pty&&p.running&&p.pid>0,{id:p.id,pid:p.pid});
  p=await until(async()=>{const x=await invoke('process_status',{processId:p.id});return x.stdout.includes('READY-'+marker)?x:false;},'PTY准备输出');
  await invoke('process_write_stdin',{processId:p.id,input:'中文输入验收',appendNewline:true});
  p=await until(async()=>{const x=await invoke('process_status',{processId:p.id});return x.stdout.includes('REPLY:中文输入验收')?x:false;},'中文输入回显');
  check('真实中文输入与输出',true);
  const resized=await invoke('resize_process',{processId:p.id,rows:35,cols:110});
  check('真实PTY调整尺寸',resized.rows===35&&resized.cols===110);
  await pause(400);const reconnected=await invoke('process_status',{processId:p.id});
  check('暂停读取后重新查询同一进程',reconnected.pid===p.pid&&reconnected.stdout.includes('REPLY:中文输入验收'));
  await invoke('process_write_stdin',{processId:p.id,input:'finish',appendNewline:true});
  p=await until(async()=>{const x=await invoke('process_status',{processId:p.id});return !x.running?x:false;},'PTY自然退出');
  check('真实非零退出码保留',p.exit_code===7,p.exit_code);
  let stop=await invoke('start_process',{cmd:process.execPath,args:['-e','setInterval(()=>{},1000);setTimeout(()=>process.exit(99),45000)'],cwd:workspace,workspacePath:workspace,pty:true,rows:24,cols:80});children.push(stop.id);
  stop=await invoke('stop_process',{processId:stop.id});check('真实ConPTY停止',!stop.running);
  const png=await send('Page.captureScreenshot',{format:'png'});writeFileSync(`${output}/CodeGhost-pty-native-workbench.png`,Buffer.from(png.data,'base64'));
  const key='codeghost.acceptance.'+marker;
  await evaluate(`localStorage.setItem(${JSON.stringify(key)},'retained')`);
  await pause(2300);
  const stored=await evaluate(`localStorage.getItem(${JSON.stringify(key)})==='retained'`);
  results.push({name:'WebView延时存储',ok:stored,detail:'仅本次运行探针，不替代跨重启验收'});
  console.log(stored?'PASS':'BLOCKED','WebView延时存储');
  await evaluate(`localStorage.removeItem(${JSON.stringify(key)})`);
  if(!stored)process.exitCode=1;
} catch(error){results.push({name:'原生验收异常',ok:false,detail:String(error)});console.error(error);process.exitCode=1;}
finally {
  if(socket?.readyState===WebSocket.OPEN){for(const id of children)await invoke('stop_process',{processId:id}).catch(()=>{});await invoke('plugin:window|close',{label:'main'}).catch(()=>{});socket.close();}
  for(const p of pending.values())p.reject(Error('验收结束'));pending.clear();
  if(launched&&!exited){await Promise.race([new Promise(resolve=>app.once('exit',resolve)),pause(1500)]);if(!exited)app.kill();}
  writeFileSync(`${output}/CodeGhost-pty-native-acceptance.json`,JSON.stringify({testedAt:new Date().toISOString(),exe,sha256:createHash('sha256').update(readFileSync(exe)).digest('hex'),results,boundary:'真实EXE原生IPC专项；不含模型调度、终端UI全链、跨重启持久化或Provider验收'},null,2));
}
