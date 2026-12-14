import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { ModelSelectionBarrier, modelOptionValue, selectedModel } from '../ideWorkbench/modelSelection';

test('切模型后立即发送等待确认，切换失败阻止发送，下一次显式选择可以恢复', async () => {
  const barrier = new ModelSelectionBarrier();
  const order: string[] = [];
  let acknowledge!: () => void;
  const changing = barrier.change(() => new Promise<void>(resolve => { acknowledge = () => { order.push('model-B'); resolve(); }; }));
  const sending = barrier.settled().then(() => order.push('send-B'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(order, []);
  acknowledge(); await changing; await sending;
  assert.deepEqual(order, ['model-B', 'send-B']);
  await assert.rejects(barrier.change(async () => { throw Error('配置读取失败'); }), /配置读取/);
  await assert.rejects(barrier.settled(), /配置读取/);
  await barrier.change(async () => { order.push('recovered'); });
  await barrier.settled();
  assert.equal(order.at(-1), 'recovered');
  assert.notEqual(modelOptionValue('provider-a', 'same'), modelOptionValue('provider-b', 'same'));
});

test('原生IDE跨供应商同名模型连续切换，配置失败与小窗口后仍可恢复发送', async () => {
  const invoke = createPersistentKvFixture(async command => command === 'list_configured_providers'
    ? [{ id: 'deepseek', has_key: true }, { id: 'qwen', has_key: true }] : command === 'get_api_key' ? 'independent-fixture-key'
      : command === 'path_exists' ? { success: true, data: false } : { success: true, data: 'D:/fixture/project' });
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
  const { hydratePersistentKv, flushPersistentKv, persistentStorage } = await import('../api/persistentKv');
  await hydratePersistentKv();
  const { ideConfiguration } = await import('../api/ideConfiguration');
  const { inspectIdeModelRoute, ideModelRouteRevision } = await import('../api/ideModelRoute');
  const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
  saveAgentSettings({ ...getAgentSettings(), projectRulesEnabled: false });
  let configuration = await ideConfiguration();
  for (const providerId of ['deepseek', 'qwen']) configuration = await ideConfiguration({ action: 'saveProvider',
    revision: configuration.revision, providerId, enabled: true, protocol: 'openai',
    baseUrl: `https://${providerId}.example.test/v1`, models: ['shared-fixture'],
    capabilities: { 'shared-fixture': { contextTokens: providerId === 'deepseek' ? 128000 : 64000 } } });
  await flushPersistentKv();
  assert.equal(selectedModel(configuration, { providerId: 'qwen', model: 'shared-fixture' })?.capability.contextTokens, 64000);
  const stored = persistentStorage.getItem('codeghost.provider-config.v1')!;
  const read = persistentStorage.getItem;
  persistentStorage.getItem = key => key === 'codeghost.provider-config.v1' ? '{corrupt' : read(key);
  try { await assert.rejects(ideConfiguration(), /无法读取/); }
  finally { persistentStorage.getItem = read; }
  assert.equal(persistentStorage.getItem('codeghost.provider-config.v1'), stored);
  configuration = await ideConfiguration();
  const route = inspectIdeModelRoute('qwen', 'shared-fixture');
  await assert.rejects(ideConfiguration({ action: 'saveProvider', revision: configuration.revision, providerId: 'qwen',
    enabled: true, protocol: 'openai', models: [' duplicate ', 'duplicate'] }), /重复/);
  configuration = await ideConfiguration({ action: 'saveProvider', revision: configuration.revision, providerId: 'qwen',
    enabled: true, protocol: 'openai', baseUrl: 'https://qwen.example.test/v1', models: ['shared-fixture'],
    capabilities: { 'shared-fixture': { contextTokens: 128000 } } });
  assert.throws(() => inspectIdeModelRoute('qwen', 'shared-fixture', route.revision), /配置已变化/);

  const { runNativeIde } = await import('../api/nativeHeadless');
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (url, init) => {
    requests.push(String(url));
    assert.equal(JSON.parse(String(init?.body)).model, 'shared-fixture');
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '独立样本已读取' } }] }) + '\n\ndata: [DONE]\n\n');
  };
  try {
    let sessionId: string | undefined;
    for (let index = 0; index < 20; index++) {
      const providerId = index % 2 ? 'deepseek' : 'qwen';
      // 全局偏好故意与面板选择相反，防止实现偷偷回读桌面当前连接。
      persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: providerId === 'qwen' ? 'deepseek' : 'qwen', model: 'shared-fixture' }));
      await flushPersistentKv();
      const result = await runNativeIde(JSON.stringify({ prompt: '读取这段文字，回答一句话', workspace: 'D:/fixture/project',
        allowWrite: false, outputFormat: 'json', model: 'shared-fixture' }), {
        providerId, routeRevision: ideModelRouteRevision(providerId, 'shared-fixture'), sessionId,
        signal: new AbortController().signal, poll: () => null, emit: event => { if (event.type === 'session') sessionId = String(event.sessionId); },
      });
      assert.equal(result.success, true, result.text);
      assert.match(requests.at(-1)!, new RegExp('https://' + providerId + '\\.example\\.test'));
    }
    assert.equal(requests.length, 20);
    configuration = await ideConfiguration();
    configuration = await ideConfiguration({ action: 'saveProvider', revision: configuration.revision, providerId: 'qwen',
      enabled: true, protocol: 'openai', baseUrl: 'https://qwen.example.test/v1', models: ['shared-fixture'],
      capabilities: { 'shared-fixture': { contextTokens: 1000 } } });
    const before = requests.length;
    const result = await runNativeIde(JSON.stringify({ prompt: '保留原文' + '测试'.repeat(1500), workspace: 'D:/fixture/project',
      allowWrite: false, outputFormat: 'json', model: 'shared-fixture' }), {
      providerId: 'qwen', routeRevision: ideModelRouteRevision('qwen', 'shared-fixture'), signal: new AbortController().signal,
      poll: () => null, emit: () => undefined,
    });
    assert.equal(result.success, false);
    assert.equal(requests.length, before, '固定输入超窗应在网络发送前明确停止');
    configuration = await ideConfiguration({ action: 'saveProvider', revision: configuration.revision, providerId: 'qwen',
      enabled: true, protocol: 'openai', baseUrl: 'https://qwen.example.test/v1', models: ['shared-fixture'],
      capabilities: { 'shared-fixture': { contextTokens: 128000 } } });
    const events: Array<Record<string, unknown>> = [];
    const recovered = await runNativeIde(JSON.stringify({ prompt: '保留原文' + '测试'.repeat(1500), workspace: 'D:/fixture/project',
      allowWrite: false, outputFormat: 'json', model: 'shared-fixture' }), {
      providerId: 'qwen', routeRevision: ideModelRouteRevision('qwen', 'shared-fixture'), signal: new AbortController().signal,
      poll: () => null, emit: event => events.push(event),
    });
    assert.equal(recovered.success, true, recovered.text);
    assert.equal(requests.length, before + 1);
    const context = events.find(event => event.kind === 'context')?.context as { providerId: string; limitTokens: number };
    assert.equal(context.providerId, 'qwen'); assert.equal(context.limitTokens, 128000);
  } finally { globalThis.fetch = original; }
});
