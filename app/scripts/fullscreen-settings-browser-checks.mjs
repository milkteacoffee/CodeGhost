import assert from 'node:assert/strict';
import { checkSettingsDensity, checkSettingsPages } from './fullscreen-settings-density-checks.mjs';
import { checkPersistenceRetry } from './persistence-retry-browser-checks.mjs';

/** 真实React与独立Chrome验证导航、受控开关和返回；存储及IPC均为合成夹具。 */
export async function runFullscreenSettingsChecks({ evaluate, command, screenshot, report, origin, listeners }) {
  const settle = () => evaluate('new Promise(r=>setTimeout(r,240))');
  const fill = async (selector, value) => {
    await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('missing input');e.focus();const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await settle();
  };
  const click = async selector => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); await settle(); };
  const filter = async text => {
    await evaluate(`[...document.querySelectorAll('.skills-filters button')].find(e=>e.textContent===${JSON.stringify(text)}).click()`); await settle();
  };
  for (const viewport of [{ name: 'wide-dark', width: 1600, height: 1000, zoom: 1, theme: 'dark' },
    { name: 'desktop-light', width: 1280, height: 900, zoom: 1, theme: 'light' },
    { name: 'compact-dark', width: 1100, height: 900, zoom: 1, theme: 'dark' },
    { name: 'desktop-125', width: 1600, height: 1000, zoom: 1.25, theme: 'dark' },
    { name: 'desktop-150', width: 1680, height: 1080, zoom: 1.5, theme: 'dark' }]) {
    await command('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    const loaded = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('页面加载超时')), 30000);
      listeners.set('Page.loadEventFired', [() => { clearTimeout(timer); resolve(); }]); });
    await command('Page.navigate', { url: origin + '/fullscreen-settings-preview' }); await loaded;
    const until = Date.now() + 20000;
    while (!await evaluate('Boolean(window.fullscreenSettings?.ready && document.querySelector("#chatInput"))')) {
      if (Date.now() > until) throw Error('工作台未就绪'); await new Promise(resolve => setTimeout(resolve, 50));
    }
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.fullscreenSettings.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}'}})`);
    const storageRecovery=await checkPersistenceRetry({evaluate,command,screenshot,viewport});
    await fill('#chatInput', '保留这个未发送的工作区草稿');
    await evaluate("window.fullscreenSettings.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'general'}})");
    const settingsUntil = Date.now() + 15000;
    while (!await evaluate('Boolean(document.querySelector("[role=switch][aria-label=修改后自动验证]"))')) {
      if (Date.now() > settingsUntil) throw Error('设置内容未加载'); await new Promise(resolve => setTimeout(resolve, 50));
    }
    await settle();
    const layout = await evaluate(`(()=>{const e=document.querySelector('.settings-workspace'),r=e.getBoundingClientRect(),s=getComputedStyle(e);return{x:r.x,y:r.y,width:r.width,bottom:r.bottom,border:s.borderTopWidth,radius:s.borderRadius,dialogs:document.querySelectorAll('[role=dialog]').length,masks:document.querySelectorAll('.modal-mask').length,overflow:document.documentElement.scrollWidth>innerWidth+1,heading:document.querySelector('#settings-title').textContent}})()`);
    assert.equal(layout.x,0); assert.ok(Math.abs(layout.width-viewport.width)<2); assert.ok(Math.abs(layout.y-34*viewport.zoom)<2);
    assert.equal(layout.border,'0px'); assert.equal(layout.radius,'0px'); assert.equal(layout.dialogs,1); assert.equal(layout.masks,0); assert.equal(layout.overflow,false);
    assert.equal(layout.heading,'常规');
    const density=await checkSettingsDensity(evaluate,viewport);
    await screenshot(viewport.name+'-general');
    const pages=viewport.name==='wide-dark'?await checkSettingsPages({evaluate,screenshot,viewport}):[];
    await click('[role="switch"][aria-label="修改后自动验证"]');
    assert.equal(await evaluate('window.fullscreenSettings.settings().autoVerifyAfterEdits'),false);
    await fill('[aria-label="搜索设置"]','字号');
    assert.equal(await evaluate("document.querySelectorAll('.settings-tabs [role=tab]').length"),1);
    await click('#settings-tab-appearance'); assert.equal(await evaluate("document.querySelector('#settings-title').textContent"),'外观');
    assert.ok(await evaluate("Boolean(document.querySelector('[aria-label=界面字号]'))"));
    await screenshot(viewport.name+'-appearance');
    await fill('[aria-label="搜索设置"]','');
    await click('#settings-tab-skills');
    assert.equal(await evaluate("document.querySelectorAll('[role=dialog]').length"),1);
    assert.equal(await evaluate('window.fullscreenSettings.settings().autoVerifyAfterEdits'),false);
    await filter('自定义技能'); assert.equal(await evaluate("document.querySelectorAll('.skills-card').length"),1);
    await click('.skills-card-open');
    assert.ok(await evaluate(`Boolean(document.querySelector('[aria-label="能力详情"] [aria-label="Skill 名称"]'))`));
    await fill('[aria-label="Skill 名称"]','合成文档助手（已保存）');
    assert.equal(await evaluate('window.fullscreenSettings.settings().userSkills[0].name'),'合成文档助手（已保存）');
    await click('.skills-card [role=switch]'); assert.equal(await evaluate('window.fullscreenSettings.settings().userSkills[0].enabled'),false);
    await click('[aria-label="启用 Skills"]');
    assert.equal(await evaluate("document.querySelector('.skills-card [role=switch]').disabled"),true);
    assert.equal(await evaluate('window.fullscreenSettings.settings().userSkills[0].enabled'),false);
    await click('[aria-label="启用 Skills"]');
    await fill('[aria-label="搜索技能与服务"]','不存在的关键字');
    assert.equal(await evaluate("document.querySelectorAll('.skills-card').length"),0);
    await fill('[aria-label="搜索技能与服务"]','');
    await filter('全部能力'); await screenshot(viewport.name+'-skills');
    const cards = await evaluate("[...document.querySelectorAll('.skills-card')].map(e=>({width:e.clientWidth,height:e.getBoundingClientRect().height,overflow:e.scrollWidth>e.clientWidth+1}))");
    assert.ok(cards.length>=8); assert.ok(cards.every(card=>card.width>200&&!card.overflow));
    assert.ok(cards.slice(0,6).every(card=>card.height/viewport.zoom<=125),JSON.stringify(cards));
    await filter('MCP 服务器');
    assert.match(await evaluate("document.querySelector('.skills-card').textContent"),/未连接/);
    await click('.skills-card [role=switch]');
    assert.equal(await evaluate('window.fullscreenSettings.settings().mcpServers[0].enabled'),true);
    assert.match(await evaluate("document.querySelector('.skills-card').textContent"),/未连接/);
    await click('.skills-configure');
    assert.ok(await evaluate("Boolean(document.querySelector('[aria-label=能力详情] [aria-label=\"MCP 名称\"]'))"));
    await screenshot(viewport.name+'-mcp');
    await evaluate("[...document.querySelectorAll('.skills-catalog-tools button')].find(e=>e.textContent.includes('新建技能')).click()");await settle();
    assert.equal(await evaluate('window.fullscreenSettings.settings().userSkills.length'),2);
    await click('.settings-back');
    assert.equal(await evaluate("document.querySelectorAll('.settings-workspace').length"),0);
    assert.equal(await evaluate("document.querySelector('#chatInput').value"),'保留这个未发送的工作区草稿');
    await evaluate("document.querySelector('#chatInput').focus();window.fullscreenSettings.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'skills'}})");await settle();
    await click('#settings-tab-general');assert.equal(await evaluate("document.querySelector('#settings-title').textContent"),'常规');
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await settle();
    assert.equal(await evaluate("document.querySelectorAll('.settings-workspace').length"),0);
    assert.equal(await evaluate("document.activeElement?.id"),'chatInput');
    const forbidden = await evaluate("window.__interactionBackend.calls.filter(c=>/^(exec_command|mcp_connect|mcp_connect_server|mcp_call_tool)$/.test(c))");
    assert.deepEqual(forbidden,[]); assert.deepEqual(await evaluate('window.__settingsForbiddenCalls'),[]);
    report.checks.push({viewport,layout,density,cards,pages,storageRecovery,skillSave:true,togglePersistence:true,mcpNotAutoConnected:true,draftPreserved:true,escapeFocusRestored:true});
  }
}
