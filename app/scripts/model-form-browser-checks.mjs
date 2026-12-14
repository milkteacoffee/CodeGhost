import assert from 'node:assert/strict';

/** 完整设置中的实际控件交互；不读取或记录输入框密钥值。 */
export async function checkModelForm({ evaluate, command, viewport, screenshot }) {
  const settle = () => evaluate('new Promise(r=>setTimeout(r,150))');
  const click = async selector => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'})`); await settle();
    const p = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});
    await command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});await settle();
  };
  const form = await evaluate(`(()=>{
    const panel=document.querySelector('.settings-models'),field=document.querySelector('#model-base-url'),style=getComputedStyle(field),r=panel.getBoundingClientRect();
    return{width:r.width,zoom:parseFloat(getComputedStyle(document.querySelector('#app')).zoom)||1,
      grouped:!!field.closest('[data-slot=field-group]'),label:document.querySelector('label[for=model-base-url]')?.textContent,
      providers:!!document.querySelector('.mm-provider-list'),
      background:style.backgroundColor,shadow:style.boxShadow,manager:!!document.querySelector('.mm-model-manager'),
      masked:document.querySelector('#model-api-key').type,overflow:document.documentElement.scrollWidth>innerWidth+1};
  })()`);
  assert.ok(form.width > 0, JSON.stringify(form));
  assert.equal(form.grouped,true); assert.equal(form.providers,true); assert.equal(form.manager,true);
  assert.notEqual(form.background,'rgba(0, 0, 0, 0)'); assert.equal(form.masked,'password'); assert.equal(form.overflow,false);
  await click('label[for="model-base-url"]'); assert.equal(await evaluate('document.activeElement.id'),'model-base-url');
  await click('[aria-label="显示密钥"]'); assert.equal(await evaluate("document.querySelector('#model-api-key').type"),'text');
  await click('[aria-label="隐藏密钥"]'); assert.equal(await evaluate("document.querySelector('#model-api-key').type"),'password');
  const original=await evaluate('window.modelSettingsFixture.savedModel()');
  await click('[aria-label="将 gpt-4o 设为默认"]');
  for(let n=0;n<110;n++) { if(await evaluate("window.modelSettingsFixture.savedModel()==='gpt-4o'"))break; await settle(); }
  assert.equal(await evaluate('window.modelSettingsFixture.savedModel()'),'gpt-4o','模型选择自动保存：' + await evaluate("document.querySelector('.settings-models').innerText"));
  await click(`[aria-label="将 ${original} 设为默认"]`);
  for(let n=0;n<110;n++) { if(await evaluate(`window.modelSettingsFixture.savedModel()===${JSON.stringify(original)}`))break; await settle(); }
  assert.equal(await evaluate('window.modelSettingsFixture.savedModel()'),original);
  await click('#model-search'); await command('Input.insertText',{text:'no-such-model-fixture'}); await settle();
  assert.equal(await evaluate("document.querySelectorAll('.mm-model-selection .model-settings-row').length"),0);
  await evaluate("(()=>{const field=document.querySelector('#model-search');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'');field.dispatchEvent(new Event('input',{bubbles:true}));})()");await settle();
  assert.equal(await evaluate("document.querySelectorAll('.mm-model-selection .model-settings-row').length"),4);
  await screenshot(viewport.name+'-form');
  return {form,checks:'供应商分栏、连接字段、显隐密钥、默认模型自动保存、搜索与清除'};
}
