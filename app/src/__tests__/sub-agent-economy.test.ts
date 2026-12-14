import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restrictSubAgentOptions } from '../api/subAgentDispatch';
import { getModelRoutingConfig, saveModelRoutingConfig, saveProviderOverride } from '../api/providerConfig';
import { resolveSubAgentProfile } from '../api/subAgentProfiles';
import { lightDocumentPath, subAgentModelOptions } from '../api/subAgentRouting';
import { getAgentSettings, newCustomAgent, saveAgentSettings } from '../api/agentSettings';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
const parent = { providerId: 'deepseek', model: 'fixture-main', apiKey: 'synthetic-parent-credential',
  maxContextTokens: 1_000_000, reasoningLevel: '超高' as const, maxIterations: 8 };
const small = { providerId: 'oneapi', model: 'fixture-small' };
function configure() {
  saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: small });
  saveProviderOverride(small.providerId, { modelCapabilities: { [small.model]: { tools: true, contextTokens: 24_000 } } });
}

test('跨供应商经济子任务不继承主供应商密钥', () => {
  configure();
  const child = restrictSubAgentOptions(parent);
  assert.equal(child.providerId, small.providerId);
  assert.equal(child.apiKey, undefined);
});

test('主模型锁定只约束主执行器，不阻断显式配置的经济子模型', () => {
  configure();
  const child = restrictSubAgentOptions({ ...parent, useSelectedModel: true });
  assert.equal(child.model, small.model);
  assert.equal(child.maxContextTokens, 24_000);
  assert.equal(child.reasoningLevel, undefined);
});

test('纯文档整理可用经济子模型，复杂实现继续使用主模型', () => {
  configure();
  const child = restrictSubAgentOptions({ ...parent, subAgentPaths: ['docs/guide.md'] }, true, resolveSubAgentProfile('docs'));
  assert.equal(child.model, small.model);
  assert.ok(!child.allowedTools?.includes('exec_command'));
  assert.ok(child.allowedTools?.includes('write_file'));
  assert.equal(restrictSubAgentOptions(parent, true, resolveSubAgentProfile('implement')).model, parent.model);
});

test('资料子任务具有联网搜索和大结果续读能力，仍取父权限交集', () => {
  configure();
  const child = restrictSubAgentOptions(parent, false, resolveSubAgentProfile('research'));
  assert.ok(child.allowedTools?.includes('web_search'));
  assert.ok(child.allowedTools?.includes('read_tool_output'));
  const restricted = restrictSubAgentOptions({ ...parent, allowedTools: ['read_file'] }, false, resolveSubAgentProfile('research'));
  assert.deepEqual(restricted.allowedTools, ['read_file']);
});

test('未配置经济模型时不猜模型或改变父思考档位', () => {
  saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: undefined });
  assert.deepEqual(subAgentModelOptions(parent, false), {});
  assert.equal(restrictSubAgentOptions(parent).model, parent.model);
  assert.equal(restrictSubAgentOptions(parent).reasoningLevel, parent.reasoningLevel);
});

test('轻量文档资格拒绝代码、混合路径、构建配置与越界路径', () => {
  configure();
  for (const path of ['README.md', 'doc/a.MARKDOWN', 'docs/a.txt', 'a.rst', 'a.adoc']) assert.equal(lightDocumentPath(path), true, path);
  for (const path of ['a.ts', 'CMakeLists.txt', 'x/requirements.txt', 'constraints.txt', '../a.md', '/a.md', 'C:/a.md']) assert.equal(lightDocumentPath(path), false, path);
  const docs = resolveSubAgentProfile('docs');
  for (const paths of [undefined, [], ['docs/a.md', 'app/a.ts'], ['requirements.txt']]) {
    assert.deepEqual(subAgentModelOptions({ ...parent, subAgentPaths: paths }, true, docs), {});
  }
  for (const profile of ['implement', 'fix', 'review', 'test', 'refactor']) {
    assert.deepEqual(subAgentModelOptions(parent, false, resolveSubAgentProfile(profile)), {});
  }
});

test('同供应商保留凭据且窗口只收紧，不虚构未知能力', () => {
  configure();
  const same = { providerId: parent.providerId, model: 'same-small' };
  saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: same });
  saveProviderOverride(same.providerId, { modelCapabilities: { [same.model]: { tools: true, contextTokens: 64_000 } } });
  assert.equal(subAgentModelOptions(parent, false).apiKey, parent.apiKey);
  assert.equal(subAgentModelOptions({ ...parent, maxContextTokens: 12_000 }, false).maxContextTokens, 12_000);
  assert.equal(subAgentModelOptions({ ...parent, maxContextTokens: undefined }, false).maxContextTokens, 64_000);
  saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: { ...same, model: 'unknown' } });
  assert.equal(subAgentModelOptions(parent, false).maxContextTokens, parent.maxContextTokens);
});

test('显式档位模型和思考优先，inherit不作为真实思考档位', () => {
  configure();
  const custom = { ...newCustomAgent(), id: 'economy-custom', instructions: '整理资料', subagentEnabled: true,
    providerId: 'oneapi', model: 'explicit-small', reasoningLevel: '低' as const };
  saveAgentSettings({ ...getAgentSettings(), customAgents: [custom] });
  const profile = resolveSubAgentProfile(custom.id);
  const result = subAgentModelOptions(parent, false, profile);
  assert.equal(result.model, custom.model); assert.equal(result.reasoningLevel, custom.reasoningLevel);
  assert.equal(result.apiKey, undefined);
  assert.equal(subAgentModelOptions(parent, false, { ...profile!, providerId: undefined }).providerId, parent.providerId);
  assert.equal(subAgentModelOptions(parent, false, { ...profile!, model: undefined }).model, parent.model);
  assert.deepEqual(subAgentModelOptions(parent, true, { ...profile!, providerId: undefined, model: undefined }), { reasoningLevel: '低' });
  saveAgentSettings({ ...getAgentSettings(), customAgents: [{ ...custom, reasoningLevel: 'inherit' }] });
  assert.equal(resolveSubAgentProfile(custom.id)?.reasoningLevel, undefined);
  assert.equal(subAgentModelOptions(parent, true, resolveSubAgentProfile(custom.id)).reasoningLevel, parent.reasoningLevel);
});

test('本地主任务不自动外发，仍可使用本地小模型', () => {
  configure();
  const local = { ...parent, providerId: 'ollama' };
  assert.deepEqual(subAgentModelOptions(local, false), {});
  saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: { providerId: 'ollama', model: 'local-small' } });
  assert.equal(subAgentModelOptions(local, false).model, 'local-small');
  assert.equal(subAgentModelOptions(parent, false).apiKey, undefined);
});
