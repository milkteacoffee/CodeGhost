import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw Error('请设置独立浏览器 CLI 与 Chromium 路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420';
assert.equal(new URL(base).hostname, '127.0.0.1');
const session = `paste-config-${process.pid}`;
const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
const evidenceRoot = fileURLToPath(new URL('../../.dgb-local/paste-config/', import.meta.url));
mkdirSync(evidenceRoot, { recursive: true });
const evidence = mkdtempSync(join(evidenceRoot, `${new Date().toISOString().replaceAll(':', '-')}-`)) + '/';
function browser(...args) {
  if (args[0] === 'click') browser('scrollintoview', args[1]);
  if (args[0] === '--executable-path') {
    const log = evidence + 'launch.log';
    const fd = openSync(log, 'w');
    try {
      const r = spawnSync(cli, ['--session', session, ...args], { windowsHide: true, timeout: 25000, stdio: ['ignore', fd, fd] });
      if (r.status !== 0) throw Error(`browser launch: ${r.error?.message || readFileSync(log, 'utf8')}`);
      return readFileSync(log, 'utf8');
    } finally { closeSync(fd); }
  }
  const r = spawnSync(cli, ['--session', session, ...args], { encoding: 'utf8', windowsHide: true, timeout: 25000 });
  if (r.status !== 0) throw Error(`${args[0]}: ${r.error?.message || r.stderr || r.stdout}`);
  return r.stdout;
}
const evaluate = body => browser('eval', `(async()=>{const check=(v,m)=>{if(!v)throw Error(m)};${body};return 'passed'})()`);
try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('snapshot', '-i');
  evaluate(`
    const source=await (await fetch('/src/components/Chat.tsx')).text();
    const main=await (await fetch('/src/main.tsx')).text();
    const dep=(s,p)=>[...s.matchAll(/from "([^"]+)"/g)].map(m=>m[1]).find(u=>u.includes(p));
    const React=(await import(dep(source,'/react.js'))).default;
    const {createRoot}=(await import(dep(main,'/react-dom_client.js'))).default;
    const {AppProvider,useAppDispatch,useAppState}=await import(dep(source,'/store/store.tsx'));
    const {Chat}=await import('/src/components/Chat.tsx');
    const {ModalModels}=await import('/src/components/ModalModels.tsx');
    const {IconSprite}=await import('/src/components/Icons.tsx');
    document.querySelectorAll('[style*="position: fixed"]').forEach(e=>{if(e.textContent.includes('RUNTIME ERROR'))e.remove()});
    document.getElementById('root').remove();const host=document.createElement('div');host.id='root';document.body.append(host);
    function Bridge(){window.dispatch=useAppDispatch();window.state=useAppState();return React.createElement('div',{id:'app'},React.createElement(IconSprite),React.createElement(Chat),window.state.modalModels?React.createElement(ModalModels):null)}
    createRoot(host).render(React.createElement(AppProvider,null,React.createElement(Bridge)));
    window.secret='sk-browser0123456789abcdef';
    window.unknownToken=${JSON.stringify(unknownToken)};
    window.unknownJson=JSON.stringify({config:{token:window.unknownToken}});
    window.basicHeader="curl https://api.example.test -H 'Authorization: Basic dXNlcjpwYXNz'";
    window.escapedBasic='{"Authoriz'+String.fromCharCode(92)+'u0061tion":"'+String.fromCharCode(92)+'u0042asic dXNlcjpwYXNz"}';
    window.fetchCount=0;const trackedFetch=window.fetch.bind(window);window.fetch=(...args)=>{window.fetchCount++;return trackedFetch(...args)};
    window.nativeCalls=0;window.nativeProviderCalls=0;window.fixtureDisk=new Map();
    const trackedInvoke=async(cmd,args={})=>{
      window.nativeCalls++;
      if(cmd==='discover_model_catalog'){window.nativeProviderCalls++;throw Error('Basic rejection must not discover a provider catalog')}
      if(cmd==='persistent_kv_list')return [...fixtureDisk].map(([key,value])=>({key,value}));
      if(cmd==='list_configured_providers')return [];
      if(cmd==='persistent_kv_migrate_secrets')return 0;
      if(cmd==='persistent_kv_get')return fixtureDisk.get(args.key)||null;
      if(cmd==='persistent_kv_set'){fixtureDisk.set(args.key,args.value);return null}
      if(cmd==='persistent_kv_remove'){fixtureDisk.delete(args.key);return null}
      if(cmd==='persistent_kv_compare_exchange'){const value=fixtureDisk.get(args.key)||null;if(value!==args.expected)return {swapped:false,currentValue:value};if(args.value===null)fixtureDisk.delete(args.key);else fixtureDisk.set(args.key,args.value);return {swapped:true,currentValue:args.value}}
      return null;
    };
    window.__TAURI_INTERNALS__={invoke:trackedInvoke};
    window.paste=text=>{const data=new DataTransfer();data.setData('text/plain',text);document.querySelector('#chatInput').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))};
    window.interceptCopy=()=>{const copy=document.querySelector('.paste-config-intercept').cloneNode(true);copy.querySelectorAll('textarea,input').forEach(field=>field.remove());return copy.textContent};
  `);
  browser('wait', '#chatInput');
  evaluate(`dispatch({type:'SET',payload:{model:'',modalModels:false}})`);
  evaluate(`await (await import('/src/api/persistentKv.ts')).flushPersistentKv()`);
  evaluate(`check(!document.querySelector('.empty-setup,.paste-config-panel'),'首次只显示输入，不展开配置');check(fetchCount===0,'首次输入页不发起请求')`);
  browser('fill', '#chatInput', '保留我的原有草稿');
  evaluate(`fetchCount=0;nativeCalls=0;nativeProviderCalls=0;paste(unknownToken)`);
  browser('wait', '.paste-config-intercept');
  evaluate(`check(document.querySelector('#chatInput').value==='保留我的原有草稿','粘贴未知token保留原草稿');check(document.querySelector('.paste-config-intercept textarea').value===unknownToken,'未知token只进入专用配置面板');check(!JSON.stringify(state).includes(unknownToken),'未知token不进入应用状态');check(!JSON.stringify({...localStorage}).includes(unknownToken),'未知token不进入持久化');check(fetchCount===0&&nativeCalls===0,'拦截未知token时网络与原生调用均为0');`);
  browser('click', '.paste-config-intercept .primary');
  evaluate(`check(document.querySelector('.paste-config-intercept [aria-label="这个密钥是哪家的"]'),'未知token只要求用户明确选择厂商');check(!interceptCopy().includes(unknownToken),'厂商提示不回显未知token');check(fetchCount===0&&nativeCalls===0,'未知token的厂商选择不发请求');[...document.querySelectorAll('.paste-config-intercept button')].find(b=>b.textContent==='取消配置').click()`);
  evaluate(`check(!document.querySelector('.paste-config-intercept'),'取消未知token配置关闭面板');check(document.querySelector('#chatInput').value==='保留我的原有草稿','取消未知token仍保留原草稿');`);
  browser('fill', '#chatInput', unknownToken);
  browser('wait', '.paste-config-intercept');
  evaluate(`check(document.querySelector('#chatInput').value==='保留我的原有草稿','直接输入未知token保留原草稿');check(document.querySelector('.paste-config-intercept textarea').value===unknownToken,'直接输入未知token只进入专用配置面板');check(!JSON.stringify(state).includes(unknownToken)&&!JSON.stringify({...localStorage}).includes(unknownToken),'直接输入未知token不进入应用状态或持久化');check(fetchCount===0&&nativeCalls===0,'直接输入拦截没有网络或原生调用');`);
  browser('click', '.paste-config-intercept button[aria-label="取消配置"]');
  browser('fill', '#chatInput', '保留我的原有草稿');
  evaluate(`fetchCount=0;nativeCalls=0;paste(unknownJson)`);
  browser('wait', '.paste-config-intercept');
  evaluate(`check(document.querySelector('#chatInput').value==='保留我的原有草稿','JSON未知token粘贴保留原草稿');check(document.querySelector('.paste-config-intercept textarea').value===unknownJson,'JSON未知token只进入专用配置面板');check(!JSON.stringify(state).includes(unknownToken)&&!JSON.stringify({...localStorage}).includes(unknownToken),'JSON未知token不进入应用状态或持久化');check(fetchCount===0&&nativeCalls===0,'JSON未知token拦截没有网络或原生调用');`);
  browser('click', '.paste-config-intercept button[aria-label="取消配置"]');
  evaluate(`check(!document.querySelector('.paste-config-intercept'),'取消JSON配置关闭面板');check(document.querySelector('#chatInput').value==='保留我的原有草稿','取消JSON配置仍保留原草稿');`);
  evaluate(`paste(basicHeader)`);
  browser('wait', '.paste-config-intercept');
  evaluate(`check(document.querySelector('.paste-config-intercept textarea').value===basicHeader,'Basic认证头只进入专用配置面板');check(!JSON.stringify(state).includes('dXNlcjpwYXNz'),'Basic凭据不进入应用状态');check(!JSON.stringify({...localStorage}).includes('dXNlcjpwYXNz'),'Basic凭据不进入持久化');check(fetchCount===0,'拦截Basic认证头时没有发起模型请求')`);
  browser('click', '.paste-config-intercept .primary');
  evaluate(`check(document.querySelector('.paste-config-intercept .paste-config-panel [role=status]').textContent==='暂不支持 Basic 账号密码认证，请粘贴厂商提供的 API 密钥。','Basic认证显示明确的下一步');check(fetchCount===0,'拒绝Basic认证不发起连接请求');check(nativeCalls===0&&nativeProviderCalls===0,'拒绝Basic认证不调用原生模型桥或厂商目录');check(!interceptCopy().includes('dXNlcjpwYXNz'),'错误提示不回显认证值');paste(escapedBasic)`);
  browser('wait', '.paste-config-intercept');
  evaluate(`check(document.querySelector('.paste-config-intercept textarea').value===escapedBasic,'JSON转义Basic凭据只进入专用配置面板');check(!JSON.stringify(state).includes('dXNlcjpwYXNz'),'转义Basic凭据不进入应用状态');check(!JSON.stringify({...localStorage}).includes('dXNlcjpwYXNz'),'转义Basic凭据不进入持久化');check(fetchCount===0&&nativeCalls===0,'JSON转义Basic拦截不发起浏览器或原生请求')`);
  browser('click', '.paste-config-intercept .primary');
  evaluate(`check(document.querySelector('.paste-config-intercept .paste-config-panel [role=status]').textContent==='暂不支持 Basic 账号密码认证，请粘贴厂商提供的 API 密钥。','转义Basic认证显示固定拒绝说明');check(fetchCount===0&&nativeCalls===0,'拒绝转义Basic认证不发起任何模型请求');paste(secret)`);
  evaluate(`check(document.querySelector('#chatInput').value==='保留我的原有草稿','粘贴保留既有草稿');check(document.querySelector('.paste-config-intercept textarea').value===secret,'密钥只进入专用面板');check(!JSON.stringify(state).includes(secret),'密钥不进入应用状态');check(!JSON.stringify({...localStorage}).includes(secret),'密钥不进入持久化');paste('sk-second0123456789abcdef')`);
  evaluate(`check(document.querySelector('.paste-config-intercept textarea').value==='sk-second0123456789abcdef','再次粘贴更新配置');[...document.querySelectorAll('.paste-config-intercept button')].find(b=>b.textContent==='取消配置').click()`);
  evaluate(`check(!document.querySelector('.paste-config-intercept'),'取消移除面板');check(document.querySelector('#chatInput').value==='保留我的原有草稿','取消保留草稿');paste(secret)`);
  browser('wait', '.paste-config-intercept');
  evaluate(`dispatch({type:'SET',payload:{draftRevision:state.draftRevision+1}})`);
  evaluate(`check(!document.querySelector('.paste-config-intercept'),'切换对话清除密钥面板');dispatch({type:'SET',payload:{modalModels:true}})`);
  browser('wait', '.modal .paste-config-panel');
  browser('snapshot', '-i');
  browser('click', '.paste-config-advanced > summary');
  evaluate(`check(document.querySelector('.paste-config-advanced').open,'高级手动配置仍可展开');const body=document.querySelector('.paste-config-model-center');check(getComputedStyle(body).overflowY==='auto','模型中心可滚动');dispatch({type:'SET',payload:{modalModels:false}})`);
  // Real production verification and apply modules; only native service/network responses are fixtures.
  evaluate(`
    window.__CODEGHOST_TEST__=true;
    window.keys=new Map();window.disk=fixtureDisk;window.network=0;window.failSave=false;window.fixtureCommands=[];
    window.catalogTargets=[];window.probeTargets=[];window.expectedProbeKey=secret;
    window.__TAURI_INTERNALS__={invoke:async(cmd,a={})=>{
      fixtureCommands.push(cmd);
      if(cmd==='persistent_kv_list')return [...disk].map(([key,value])=>({key,value}));
      if(cmd==='persistent_kv_migrate_secrets')return 0;
      if(cmd==='list_configured_providers')return [...keys.keys()].map(id=>({id,has_key:true}));
      if(cmd==='discover_model_catalog'){catalogTargets.push(a.baseUrl);check(a.apiKey===expectedProbeKey,'目录只收到选中密钥');return [{id:'fixture-coder',capabilities:{tools:true}},{id:'fixture-mini',capabilities:{tools:true}}]}
      if(cmd==='set_api_key'){if(window.failSave)throw Error('fixture failure');keys.set(a.providerId,a.apiKey);return null}
      if(cmd==='get_api_key')return keys.get(a.providerId)||'';
      if(cmd==='delete_api_key'){keys.delete(a.providerId);return null}
      if(cmd==='persistent_kv_get')return disk.get(a.key)||null;
      if(cmd==='persistent_kv_set'){disk.set(a.key,a.value);return null}
      if(cmd==='persistent_kv_remove'){disk.delete(a.key);return null}
      if(cmd==='persistent_kv_compare_exchange'){const v=disk.get(a.key)||null;if(v!==a.expected)return {swapped:false,currentValue:v};if(a.value===null)disk.delete(a.key);else disk.set(a.key,a.value);return {swapped:true,currentValue:a.value}}
      return null;
    }};
    const originalFetch=window.fetch;
    window.fetch=async(url,init)=>{const origin=new URL(String(url)).origin;if(!['https://relay.example.net','https://api.deepseek.com'].includes(origin))return originalFetch(url,init);network++;check(init.redirect==='error','禁止重定向');const body=JSON.parse(init.body);probeTargets.push({origin,model:body.model});check(new Headers(init.headers).get('Authorization')==='Bearer '+expectedProbeKey,'探测只收到选中密钥');check(!init.body.includes(expectedProbeKey),'探测正文无密钥');const nonce=body.messages[0].content.match(/nonce "([^"]+)"/)[1];const event={choices:[{delta:{tool_calls:[{index:0,id:'probe-1',type:'function',function:{name:'codeghost_development_probe',arguments:JSON.stringify({nonce,code:'export const answer = 42;'})}}]},finish_reason:'tool_calls'}],usage:{prompt_tokens:80,completion_tokens:30}};return new Response('data: '+JSON.stringify(event)+'\\n\\ndata: [DONE]\\n\\n')};
    paste(JSON.stringify({apiKey:secret,baseURL:'https://relay.example.net/v1',model:'fixture-coder',protocol:'openai'}));
  `);
  browser('wait', '.paste-config-intercept');
  browser('click', '.paste-config-intercept .primary');
  browser('wait', '.paste-config-intercept strong');
  evaluate(`check(state.model==='','测试通过前后均不自动切换');check(!document.querySelector('.paste-config-intercept').textContent.includes(secret),'结果只显示掩码');window.failSave=true`);
  browser('click', '.paste-config-intercept .primary');
  browser('wait', '--text', '未能保存连接');
  evaluate(`check(state.model==='','保存失败保持原模型');window.failSave=false`);
  browser('click', '.paste-config-intercept .primary');
  browser('wait', '--fn', "state.model==='fixture-coder'");
  evaluate(`check(state.model==='fixture-coder','保存成功才选模型');check(keys.get(state.providerId)===secret,'凭据仅写系统服务夹具');check(!JSON.stringify(state).includes(secret),'最终应用状态无密钥');check(!JSON.stringify([...disk]).includes(secret),'配置存储无密钥');check(!JSON.stringify({...localStorage}).includes(secret),'会话与本地存储无密钥');check(network===1,'仅一次显式探测');const routing=JSON.parse(disk.get('codeghost.model-routing.v1'));check(routing.cheapModel.providerId===state.providerId&&routing.cheapModel.model==='fixture-mini'&&routing.readOnlyEconomyEnabled===true,'同连接经济模型保存并开启只读路由')`);
  evaluate(`window.previousProvider=state.providerId;window.conflictStart=network;window.catalogStart=catalogTargets.length;paste(JSON.stringify({OPENAI_API_KEY:secret,DEEPSEEK_API_KEY:secret,model:'fixture-coder'}))`);
  browser('wait', '.paste-config-intercept');
  browser('click', '.paste-config-intercept .primary');
  evaluate(`check(document.querySelector('.paste-config-intercept [aria-label="这个密钥是哪家的"]'),'厂商冲突显示可操作的厂商选择');check(network===conflictStart&&catalogTargets.length===catalogStart,'厂商确认前零请求');document.querySelector('.paste-config-intercept button[aria-label="选择 DeepSeek 深度求索"]').click();check(network===conflictStart&&catalogTargets.length===catalogStart,'选择厂商不发请求');check(state.providerId===previousProvider,'选择厂商不切换当前连接')`);
  browser('click', '.paste-config-intercept .primary');
  browser('wait', '.paste-config-intercept strong');
  evaluate(`check(network===conflictStart+1,'冲突恢复只探测一次');check(catalogTargets.at(-1)==='https://api.deepseek.com'&&probeTargets.at(-1).origin==='https://api.deepseek.com','只请求显式选择的厂商地址');check(state.providerId===previousProvider,'测试成功仍待明确保存');paste(JSON.stringify([{OPENAI_API_KEY:secret,model:'fixture-coder'},{DEEPSEEK_API_KEY:'sk-second0123456789abcdef',model:'fixture-mini'}]));window.expectedProbeKey='sk-second0123456789abcdef';window.conflictStart=network;window.catalogStart=catalogTargets.length`);
  browser('click', '.paste-config-intercept .primary');
  evaluate(`check(document.querySelector('.paste-config-intercept .primary').disabled,'多候选未选完不能连接');const field=[...document.querySelectorAll('.paste-config-intercept fieldset')].find(f=>f.querySelector('legend').textContent==='这次使用的密钥');field.querySelector('input[value="1"]').click()`);
  evaluate(`const field=[...document.querySelectorAll('.paste-config-intercept fieldset')].find(f=>f.querySelector('legend').textContent==='这次使用的密钥');check(field.querySelector('input[value="1"]').checked,'选中密钥已显示');check(document.querySelector('.paste-config-intercept .primary').disabled,'模型未选仍不能连接');const modelField=[...document.querySelectorAll('.paste-config-intercept fieldset')].find(f=>f.querySelector('legend').textContent==='优先测试的模型');modelField.querySelector('input[value="1"]').click()`);
  browser('wait', '.paste-config-intercept .primary:not(:disabled)');
  evaluate(`const field=[...document.querySelectorAll('.paste-config-intercept fieldset')].find(f=>f.querySelector('legend').textContent==='优先测试的模型');check(field.querySelector('input[value="1"]').checked,'选中模型已显示');check(network===conflictStart&&catalogTargets.length===catalogStart,'逐项选择没有请求')`);
  browser('click', '.paste-config-intercept .primary');
  evaluate(`check(document.querySelector('.paste-config-intercept [aria-label="这个密钥是哪家的"]'),'多候选选择后可确认厂商');document.querySelector('.paste-config-intercept button[aria-label="选择 DeepSeek 深度求索"]').click();check(network===conflictStart&&catalogTargets.length===catalogStart,'确认厂商仍不请求或保存')`);
  browser('click', '.paste-config-intercept .primary');
  browser('wait', '.paste-config-intercept strong');
  evaluate(`check(network===conflictStart+1&&probeTargets.at(-1).model==='fixture-mini','保留明确选中的模型并只测试一次');check(catalogTargets.at(-1)==='https://api.deepseek.com'&&probeTargets.at(-1).origin==='https://api.deepseek.com','多候选仍只请求一个已选地址');check(state.providerId===previousProvider,'验证不切换已有连接')`);
  browser('click', '.paste-config-intercept .primary');
  browser('wait', '.composer');
  evaluate(`check(state.model==='fixture-mini'&&state.providerId!==previousProvider,'保存后才选用新独立连接');check(keys.get(state.providerId)===expectedProbeKey,'保存所选密钥');check(!JSON.stringify(state).includes(expectedProbeKey)&&!JSON.stringify([...disk]).includes(expectedProbeKey)&&!JSON.stringify({...localStorage}).includes(expectedProbeKey),'冲突恢复不会把密钥写入应用状态或普通存储')`);
  browser('screenshot', evidence + 'saved.png');
  writeFileSync(evidence + 'result.json', JSON.stringify({ passed: true, realComponents: true, nativeAndNetwork: 'fixtures', scenarios: ['first-start','basic-auth-rejection-no-network-or-native-call','escaped-json-basic-auth-rejection','paste-preserves-draft','repeat-paste','cancel','session-switch','model-center-advanced-scroll','tool-probe','save-failure','save-before-selection','provider-conflict-confirmation-no-request','multiple-keys-models-provider-recovery','selected-provider-address-and-model-only','secret-not-in-state-or-storage'] }, null, 2));
  console.log('粘贴配置浏览器验收通过：含普通及JSON转义Basic拒绝、零请求、三入口、取消/会话隔离、厂商冲突与多候选恢复、选定地址和模型及保存流程。服务响应为夹具。');
} catch (error) {
  writeFileSync(evidence + 'failure-summary.txt', browser('eval', `(async()=>{const {persistenceIssues}=await import('/src/api/persistentKv.ts');return JSON.stringify({commands:window.fixtureCommands,keys:window.keys?.size,disk:window.disk?.size,issues:persistenceIssues(),model:window.state?.model})})()`));
  writeFileSync(evidence + 'failure-state.txt', browser('snapshot'));
  browser('screenshot', evidence + 'failure.png');
  throw error;
} finally { browser('close'); }
