import assert from 'node:assert/strict';
import { checkModelForm } from './model-form-browser-checks.mjs';

/** 真实主输入区和完整设置页：入口去重，已有网络限制在设置内继续可管理。 */
export async function checkModelSettingsEntry({ evaluate, command, viewport, screenshot }) {
  const settle = () => evaluate('new Promise(r=>setTimeout(r,240))');
  const wait = async expression => {
    for (let n=0;n<60;n++) { if(await evaluate(`Boolean(${expression})`)) return; await evaluate('new Promise(r=>setTimeout(r,40))'); }
    throw Error('未达到界面状态：'+expression);
  };
  const click = async selector => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); await settle(); };
  const checkToolbar = async () => {
    const result=await evaluate(`(()=>{
      const box=document.querySelector('.composer-box'),bar=box.querySelector('.ctrl-bar'),rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}};
      return{bar:rect(bar),controls:['.workspace-session','.cg-voice-trigger','.sel-model','.send-btn'].map(s=>({selector:s,...rect(bar.querySelector(s))})),
        wrap:getComputedStyle(bar).flexWrap,overflow:bar.scrollWidth>bar.clientWidth+1,pageOverflow:document.documentElement.scrollWidth>innerWidth+1,
        oldEntry:!!document.querySelector('.model-data-flow,.model-data-trigger,.model-data-content'),models:bar.querySelectorAll('.sel-model').length};
    })()`);
    assert.equal(result.oldEntry,false);assert.equal(result.models,1);assert.equal(result.wrap,'nowrap');assert.equal(result.overflow,false);assert.equal(result.pageOverflow,false);
    for(const control of result.controls)assert.ok(control.width>=20&&control.x>=result.bar.x-1&&control.right<=result.bar.right+1,JSON.stringify(control));
    for(let i=1;i<result.controls.length;i++)assert.ok(result.controls[i-1].right<=result.controls[i].x+1,'输入工具不得重叠');
    return result;
  };
  const openSettings=async()=>{
    await evaluate("window.composerNoise.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'models',mmProvider:'oneapi-form-fixture'}})");
    await wait("document.querySelector('.settings-models')");await settle();
  };
  const closeSettings=async()=>{await click('button.settings-back');await wait("!document.querySelector('.settings-workspace')");};
  // 先保留已启用限制，保证升级后的入口变动不悄悄放开出站请求。
  await evaluate("window.modelSettingsFixture.policy(true);window.composerNoise.dispatch({type:'SET',payload:{sessionId:'',draftRevision:window.composerNoise.snapshot().draftRevision+1}})");
  await wait("document.querySelector('.composer--landing')");await settle();
  const landing=await checkToolbar();await screenshot(viewport.name+'-landing');
  await evaluate("document.querySelector('#chatInput').focus()");await command('Input.insertText',{text:'模型设置归并后保留这段草稿'});await settle();
  const draft=await evaluate("document.querySelector('#chatInput').value");
  await click('.sel-model');
  assert.ok(await evaluate("!!document.querySelector('.model-dropdown')"),'原模型选择器仍可打开');
  await click('.sel-model');
  await openSettings();
  assert.equal(await evaluate("document.querySelectorAll('#model-base-url').length"),1);
  assert.equal(await evaluate("document.querySelectorAll('[aria-label=\"模型仅连接本机\"]').length"),0,'模型页无重复出站限制');
  const tabs=await evaluate("[...document.querySelectorAll('[aria-label=\"模型运行位置\"] button')].map(e=>e.textContent)");
  assert.deepEqual(tabs,['官方渠道','第三方供应商','本地直连','原生订阅 / CLI']);
  await screenshot(viewport.name+'-settings');
  const form=await checkModelForm({evaluate,command,viewport,screenshot});
  await evaluate("window.composerNoise.dispatch({type:'SET',payload:{settingsInitialTab:'security'}})");
  await click('button[aria-label="安全与权限"]');
  await wait("document.querySelector('[aria-label=\"模型仅连接本机\"]')");
  await closeSettings();assert.equal(await evaluate("document.querySelector('#chatInput').value"),draft);
  await openSettings();
  assert.equal(await evaluate("document.querySelectorAll('[aria-label=\"模型仅连接本机\"]').length"),0);
  await click('button[aria-label="安全与权限"]');
  await wait("document.querySelector('[aria-label=\"模型仅连接本机\"]').getAttribute('aria-checked')==='true'");
  await click('[aria-label="模型仅连接本机"]');
  await wait("document.querySelector('[aria-label=\"模型仅连接本机\"]').getAttribute('aria-checked')==='false'");
  await evaluate('window.modelSettingsFixture.failWrite(true)');await click('[aria-label="模型仅连接本机"]');
  await wait("document.querySelector('[aria-label=\"模型网络访问\"] [role=alert]')");
  assert.equal(await evaluate("document.querySelector('[aria-label=\"模型仅连接本机\"]').getAttribute('aria-checked')"),'false');
  await evaluate('window.modelSettingsFixture.failWrite(false)');await closeSettings();
  assert.equal(await evaluate("document.querySelector('#chatInput').value"),draft);
  await evaluate("window.composerNoise.dispatch({type:'SET',payload:{sessionId:'visual'}})");await wait("!document.querySelector('.composer--landing')");await settle();
  const conversation=await checkToolbar();await screenshot(viewport.name+'-conversation');
  return{landing,conversation,tabs,form,checks:'无重复徽章或浮层、模型选择保留、设置单一开关、旧策略/保存失败/切页持久化/草稿保留'};
}
