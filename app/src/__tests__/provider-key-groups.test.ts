import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const legacy = new Map<string, string>();
const disk = new Map<string, string>();
const credentials = new Map<string, string>();
const requests: Array<{ url: string; model: string; authorization: string | null }> = [];
let rejectedKey = '';
const invoke = createPersistentKvFixture(async (command, args = {}) => {
  const id = String(args.providerId);
  if (command === 'get_api_key') return credentials.get(id) ?? null;
  if (command === 'set_api_key') { credentials.set(id, String(args.apiKey)); return; }
  if (command === 'delete_api_key') { credentials.delete(id); return; }
  if (command === 'list_configured_providers') {
    return (args.providerIds as string[]).map(providerId => ({ id: providerId, has_key: credentials.has(providerId) }));
  }
  throw new Error('未预期的合成 IPC：' + command);
}, disk);
Object.assign(globalThis, { localStorage: { getItem: (key: string) => legacy.get(key) ?? null,
  setItem: (key: string, value: string) => { legacy.set(key, value); },
  removeItem: (key: string) => { legacy.delete(key); } },
  window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke } } });
const config = await import('../api/providerConfig');
const groups = await import('../api/providerKeyGroups');
const store = await import('../api/providerConfigStore');
const vault = await import('../api/keyring');
const { persistentStorage, flushPersistentKv } = await import('../api/persistentKv');
const { providerById } = await import('../data/providers');
const { streamChatDetailed, testProviderConnection } = await import('../api/chat');
const { endpointKey } = await import('../api/providerHealth');

globalThis.fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  const authorization = headers.get('authorization');
  const body = JSON.parse(String(init?.body));
  requests.push({ url: String(input), model: body.model, authorization });
  if (authorization === 'Bearer ' + rejectedKey) return new Response('invalid credential', { status: 401 });
  const separator = String.fromCharCode(10).repeat(2);
  const frames = [
    { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
    { usage: { prompt_tokens: 100, completion_tokens: 2 } },
  ].map(frame => 'data: ' + JSON.stringify(frame) + separator).join('');
  return new Response(frames + 'data: [DONE]' + separator, { headers: { 'content-type': 'text/event-stream' } });
};

beforeEach(async () => {
  await flushPersistentKv();
  credentials.clear(); requests.length = 0; rejectedKey = '';
  persistentStorage.setItem('codeghost.provider-config.v1', JSON.stringify({ providers: {}, updatedAt: 'fixture' }));
  config.saveModelRoutingConfig({ failoverEnabled: false, providerOrder: [], modelOrder: {}, strategy: 'standard' });
  await flushPersistentKv();
});

async function station() {
  const root = config.createCustomRelay();
  config.saveProviderOverride(root, { displayName: '合成中转站', groupName: '标准组', baseUrl: 'https://relay.example/v1',
    protocol: 'openai', models: ['shared-model'], flagshipModel: 'shared-model', enabled: true,
    pricing: { 'shared-model': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 6, multiplier: 0.5 } } });
  const child = config.createRelayGroup(root);
  config.saveProviderOverride(child, { groupName: 'Claude 组', models: ['shared-model', 'child-only'],
    flagshipModel: 'child-only', enabled: true,
    pricing: { 'shared-model': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 6, multiplier: 3 } } });
  await vault.setApiKey(root, 'synthetic-root-secret');
  await vault.setApiKey(child, 'synthetic-child-secret');
  await flushPersistentKv();
  return { root, child };
}

test('旧单密钥连接无须迁移，根凭据 ID、默认模型和显式选择保持不变', async () => {
  config.saveProviderOverride('oneapi', { displayName: '旧中转站', baseUrl: 'https://old.example/v1', flagshipModel: 'old-model' });
  await vault.setApiKey('oneapi', 'synthetic-old-secret');
  const before = persistentStorage.getItem('codeghost.provider-config.v1');
  assert.equal(groups.getProviderRootId('oneapi'), 'oneapi');
  assert.equal(groups.getKeyGroupName('oneapi'), '默认分组');
  assert.equal(groups.getProviderConnectionName('oneapi'), '旧中转站');
  assert.deepEqual(config.getConfiguredModels(providerById('oneapi')), ['old-model']);
  assert.equal(await vault.getApiKey('oneapi'), 'synthetic-old-secret');
  assert.equal(persistentStorage.getItem('codeghost.provider-config.v1'), before);
});

test('同一供应商多个连接合并成一个入口；地址继承，名称随父供应商更新', async () => {
  const { root, child } = await station();
  assert.deepEqual(groups.groupProviderConnections([child, root, child, 'deepseek']), [
    { providerId: root, connectionIds: [child, root] }, { providerId: 'deepseek', connectionIds: ['deepseek'] },
  ]);
  assert.deepEqual(groups.groupProviderConnections([]), []);
  assert.equal(groups.getProviderName('historical'), 'historical');
  assert.equal(groups.getProviderName('oneapi-removed'), 'oneapi-removed');
  assert.equal(groups.getProviderName('deepseek'), providerById('deepseek').name);
  assert.deepEqual(groups.listRelayGroupIds(child), [root, child]);
  assert.ok(groups.listCustomRelayIds().includes(child));
  config.saveProviderOverride(root, { displayName: '改名后的中转站', baseUrl: 'https://new.example/v1', protocol: 'responses' });
  assert.equal(config.getProviderOverride(child).baseUrl, 'https://new.example/v1');
  assert.equal(config.getEffectiveProtocol(child), 'responses');
  assert.equal(groups.getProviderConnectionName(root), '改名后的中转站 · 标准组');
  assert.equal(groups.getProviderConnectionName(child), '改名后的中转站 · Claude 组');
  assert.equal(config.getProviderOverride(child).displayName, '改名后的中转站 · Claude 组');
  assert.equal(config.getProviderOverride(child).flagshipModel, 'child-only');
});

test('新分组默认空白且禁用，不复制密钥、模型、请求头、余额或倍率', async () => {
  const { root, child } = await station();
  config.saveProviderOverride(root, { headers: { 'X-Group': 'root' }, balance: 100 });
  const added = groups.createRelayGroup(child);
  const empty = config.getProviderOverride(added);
  assert.equal(empty.parentProviderId, root);
  assert.equal(empty.enabled, false);
  assert.deepEqual(config.getConfiguredModels(providerById(added)), []);
  for (const field of ['pricing', 'balance', 'headers', 'catalogCapabilities', 'modelCapabilities'] as const) {
    assert.equal(empty[field], undefined);
  }
  assert.equal(await vault.getApiKey(added), '');
  assert.equal(config.isProviderConnectionComplete(added, false), false);
  assert.equal(groups.getKeyGroupName(added), '分组 2');
  const next = groups.createRelayGroup(root);
  assert.equal(groups.getKeyGroupName(next), '分组 3');
  assert.throws(() => groups.createRelayGroup('deepseek'), /仅中转站/);
  assert.throws(() => groups.createRelayGroup('missing'), /仅中转站/);
  assert.throws(() => groups.createRelayGroup(groups.createCustomRelay()), /先保存/);
  config.saveProviderOverride('openrouter', { baseUrl: providerById('openrouter').base });
  assert.equal(config.getProviderOverride(groups.createRelayGroup('openrouter')).parentProviderId, 'openrouter');
});

test('分组名验证空白、长度和同站重名，允许不同供应商重复命名', async () => {
  const { root, child } = await station();
  assert.equal(groups.validateKeyGroupName(child, '  新组  '), '新组');
  assert.equal(groups.validateKeyGroupName(child, '组'.repeat(64)), '组'.repeat(64));
  assert.throws(() => groups.validateKeyGroupName(child, '  '), /1～64/);
  assert.throws(() => groups.validateKeyGroupName(child, '组'.repeat(65)), /1～64/);
  assert.throws(() => groups.validateKeyGroupName(child, '标准组'), /不能重复/);
  config.saveProviderOverride(root, { groupName: 'Group-A' });
  assert.throws(() => groups.validateKeyGroupName(child, 'group-a'), /不能重复/);
  assert.equal(groups.validateKeyGroupName(root, 'Group-A'), 'Group-A');
  assert.equal(groups.validateKeyGroupName(groups.createCustomRelay(), 'Claude 组'), 'Claude 组');
});

test('同模型 ID 的密钥、倍率、健康键与模型优先级均独立，不相互覆盖', async () => {
  const { root, child } = await station();
  assert.equal(config.calculateCost(root, 'shared-model', 1_000_000, 1_000_000), 4);
  assert.equal(config.calculateCost(child, 'shared-model', 1_000_000, 1_000_000), 24);
  config.saveModelRoutingConfig({ failoverEnabled: false, providerOrder: [root, child],
    modelOrder: { [root]: ['shared-model'], [child]: ['child-only', 'shared-model'] }, strategy: 'standard' });
  assert.deepEqual(config.getProviderModelQueue(child), ['child-only', 'shared-model']);
  assert.notEqual(endpointKey(root, 'shared-model'), endpointKey(child, 'shared-model'));
  config.recordProviderFailure(child, { kind: 'credentials', code: 401 });
  assert.equal(config.getFailureCount(root), 0);
  assert.equal(config.getFailureCount(child), 1);
  assert.deepEqual(await vault.listConfiguredProviders([root, child]), [root, child]);
  assert.equal(await vault.getApiKey(root), 'synthetic-root-secret');
  assert.equal(await vault.getApiKey(child), 'synthetic-child-secret');
  await flushPersistentKv();
  for (const value of [...disk.values(), ...legacy.values()]) {
    assert.ok(!value.includes('synthetic-root-secret') && !value.includes('synthetic-child-secret'));
  }
});

test('实际流式请求和连接测试只读取准确分组的密钥，并共用同一网关', async () => {
  const { root, child } = await station();
  for (const id of [root, child]) {
    const result = await streamChatDetailed(id, 'shared-model', [{ role: 'user', content: 'synthetic' }], () => {});
    assert.equal(result.providerId, id); assert.equal(result.text, 'OK');
  }
  await testProviderConnection(child, 'shared-model', undefined, undefined, () => {});
  assert.deepEqual(requests.map(request => request.authorization), [
    'Bearer synthetic-root-secret', 'Bearer synthetic-child-secret', 'Bearer synthetic-child-secret',
  ]);
  assert.ok(requests.every(request => request.url === 'https://relay.example/v1/chat/completions'));
  assert.ok(requests.every(request => request.model === 'shared-model'));
});

test('未授权故障切换时，某组 401 或无密钥都不会使用同站其他密钥', async () => {
  const { root, child } = await station();
  config.saveModelRoutingConfig({ failoverEnabled: false, providerOrder: [root, child], modelOrder: {}, strategy: 'standard' });
  rejectedKey = 'synthetic-root-secret';
  await assert.rejects(streamChatDetailed(root, 'shared-model', [{ role: 'user', content: 'synthetic' }], () => {}));
  assert.deepEqual(requests.map(request => request.authorization), ['Bearer synthetic-root-secret']);
  await vault.setApiKey(child, ''); requests.length = 0;
  await assert.rejects(streamChatDetailed(child, 'shared-model', [{ role: 'user', content: 'synthetic' }], () => {}));
  assert.equal(requests.length, 0);
  assert.deepEqual(config.buildFailoverCandidates(child, 'shared-model'), [{ providerId: child, model: 'shared-model' }]);
});

test('只有显式授权队列才包含其他密钥分组，精确目标身份保持不变', async () => {
  const { root, child } = await station();
  config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: [root, child], modelOrder: {}, strategy: 'standard',
    cheapModel: { providerId: child, model: 'shared-model' }, architect: { providerId: root, model: 'shared-model' },
    executor: { providerId: child, model: 'shared-model' } });
  assert.ok(config.buildFailoverCandidates(root, 'shared-model').some(target => target.providerId === child));
  assert.equal(config.getModelRoutingConfig().cheapModel?.providerId, child);
  rejectedKey = 'synthetic-root-secret';
  const result = await streamChatDetailed(root, 'shared-model', [{ role: 'user', content: 'synthetic' }], () => {});
  assert.equal(result.providerId, child);
  assert.deepEqual(requests.map(request => request.authorization), ['Bearer synthetic-root-secret', 'Bearer synthetic-child-secret']);
});

test('删除子分组仅删除该凭据，清理其路由，根供应商与其他模型不受影响', async () => {
  const { root, child } = await station();
  config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: [root, child],
    modelOrder: { [root]: ['shared-model'], [child]: ['shared-model'] }, strategy: 'architect-executor',
    architect: { providerId: root, model: 'shared-model' }, executor: { providerId: child, model: 'shared-model' },
    cheapModel: { providerId: child, model: 'shared-model' }, readOnlyEconomyEnabled: true, readOnlyEconomyUpgradeEnabled: true });
  assert.throws(() => config.removeCustomRelay(root), /先删除/);
  assert.throws(() => store.removeProviderOverride(root), /先删除/);
  await vault.setApiKey(child, ''); config.removeCustomRelay(child); await flushPersistentKv();
  const routing = config.getModelRoutingConfig();
  assert.deepEqual(routing.providerOrder, [root]); assert.equal(routing.modelOrder[child], undefined);
  assert.equal(routing.failoverEnabled, false); assert.equal(routing.strategy, 'standard');
  assert.equal(routing.executor, undefined); assert.equal(routing.cheapModel, undefined);
  assert.equal(routing.readOnlyEconomyEnabled, false); assert.equal(routing.readOnlyEconomyUpgradeEnabled, false);
  assert.equal(await vault.getApiKey(root), 'synthetic-root-secret'); assert.equal(await vault.getApiKey(child), '');
  assert.deepEqual(groups.listRelayGroupIds(root), [root]);
  assert.equal(config.getProviderOverride(root).flagshipModel, 'shared-model');
});

test('删除未参与路由的分组不改路由；无关供应商、架构和经济模型保持', async () => {
  const { root, child } = await station();
  const spare = groups.createRelayGroup(root);
  config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: [root, child, 'deepseek'], modelOrder: {},
    strategy: 'architect-executor', architect: { providerId: root, model: 'shared-model' },
    executor: { providerId: 'deepseek', model: 'other' }, cheapModel: { providerId: root, model: 'shared-model' },
    readOnlyEconomyEnabled: true, readOnlyEconomyUpgradeEnabled: true });
  const before = persistentStorage.getItem('codeghost.model-routing.v1');
  config.removeCustomRelay(spare); config.removeCustomRelay('deepseek');
  assert.equal(persistentStorage.getItem('codeghost.model-routing.v1'), before);
  config.removeCustomRelay(child);
  assert.equal(config.getModelRoutingConfig().failoverEnabled, true);
  assert.equal(config.getModelRoutingConfig().strategy, 'architect-executor');
  assert.equal(config.getModelRoutingConfig().readOnlyEconomyEnabled, true);
});

test('存储畸形、父项缺失/自指及默认模型边界保持兼容，不从父组复制模型', () => {
  for (const value of ['null', '{}', '{bad']) assert.deepEqual(store.readProviderStore(value).providers, {});
  config.saveProviderOverride('oneapi', { models: [' shared ', 'shared', '', 'other'], flagshipModel: 'missing' });
  assert.deepEqual(config.getProviderOverride('oneapi').models, ['shared', 'other']);
  assert.equal(config.getProviderOverride('oneapi').flagshipModel, 'shared');
  config.saveProviderOverride('oneapi', { flagshipModel: 'other' });
  assert.equal(config.getProviderOverride('oneapi').flagshipModel, 'other');
  config.saveProviderOverride('self', { parentProviderId: 'self' });
  config.saveProviderOverride('orphan', { parentProviderId: 'absent' });
  assert.equal(config.getProviderOverride('self').parentProviderId, 'self');
  assert.equal(config.getProviderOverride('orphan').parentProviderId, 'absent');
  config.saveProviderOverride('deepseek', { baseUrl: 'https://official.example/v1' });
  config.saveProviderOverride('fixture-child', { parentProviderId: 'deepseek', displayName: 'independent' });
  assert.equal(config.getProviderOverride('fixture-child').displayName, 'independent');
});
