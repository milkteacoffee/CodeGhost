import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function runProviderCompleteJourney({ evaluate, click, screenshot, evidence, stopNative, launchNative }) {
  const report = { status: 'partial', boundary: '真实EXE配置界面、原生CAS并发命令、重启；模型目录由本机合成HTTP服务提供，不是两供应商或双WebView实测。' };
  const invoke = (command, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
  const flush = () => evaluate('window.__codeghostFlushPersistentKv()');
  const setControl = async (selector, value) => {
    await evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw Error('Missing input');
      const prototype = element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, ${JSON.stringify(String(value))});
      element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    })()`);
    await pause(100);
  };
  const pressText = async text => {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === ${JSON.stringify(text)});
      if (!button) throw Error('Missing button'); button.click();
    })()`);
    await pause(250);
  };
  const openModels = async () => {
    if (!await evaluate('Boolean(document.querySelector(".modal-models"))')) await click('[aria-label="打开模型中心"]');
    if (!await evaluate('Boolean(document.querySelector("#failover-requestLimit"))')) await click('.mm-routing-head');
    await evaluate('document.querySelector("#failover-requestLimit").closest("details").open = true');
  };
  let originalKey;
  let credentialTouched = false;
  const catalogServer = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ data: [{ id: 'native-catalog', capabilities: { vision: false, tools: true, contextTokens: 64000 } }, { id: 'unknown' }] }));
  });
  try {
    await evaluate(`(() => {
      const input = document.querySelector('#chatInput');
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
    await evaluate(`localStorage.setItem('codeghost.model-routing.v1', JSON.stringify({failoverEnabled:false,strategy:'standard',providerOrder:[],modelOrder:{}}))`);
    await flush();
    await openModels();
    assert.equal(await evaluate('document.querySelectorAll("input[id^=failover-]").length'), 8);
    await setControl('#failover-attemptsPerProvider', 1);
    await setControl('#failover-requestLimit', 2);
    await setControl('#failover-connectTimeoutMs', 30000);
    await setControl('#failover-totalDeadlineMs', 60000);
    await pressText('保存路由策略');
    await flush();
    const routing = JSON.parse(await invoke('persistent_kv_get', { key: 'codeghost.model-routing.v1' }));
    assert.equal(routing.advanced.attemptsPerProvider, 1);
    assert.equal(routing.advanced.requestLimit, 2);
    assert.equal(routing.advanced.connectTimeoutMs, 30000);
    assert.equal(routing.advanced.totalDeadlineMs, 60000);
    await evaluate('document.querySelector("#failover-requestLimit").scrollIntoView({block:"center"})');
    await screenshot('D-complete-tuning');
    await pressText('恢复默认切换参数');
    await pressText('保存路由策略');
    await flush();
    assert.equal(JSON.parse(await invoke('persistent_kv_get', { key: 'codeghost.model-routing.v1' })).advanced, undefined);
    await setControl('#failover-requestLimit', 2);
    await pressText('保存路由策略');
    await flush();
    report.tuning = { saved: true, reset: true, inputs: 8 };
    await evaluate(`(() => { const button = [...document.querySelectorAll('.mm-side button')].find(item => /DeepSeek/i.test(item.textContent));
      if (!button) throw Error('Missing DeepSeek provider'); button.click(); })()`);
    await pause(400);
    const provider = await evaluate('document.querySelector(".mm-side button.active")?.textContent');
    assert.match(provider, /DeepSeek/i);
    originalKey = await invoke('get_api_key', { providerId: 'deepseek' });
    credentialTouched = true;
    await setControl('.mm-detail input[type="password"]', 'fixture-native-capability-key');
    await evaluate('document.querySelector("#capability-model").closest("details").open = true');
    const model = await evaluate('document.querySelector("#capability-model").value');
    await pressText('恢复此模型默认能力');
    await setControl('#capability-tools', 'false');
    await setControl('#capability-context', 64000);
    await click('.mm-actions .primary');
    await flush();
    const configuration = JSON.parse(await invoke('persistent_kv_get', { key: 'codeghost.provider-config.v1' }));
    assert.deepEqual(configuration.providers.deepseek.modelCapabilities[model], { tools: false, contextTokens: 64000 });
    await evaluate('document.querySelector("#capability-model").closest("details").open = true; document.querySelector("#capability-model").scrollIntoView({block:"center"})');
    await screenshot('D-complete-capability');
    report.capabilities = { saved: true, model };
    await new Promise(resolve => catalogServer.listen(0, '127.0.0.1', resolve));
    const catalog = await invoke('discover_model_catalog', { providerId: 'deepseek', apiKey: 'fixture', baseUrl: `http://127.0.0.1:${catalogServer.address().port}/v1` });
    assert.deepEqual(catalog[0], { id: 'native-catalog', capabilities: { vision: false, tools: true, contextTokens: 64000 } });
    assert.deepEqual(catalog[1].capabilities, {});
    report.catalog = { parsed: true, unknownPreserved: true, syntheticUpstream: true };
    const key = 'codeghost.endpoint-probe-lock.v1';
    const expected = await invoke('persistent_kv_get', { key });
    const contenders = await evaluate(`Promise.all(['first','second'].map(owner => window.__TAURI_INTERNALS__.invoke('persistent_kv_compare_exchange', {
      key: ${JSON.stringify(key)}, expected: ${JSON.stringify(expected)}, value: JSON.stringify({fixture:{owner,expiresAt:Date.now()+15000}})
    })))`);
    assert.equal(contenders.filter(result => result.swapped).length, 1);
    assert.equal(contenders.filter(result => !result.swapped).length, 1);
    report.nativeCas = { contenders: 2, winners: 1, permissionExpanded: false };
    await stopNative();
    await launchNative();
    assert.equal(JSON.parse(await invoke('persistent_kv_get', { key: 'codeghost.model-routing.v1' })).advanced.requestLimit, 2);
    assert.deepEqual(JSON.parse(await invoke('persistent_kv_get', { key: 'codeghost.provider-config.v1' })).providers.deepseek.modelCapabilities[model], { tools: false, contextTokens: 64000 });
    report.restart = { tuning: true, capabilities: true };
    report.status = 'implemented';
  } catch (error) {
    report.error = String(error);
    throw error;
  } finally {
    catalogServer.close();
    if (credentialTouched) {
      if (originalKey) await invoke('set_api_key', { providerId: 'deepseek', apiKey: originalKey });
      else await invoke('delete_api_key', { providerId: 'deepseek' });
      assert.ok((await invoke('get_api_key', { providerId: 'deepseek' })) === originalKey, '原有凭据完整恢复');
      report.credentialRestored = true;
    }
    writeFileSync(join(evidence, 'D-complete-native.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}
