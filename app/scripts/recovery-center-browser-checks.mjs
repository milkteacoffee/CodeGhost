import assert from 'node:assert/strict';

/** 实际设置页和控制器，只有原生操作使用独立合成夹具，不执行用户数据重置或程序回退。 */
export async function runRecoveryCenterChecks({evaluate,command,screenshot,report,origin,listeners}) {
  report.recoveryCenter=[];
  const settle=()=>evaluate('new Promise(resolve=>setTimeout(resolve,200))');
  const click=async text=>{await evaluate(`(()=>{const root=document.querySelector('[aria-label="恢复与回退"]');const b=[...root.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(text)});if(!b||b.disabled)throw Error('恢复按钮不可用：'+${JSON.stringify(text)});b.click();})()`);await settle();};
  for(const viewport of [{name:'recovery-dark',width:1440,height:1000,zoom:1,theme:'dark'},
    {name:'recovery-light',width:1280,height:900,zoom:1,theme:'light'},
    {name:'recovery-150',width:1680,height:1080,zoom:1.5,theme:'dark'}]){
    await command('Emulation.setDeviceMetricsOverride',{width:viewport.width,height:viewport.height,deviceScaleFactor:1,mobile:false});
    const loaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('恢复中心加载超时')),30000);listeners.set('Page.loadEventFired',[()=>{clearTimeout(timer);resolve();}]);});
    await command('Page.navigate',{url:origin+'/fullscreen-settings-preview'});await loaded;
    const deadline=Date.now()+20000;while(!await evaluate('Boolean(window.fullscreenSettings?.ready)')){if(Date.now()>deadline)throw Error('恢复工作台未就绪');await new Promise(r=>setTimeout(r,50));}
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.__settingsUpdateMode=true;window.fullscreenSettings.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}',textSize:'large',sidebarCollapsed:false,modalSettings:true,settingsInitialTab:'diagnostics'}})`);await settle();
    const settingsDeadline=Date.now()+15000;
    while(!await evaluate('Boolean(document.querySelector("[aria-label=恢复与回退]"))')){if(Date.now()>settingsDeadline)throw Error('恢复面板未加载');await new Promise(r=>setTimeout(r,50));}
    await evaluate('window.fullscreenSettings.flush()');
    const before=await evaluate("JSON.parse(window.__interactionBackend.disk.get('codeghost.prefs.v1'))");
    await click('恢复默认界面');await click('取消恢复');
    assert.equal(await evaluate("window.__interactionBackend.disk.has('codeghost.recovery-ui.v1')"),false);
    await click('恢复默认界面');await click('确认恢复操作');await evaluate('window.fullscreenSettings.flush()');
    assert.equal(await evaluate("JSON.parse(window.__interactionBackend.disk.get('codeghost.prefs.v1')).textSize"),'standard');
    await click('撤销界面重置');await click('确认恢复操作');await evaluate('window.fullscreenSettings.flush()');
    const restored=await evaluate("JSON.parse(window.__interactionBackend.disk.get('codeghost.prefs.v1'))");
    for(const key of ['themeMode','textSize','model','providerId','exec','ctxMax'])assert.equal(restored[key],before[key],key);
    await evaluate("window.__settingsFailStorageWrites=true;window.fullscreenSettings.storage.setItem('codeghost.retry-fixture.v1','recovery-pending');window.fullscreenSettings.flush().catch(()=>{})");
    await click('修复并重试保存');
    assert.ok(await evaluate('window.fullscreenSettings.issues().length>0'));
    await evaluate('window.__settingsFailStorageWrites=false');await click('修复并重试保存');
    assert.equal(await evaluate('window.fullscreenSettings.issues().length'),0);
    await evaluate('window.fullscreenSettings.update.recheck()');await evaluate('window.fullscreenSettings.update.download()');
    await click('重置更新并检查');assert.equal(await evaluate('window.__settingsUpdateCancels'),1);
    await evaluate('window.__settingsRecoveryFailure=true');await click('创建当前版本恢复点');
    assert.ok(await evaluate("document.querySelector('[aria-label=\"恢复与回退\"]').textContent.includes('恢复点写盘失败')"));
    await evaluate('window.__settingsRecoveryFailure=false');await click('创建当前版本恢复点');
    assert.equal(await evaluate("[...document.querySelectorAll('[data-restore-point=\"'+ 'd'.repeat(64)+'\"] button')].find(b=>b.textContent==='选择此版本回退').disabled"),true);
    await click('另存恢复包');assert.equal(await evaluate('window.__settingsRecoveryExports.length'),1);
    await click('选择此版本回退');await click('确认恢复操作');
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().kind'),'rollback');
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().receipt.version'),'0.0.4.1');
    assert.equal(await evaluate('window.__settingsUpdateInstalls'),0);
    assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth+1'),false);
    await evaluate("document.querySelector('[aria-label=\"恢复与回退\"]').scrollIntoView({block:'start',behavior:'instant'})");
    await screenshot(viewport.name+'-center');
    await evaluate('window.__settingsRecoveryInstallFailure=true');await click('确认保存并回退重启');
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().status'),'available');
    assert.equal(await evaluate('window.__settingsUpdateInstalls'),0);
    await evaluate('window.__settingsRecoveryInstallFailure=false');await click('选择此版本回退');await click('确认恢复操作');
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().status'),'ready');
    await evaluate("window.__settingsFailStorageWrites=true;window.fullscreenSettings.storage.setItem('codeghost.retry-fixture.v1','preserve-before-rollback');window.fullscreenSettings.flush().catch(()=>{})");
    await click('确认保存并回退重启');assert.equal(await evaluate('window.__settingsUpdateInstalls'),0);
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().status'),'ready');
    await evaluate('window.__settingsFailStorageWrites=false');await click('确认保存并回退重启');
    assert.equal(await evaluate('window.__settingsUpdateInstalls'),1);
    report.recoveryCenter.push({...viewport,resetUndo:true,saveRepair:true,updateReset:true,localPoint:true,rollbackSaveGuard:true,rollbackAfterSave:true});
  }
}
