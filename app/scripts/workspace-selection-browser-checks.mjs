import assert from 'node:assert/strict';

export async function checkWorkspaceSelection({evaluate,viewport,screenshot}) {
  const wait=expression=>evaluate(`new Promise((resolve,reject)=>{const end=performance.now()+10000;const check=()=>{if(${expression})return resolve();if(performance.now()>end)return reject(Error(${JSON.stringify(expression)}));requestAnimationFrame(check)};check()})`);
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const input=(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const state=()=>evaluate('(()=>{const s=window.composerNoise.snapshot();return {id:s.sessionId,kind:s.draftKind,path:s.draftWorkspacePath,sessions:JSON.stringify(s.sessions)}})()');
  await click('.sidebar-new-conversation');
  await wait("document.querySelector('.composer--landing')&&document.querySelector('.workspace-session').textContent.includes('Chats')");
  const before=await state();
  const draft='选择项目后直接继续这段需求';await input('#chatInput',draft);
  await click('.workspace-session');await input('#workspace-path-input','D:/fixture/selected-project');
  await evaluate("document.querySelector('.workspace-path-form').requestSubmit()");
  await wait("window.composerNoise.snapshot().draftKind==='project'&&!document.querySelector('.workspace-menu')");
  assert.equal((await state()).path,'D:/fixture/selected-project');
  assert.equal(await evaluate("document.querySelector('#chatInput').value"),draft);
  assert.equal(await evaluate("!!document.querySelector('[role=alertdialog]')"),false);
  await screenshot(viewport.name+'-workspace-selected');
  await click('.workspace-session');await evaluate("[...document.querySelectorAll('.workspace-option')].find(e=>e.textContent.includes('不在项目中工作')).click()");
  await wait("window.composerNoise.snapshot().draftKind==='default'");
  await evaluate('window.sidebarFlowNative.dialog=null');await click('.workspace-session');await click('.workspace-browse');
  assert.equal((await state()).kind,'default');assert.equal(await evaluate("document.querySelector('#chatInput').value"),draft);
  await evaluate('window.sidebarFlowNative.denied=true');await click('.workspace-session');await input('#workspace-path-input','D:/fixture/denied');
  await evaluate("document.querySelector('.workspace-path-form').requestSubmit()");await wait("document.querySelector('.workspace-path-form [role=alert]')");
  assert.equal((await state()).kind,'default');assert.equal(await evaluate("document.querySelector('#chatInput').value"),draft);
  await screenshot(viewport.name+'-workspace-error-inline');
  await evaluate('window.sidebarFlowNative.denied=false;window.sidebarFlowNative.defer=true');await input('#workspace-path-input','D:/fixture/late-project');
  await evaluate("document.querySelector('.workspace-path-form').requestSubmit()");await wait('window.sidebarFlowNative.resolvePending');
  await evaluate("window.composerNoise.dispatch({type:'SET',payload:{sessionId:'normal'}});window.sidebarFlowNative.defer=false;window.sidebarFlowNative.resolvePending()");
  await wait("window.composerNoise.snapshot().sessionId==='normal'");
  assert.equal((await state()).sessions,before.sessions);
  return {status:'passed',checks:'直接绑定项目、草稿保留、取消不授权、失败在页内、迟到结果不覆盖会话'};
}
