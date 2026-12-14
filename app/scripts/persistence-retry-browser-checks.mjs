import assert from 'node:assert/strict';

/** 校验真实保存队列与告警控件；原生IPC和磁盘均为独立合成夹具。 */
export async function checkPersistenceRetry({evaluate,command,screenshot,viewport}) {
  await evaluate("document.querySelector('#chatInput').focus()");
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowUp',code:'ArrowUp',windowsVirtualKeyCode:38});
  assert.equal(await evaluate("document.querySelector('#chatInput').value"),'合成旧输入历史保留');
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
  assert.equal(await evaluate("document.querySelector('#chatInput').value"),'');
  await evaluate("window.fullscreenSettings.remember('合成新输入保存');window.fullscreenSettings.flush()");
  assert.deepEqual(await evaluate("JSON.parse(window.__interactionBackend.disk.get(window.fullscreenSettings.promptKey))"),['合成新输入保存','合成旧输入历史保留']);
  assert.equal(await evaluate("window.__interactionBackend.disk.get('codeghost.kv-migrated.'+window.fullscreenSettings.promptKey.slice('codeghost.'.length))"),'done');
  await evaluate("window.__settingsFailStorageWrites=true;window.fullscreenSettings.storage.setItem('codeghost.retry-fixture.v1','synthetic-pending');window.fullscreenSettings.flush().catch(()=>{})");
  await evaluate('new Promise(r=>setTimeout(r,240))');
  assert.ok(await evaluate("window.fullscreenSettings.issues().some(item=>item.key==='codeghost.retry-fixture.v1')"));
  const layout=await evaluate(`(()=>{const e=document.querySelector('.persistence-actions [aria-label="重试保存"]'),r=e.getBoundingClientRect(),s=getComputedStyle(e);return {width:r.width,height:r.height,whiteSpace:s.whiteSpace,display:s.display,overflow:document.documentElement.scrollWidth>innerWidth+1};})()`);
  assert.ok(layout.width/viewport.zoom>=96);assert.ok(layout.height/viewport.zoom<=34);
  // flex子项的inline-flex会被浏览器块化为flex；两者均须保持横向排版，不能回到旧grid图标按钮。
  assert.equal(layout.whiteSpace,'nowrap');assert.match(layout.display,/^(inline-)?flex$/);assert.equal(layout.overflow,false);
  await screenshot(viewport.name+'-storage-retry');
  await evaluate("window.__settingsFailStorageWrites=false;document.querySelector('.persistence-actions [aria-label=\"重试保存\"]').click()");
  await evaluate('new Promise(r=>setTimeout(r,240))');
  assert.equal(await evaluate("document.querySelector('.persistence-status')===null"),true);
  assert.equal(await evaluate("window.__interactionBackend.disk.get('codeghost.retry-fixture.v1')"),'synthetic-pending');
  assert.deepEqual(await evaluate('window.fullscreenSettings.issues()'),[]);
  return {legacyHistoryPreserved:true,promptSaved:true,failedWriteRetained:true,retrySaved:true,layout};
}
