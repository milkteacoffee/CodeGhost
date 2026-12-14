import assert from 'node:assert/strict';

/** 真实Shell/设置/粘贴路径；页面和模型均为隔离合成夹具，禁止发送模型请求。 */
export async function checkModelCapabilities({page,viewport,screenshot}) {
  await page.evaluate(async()=>{
    const {saveProviderOverride}=await import('/src/api/providerConfig.ts');
    const models=['chat-text-only','chat-vision','unknown-custom','gpt-image-1','native-image-chat','gpt-6.1-sol'];
    saveProviderOverride('openai',{enabled:true,models,flagshipModel:'chat-text-only',modelCapabilities:{
      'chat-text-only':{vision:false,contextTokens:128000},'chat-vision':{vision:true,contextTokens:1000000},
      'native-image-chat':{vision:true,outputTypes:['text','image']}}});
    window.composerNoise.dispatch({type:'SET',payload:{providerId:'openai',mmProvider:'openai',model:'chat-text-only',modelSelectionExplicit:true,
      sessionId:'',sideTab:'sessions',modalSettings:false,modalModels:false,modelPanelOpen:false}});
  });
  const choose=async model=>{
    if(!await page.locator('.model-dropdown').count())await page.locator('.sel-model').click();
    await page.getByRole('button',{name:'选择模型：'+model,exact:true}).click();
    await page.waitForFunction(m=>window.composerNoise.snapshot().model===m,model);
  };
  await page.locator('.sel-model').click();
  const picker=page.locator('.mp-col-models');
  assert.match(await picker.getByRole('button',{name:'选择模型：chat-vision',exact:true}).innerText(),/视觉[\s\S]*1M/);
  assert.match(await picker.getByRole('button',{name:'选择模型：gpt-image-1',exact:true}).innerText(),/图片生成/);
  assert.match(await picker.getByRole('button',{name:'选择模型：native-image-chat',exact:true}).innerText(),/视觉[\s\S]*图片生成/);
  assert.match(await picker.getByRole('button',{name:'选择模型：unknown-custom',exact:true}).innerText(),/待确认/);
  assert.match(await picker.getByRole('button',{name:'选择模型：gpt-6.1-sol',exact:true}).innerText(),/视觉[\s\S]*1\.05M/);
  assert.equal(await picker.locator('.model-output-text').count(),0);
  await page.waitForTimeout(220);
  await screenshot(viewport.name+'-model-picker');
  await choose('chat-text-only');
  // 经过真实Chat.onPaste -> readAttachmentBlob -> 草稿附件 -> 输入提示，不发送。
  await page.locator('#chatInput').fill('保留这段需求和粘贴的图片');
  await page.evaluate(()=>{
    const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
    const data=new DataTransfer();data.items.add(new File([png],'capability-fixture.png',{type:'image/png'}));
    document.querySelector('#chatInput').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  });
  await page.getByRole('status',{name:'图片输入能力提示'}).waitFor();
  assert.match(await page.locator('.model-image-input-notice').innerText(),/不支持图片输入[\s\S]*附件已保留/);
  assert.equal(await page.locator('.attachment-chip').count(),1);
  await screenshot(viewport.name+'-image-input-warning');
  await choose('chat-vision');await page.waitForFunction(()=>!document.querySelector('.model-image-input-notice'));
  assert.equal(await page.locator('.attachment-chip').count(),1);assert.equal(await page.locator('#chatInput').inputValue(),'保留这段需求和粘贴的图片');
  await choose('unknown-custom');await page.locator('.model-image-input-notice').waitFor();assert.match(await page.locator('.model-image-input-notice').innerText(),/尚未确认/);

  const saved=await page.evaluate(async()=>JSON.stringify((await import('/src/api/providerConfig.ts')).getProviderOverride('openai')));
  await page.evaluate(()=>window.composerNoise.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'models',mmProvider:'openai',modelPanelOpen:false}}));
  const row=model=>page.locator(`.model-settings-row[data-model="${model}"]`);
  await row('chat-vision').waitFor();await row('chat-vision').scrollIntoViewIfNeeded();
  assert.match(await row('chat-vision').innerText(),/视觉[\s\S]*1M/);assert.equal(await page.locator('.mm-model-choice .model-output-text').count(),0);
  const test=row('chat-vision').getByRole('button',{name:'测试连接 chat-vision',exact:true});
  await page.locator('#model-search').focus();await page.locator('#mm-select-heading').hover();await page.waitForTimeout(180);
  assert.equal(await test.evaluate(e=>getComputedStyle(e).opacity),'0');
  await row('chat-vision').hover();await page.waitForTimeout(180);assert.equal(await test.evaluate(e=>getComputedStyle(e).opacity),'1');
  await screenshot(viewport.name+'-model-settings');
  await row('chat-text-only').getByRole('button',{name:'编辑 chat-text-only 的能力',exact:true}).focus();
  await row('chat-text-only').getByRole('button',{name:'编辑 chat-text-only 的能力',exact:true}).click();
  await page.getByRole('combobox',{name:'chat-text-only 图片输入',exact:true}).click();
  await page.getByRole('option',{name:'支持文本与图片',exact:true}).click();
  await page.getByRole('spinbutton',{name:'chat-text-only 上下文窗口',exact:true}).fill('256000');
  assert.match(await row('chat-text-only').locator('.model-capability-badges').innerText(),/视觉[\s\S]*256K/);
  assert.equal(await page.evaluate(async()=>JSON.stringify((await import('/src/api/providerConfig.ts')).getProviderOverride('openai'))),saved);
  await page.getByRole('button',{name:'关闭模型能力编辑',exact:true}).click();
  await row('chat-vision').getByRole('button',{name:'将 chat-vision 设为默认',exact:true}).focus();
  await row('chat-vision').getByRole('button',{name:'将 chat-vision 设为默认',exact:true}).click();assert.equal(await row('chat-vision').locator('.model-row-default').count(),1);
  await row('unknown-custom').getByRole('button',{name:'移除可用模型 unknown-custom',exact:true}).focus();
  await row('unknown-custom').getByRole('button',{name:'移除可用模型 unknown-custom',exact:true}).click();assert.equal(await row('unknown-custom').count(),0);
  await page.locator('.mm-actions').getByRole('button',{name:/保存/}).click();
  await page.waitForFunction(async()=>{const c=(await import('/src/api/providerConfig.ts')).getProviderOverride('openai');return c.modelCapabilities?.['chat-text-only']?.vision===true&&c.flagshipModel==='chat-vision'&&!c.models.includes('unknown-custom')});
  await page.getByRole('button',{name:'返回工作区',exact:true}).click();
  await choose('chat-text-only');await page.waitForFunction(()=>!document.querySelector('.model-image-input-notice'));
  assert.equal(await page.locator('.attachment-chip').count(),1);
  await page.locator('.sel-model').click();assert.match(await page.locator('.mp-col-models').getByRole('button',{name:'选择模型：chat-text-only',exact:true}).innerText(),/视觉[\s\S]*256K/);
  assert.equal(await page.locator('.mp-col-models').getByRole('button',{name:'选择模型：unknown-custom',exact:true}).count(),0);
  const geometry=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth+1,badges:[...document.querySelectorAll('.model-dropdown .model-capability-badge')].map(e=>({height:e.getBoundingClientRect().height,button:!!e.closest('button')?.classList.contains('model-output-badge')}))}));
  assert.equal(geometry.overflow,false);assert.ok(geometry.badges.every(b=>b.height<=20*viewport.zoom+1));
  await screenshot(viewport.name+'-saved-capabilities');
  return {picker:true,settings:true,hoverAndKeyboard:true,draftIsolation:true,savedCapabilities:true,defaultAndRemoval:true,realPaste:true,imagePreserved:true,unknownDistinguished:true,geometry};
}
