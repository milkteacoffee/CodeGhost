import assert from 'node:assert/strict';

/** 真实更新控制器和保存队列；仅使用合成原生IPC，不关闭或替换真实客户端。 */
export async function runUpdateRecoveryChecks({ evaluate, command, screenshot, report, origin, listeners }) {
  report.updateRecovery = [];
  const settle = () => evaluate('new Promise(resolve=>setTimeout(resolve,240))');
  for (const viewport of [{ name: 'update-dark', width: 1440, height: 960, zoom: 1, theme: 'dark' },
    { name: 'update-light', width: 1280, height: 900, zoom: 1, theme: 'light' },
    { name: 'update-150', width: 1680, height: 1080, zoom: 1.5, theme: 'dark' }]) {
    await command('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('更新恢复夹具加载超时')), 30000);
      listeners.set('Page.loadEventFired', [() => { clearTimeout(timer); resolve(); }]);
    });
    await command('Page.navigate', { url: origin + '/fullscreen-settings-preview' }); await loaded;
    const deadline = Date.now() + 20000;
    while (!await evaluate('Boolean(window.fullscreenSettings?.ready)')) {
      if (Date.now() > deadline) throw Error('更新恢复工作台未就绪');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.__settingsUpdateMode=true;window.fullscreenSettings.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}',modalSettings:true,settingsInitialTab:'about'}})`);
    await settle();
    await evaluate('window.fullscreenSettings.update.recheck()');
    await evaluate('window.fullscreenSettings.update.download()'); await settle();
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().status'), 'ready');
    await evaluate("window.__settingsUpdateVersion='0.0.99.2';[...document.querySelectorAll('.about-update button')].find(button=>button.textContent==='丢弃此包并重新检查').click()");
    await settle();
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().release.version'), '0.0.99.2');
    assert.equal(await evaluate('window.__settingsUpdateCancels'), 1);
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().receipt'), undefined);
    await evaluate('window.fullscreenSettings.update.download()');
    await evaluate(`window.fullscreenSettings.storage.setItem(window.fullscreenSettings.legacyPromptKey,'["合成旧版待保存输入"]');window.fullscreenSettings.flush().catch(()=>{})`);
    await evaluate('window.__settingsFailRecoveryWrites=true;window.fullscreenSettings.update.install(false)'); await settle();
    assert.equal(await evaluate('window.__settingsUpdateInstalls'), 0);
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().status'), 'ready');
    assert.ok(await evaluate("window.fullscreenSettings.update.getSnapshot().error.startsWith('UPDATE_STORAGE_UNSAVED:')"));
    await evaluate("[...document.querySelectorAll('.about-update details')].find(item=>item.querySelector('summary')?.textContent.includes('更新受阻恢复')).open=true");
    assert.ok(await evaluate("document.querySelector('.about-update').textContent.includes('无需卸载或清空历史')"));
    await evaluate("window.__settingsGuideFailure=true;[...document.querySelectorAll('.about-update button')].find(button=>button.textContent==='查看手动更新说明').click()"); await settle();
    assert.ok(await evaluate("document.querySelector('.about-update').textContent.includes('未能打开浏览器')"));
    await evaluate("window.__settingsGuideFailure=false;[...document.querySelectorAll('.about-update button')].find(button=>button.textContent==='查看手动更新说明').click()"); await settle();
    assert.deepEqual(await evaluate('window.__settingsGuideUrls'), ['https://modelghost.cn/codeghost-docs.html#update-recovery']);
    assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth+1'), false);
    await evaluate("document.querySelector('.about-update').scrollIntoView({block:'start',behavior:'instant'})");
    await screenshot(viewport.name + '-recovery');
    await evaluate('window.__settingsFailRecoveryWrites=false;window.fullscreenSettings.update.install(false)'); await settle();
    assert.equal(await evaluate('window.__settingsUpdateInstalls'), 1);
    assert.equal(await evaluate('window.fullscreenSettings.update.getSnapshot().status'), 'installing');
    assert.deepEqual(await evaluate('JSON.parse(window.__interactionBackend.disk.get(window.fullscreenSettings.recoveryPromptKey))'), ['合成旧版待保存输入']);
    assert.equal(await evaluate('window.fullscreenSettings.issues().length'), 0);
    report.updateRecovery.push({ ...viewport, rechecked: true, blockedBeforeSave: true, legacyRecovered: true, guideFallback: true, installedAfterSave: true });
  }
}
