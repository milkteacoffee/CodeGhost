import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置独立浏览器 CLI 与 Chromium 路径');
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:5173';
assert.equal(new URL(base).hostname, '127.0.0.1');
const session = `codeghost-model-configuration-${process.pid}`;
const evidenceRoot = fileURLToPath(new URL('../../.dgb-local/model-controls-20261028/browser/', import.meta.url));
mkdirSync(evidenceRoot, { recursive: true });
const evidence = mkdtempSync(path.join(evidenceRoot, 'attempt-'));
const results = [];

function browser(...args) {
  if (args[0] === 'click') browser('scrollintoview', args[1]);
  if (args[0] === '--executable-path') {
    const log = path.join(evidence, 'launch.log');
    const descriptor = openSync(log, 'w');
    try {
      const result = spawnSync(cli, ['--session', session, ...args], { windowsHide: true, timeout: 30000, stdio: ['ignore', descriptor, descriptor] });
      if (result.error || result.status !== 0) throw new Error(result.error?.message || readFileSync(log, 'utf8'));
      return readFileSync(log, 'utf8');
    } finally { closeSync(descriptor); }
  }
  const result = spawnSync(cli, ['--session', session, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (result.error || result.status !== 0) throw new Error(`${args[0]}: ${result.error?.message || result.stderr || result.stdout}`);
  return result.stdout;
}

function evaluate(body) { return browser('eval', `(async()=>{const check=(value,message)=>{if(!value)throw Error(message)};${body};return 'passed'})()`); }
function check(label, body) { assert.match(evaluate(body), /passed/); results.push(label); }
function choose(selector, label) {
  browser('click', selector);
  browser('wait', '[role="listbox"]');
  evaluate(`const option=[...document.querySelectorAll('[role="option"]')].find(item=>item.textContent.trim()===${JSON.stringify(label)});check(option,'选择项存在');option.click()`);
}

try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '#chatInput');
  browser('snapshot', '-i');
  evaluate(`
    const source=await (await fetch('/src/components/Chat.tsx')).text();
    const main=await (await fetch('/src/main.tsx')).text();
    const dependency=(text,part)=>[...text.matchAll(/from "([^"]+)"/g)].map(match=>match[1]).find(url=>url.includes(part));
    const React=(await import(dependency(source,'/react.js'))).default;
    window.fixtureErrors=[];window.addEventListener('error',event=>window.fixtureErrors.push(event.message));window.addEventListener('unhandledrejection',event=>window.fixtureErrors.push(String(event.reason)));
    const {createRoot}=(await import(dependency(main,'/react-dom_client.js'))).default;
    const {AppProvider,useAppDispatch,useAppState}=await import(dependency(source,'/store/store.tsx'));
    const {ModalModels}=await import('/src/components/ModalModels.tsx');
    const {ModelPanel}=await import('/src/components/ModelPanel.tsx');
    const {IconSprite}=await import('/src/components/Icons.tsx');
    const config=await import('/src/api/providerConfig.ts');
    const disk=new Map();const credentials=new Map([['oneapi','synthetic-browser-key']]);
    window.fixtureWrites=0;window.fixtureUnexpected=[];
    window.__CODEGHOST_TEST__=true;
    window.__TAURI_INTERNALS__={invoke:async(command,args={})=>{
      if(command==='persistent_kv_list')return [...disk].map(([key,value])=>({key,value}));
      if(command==='persistent_kv_migrate_secrets')return 0;
      if(command==='persistent_kv_get')return disk.get(args.key)??null;
      if(command==='persistent_kv_set'){disk.set(args.key,args.value);return;}
      if(command==='persistent_kv_remove'){disk.delete(args.key);return;}
      if(command==='persistent_kv_compare_exchange'){const currentValue=disk.get(args.key)??null;if(currentValue!==args.expected)return{swapped:false,currentValue};if(args.value===null)disk.delete(args.key);else disk.set(args.key,args.value);return{swapped:true,currentValue:args.value};}
      if(command==='get_api_key')return credentials.get(args.providerId)??'';
      if(command==='set_api_key'){check(args.apiKey==='synthetic-browser-key','仅合成凭据');credentials.set(args.providerId,args.apiKey);window.fixtureWrites++;return;}
      if(command==='list_configured_providers')return [...credentials.keys()].map(id=>({id,has_key:true}));
      window.fixtureUnexpected.push(command);throw Error('测试拒绝其它原生操作');
    }};
    config.saveProviderOverride('oneapi',{baseUrl:'https://relay.example/v1',protocol:'openai',enabled:true,models:['deepseek-v4.1-flash','qwen3.7-plus','o3','unknown-model'],flagshipModel:'deepseek-v4.1-flash',pricing:{'deepseek-v4.1-flash':{inputPerMillion:2,outputPerMillion:6,currency:'CNY'}}});
    window.fixtureConfig=config;
    document.getElementById('root').remove();const host=document.createElement('div');host.id='root';document.body.append(host);
    function Bridge(){const state=useAppState();const dispatch=useAppDispatch();React.useEffect(()=>{window.fixtureState=state;window.fixtureDispatch=dispatch;window.fixtureReady=true},[state,dispatch]);return React.createElement('div',{id:'app'},React.createElement(IconSprite),state.modalModels?React.createElement(ModalModels):null,React.createElement('div',{style:{position:'fixed',bottom:40,right:40}},state.modelPanelOpen?React.createElement(ModelPanel,{selection:{providerId:state.providerId,model:state.model}}):null));}
    createRoot(host).render(React.createElement(AppProvider,null,React.createElement(Bridge)));
    for(let attempt=0;attempt<100&&!window.fixtureReady;attempt++)await new Promise(resolve=>setTimeout(resolve,20));check(window.fixtureReady,'测试桥接已提交挂载');
  `);
  evaluate(`window.fixtureDispatch({type:'SET',payload:{modalModels:true,mmProvider:'oneapi',providerId:'oneapi',model:'deepseek-v4.1-flash'}});for(let attempt=0;attempt<100&&!window.fixtureState.modalModels;attempt++)await new Promise(resolve=>setTimeout(resolve,20));check(window.fixtureState.modalModels,'测试状态已更新：'+String(window.fixtureDispatch))`);
  browser('wait', '[aria-label="密钥或配置"]');
  evaluate(`[...document.querySelectorAll('summary')].find(summary=>summary.textContent.includes('手动配置')).click()`);
  evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent.includes('高级配置（可选）')).click()`);
  browser('wait', '#pricing-model');
  check('实际模型中心补齐四项价格与倍率', `check(document.querySelector('#pricing-inputPerMillion').value==='2','加载已有输入价');check(document.querySelector('#pricing-cacheReadPerMillion')&&document.querySelector('#pricing-cacheWritePerMillion')&&document.querySelector('#pricing-multiplier'),'缓存与倍率可编辑')`);
  browser('fill', '#pricing-cacheReadPerMillion', '0.2');
  browser('fill', '#pricing-cacheWritePerMillion', '3');
  browser('fill', '#pricing-multiplier', '1.5');
  choose('#pricing-model', 'qwen3.7-plus');
  check('切换计价模型不复制其他模型价格', `check(document.querySelector('#pricing-inputPerMillion').value==='','新模型保持未知');check(document.querySelector('#pricing-cacheReadPerMillion').value==='','缓存价格不串模型')`);
  browser('fill', '#pricing-inputPerMillion', '0.4');
  browser('fill', '#pricing-outputPerMillion', '1.6');
  choose('#pricing-model', 'deepseek-v4.1-flash');
  check('切回模型仍保留未保存的独立价格', `check(document.querySelector('#pricing-cacheReadPerMillion').value==='0.2','缓存读价草稿保留');check(document.querySelector('#pricing-multiplier').value==='1.5','倍率草稿保留')`);
  browser('set', 'viewport', '1280', '900');
  browser('scrollintoview', '[aria-label="模型价格与倍率"]');
  browser('screenshot', path.join(evidence, 'pricing-wide.png'));
  browser('set', 'viewport', '900', '800');
  check('窄窗口价格控件不溢出', `const panel=document.querySelector('[aria-label="模型价格与倍率"]');check(panel.scrollWidth<=panel.clientWidth+1,'价格网格不溢出');for(const input of panel.querySelectorAll('input'))check(input.clientWidth>=120,'输入框可用宽度')`);
  browser('screenshot', path.join(evidence, 'pricing-narrow.png'));
  browser('fill', '#pricing-multiplier', '0');
  evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='保存').click()`);
  check('非法倍率在凭据写入前拒绝', `check(window.fixtureWrites===0,'无凭据副作用');check(!window.fixtureConfig.getProviderOverride('oneapi').pricing['deepseek-v4.1-flash'].multiplier,'配置未被覆盖')`);
  browser('fill', '#pricing-multiplier', '1.5');
  evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='保存').click();for(let attempt=0;attempt<50;attempt++){if(window.fixtureConfig.getProviderOverride('oneapi').pricing['deepseek-v4.1-flash'].multiplier===1.5)break;await new Promise(resolve=>setTimeout(resolve,30));}`);
  check('保存后两个模型价格与倍率独立落盘', `const prices=window.fixtureConfig.getProviderOverride('oneapi').pricing;check(prices['deepseek-v4.1-flash'].cacheReadPerMillion===0.2&&prices['deepseek-v4.1-flash'].cacheWritePerMillion===3&&prices['deepseek-v4.1-flash'].multiplier===1.5,'四项缓存倍率保存');check(prices['qwen3.7-plus'].inputPerMillion===0.4&&prices['qwen3.7-plus'].outputPerMillion===1.6,'另一模型保存');check(window.fixtureWrites===1,'仅一次凭据保存')`);
  evaluate(`window.fixtureDispatch({type:'SET',payload:{mmProvider:'gemini'}})`);
  browser('wait', '[aria-label="密钥或配置"]');
  check('Gemini 在禁止外网的浏览器中使用内置星芒', `const icon=document.querySelector('.mm-item.active use[href="#pv-gemini"]');check(icon,'引用本地 SVG');const symbol=document.querySelector('#pv-gemini');check(symbol.querySelector('path').getAttribute('fill').includes('gemini-brand-gradient'),'彩色星芒已内嵌');check(getComputedStyle(symbol.ownerSVGElement).display!=='none','渐变资源不能 display none');check(icon.getBBox().width>0&&icon.getBBox().height>0,'图标具有实际绘制区域');check(![...document.images].some(image=>image.src.includes('aistudio.google')),'不依赖谷歌图片请求')`);
  browser('scrollintoview', '.mm-item.active');
  browser('screenshot', path.join(evidence, 'gemini-offline.png'));
  evaluate(`window.fixtureDispatch({type:'SET',payload:{modalModels:false,modelPanelOpen:true,power:'极限',thinking:true}})`);
  browser('wait', '[aria-label="当前模型思考设置"]');
  check('DeepSeek 面板只显示低高最高且旧极限回退高', `const panel=document.querySelector('[aria-label="当前模型思考设置"]');check([...panel.querySelectorAll('.mp-chip')].map(button=>button.textContent).join(',')==='低,高,最高','模型真实档位');check(panel.querySelector('[aria-label="高思考"]').getAttribute('aria-pressed')==='true','旧档位规范化')`);
  browser('screenshot', path.join(evidence, 'thinking-deepseek.png'));
  evaluate(`window.fixtureDispatch({type:'SET',payload:{model:'qwen3.7-plus'}})`);
  check('同一中转 Qwen 只有开关', `const panel=document.querySelector('[aria-label="当前模型思考设置"]');check(!panel.querySelector('.mp-chip')&&panel.querySelector('[role="switch"]'),'没有虚假强度')`);
  browser('screenshot', path.join(evidence, 'thinking-toggle.png'));
  evaluate(`window.fixtureDispatch({type:'SET',payload:{model:'o3',thinking:false}})`);
  check('仅低中高的模型不显示关闭开关', `const panel=document.querySelector('[aria-label="当前模型思考设置"]');check(panel.querySelectorAll('.mp-chip').length===3&&!panel.querySelector('[role="switch"]'),'仅三个有效程度');check(panel.textContent.includes('不可关闭'),'明确关闭限制')`);
  evaluate(`window.fixtureDispatch({type:'SET',payload:{model:'unknown-model'}})`);
  check('未知模型跟随默认且不发明强度', `const panel=document.querySelector('[aria-label="当前模型思考设置"]');check(!panel.querySelector('.mp-chip,[role="switch"]')&&panel.textContent.includes('跟随模型默认'),'未知能力安全回退');check(window.fixtureUnexpected.length===0,'无其它原生调用')`);
  writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ kind: 'isolated-browser-synthetic-native', results }, null, 2));
  console.log(`PASS ${results.length} 项模型配置浏览器回归；${evidence}`);
} catch (error) {
  writeFileSync(path.join(evidence, 'failure.txt'), String(error.stack || error));
  try { writeFileSync(path.join(evidence, 'failure-snapshot.txt'), browser('snapshot', '-i')); writeFileSync(path.join(evidence, 'failure-state.json'), browser('eval', 'JSON.stringify({state:window.fixtureState,errors:window.fixtureErrors,unexpected:window.fixtureUnexpected,html:document.getElementById("root")?.innerHTML?.slice(-1500)})')); browser('screenshot', path.join(evidence, 'failure.png')); } catch {}
  throw error;
} finally { try { browser('close'); } catch {} }
