import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEvents, type Turn } from '../ideWorkbench/protocol';
import { createPersistentKvFixture } from './persistent-kv-fixture';

test('流式回复、思考与工具回执归入同一轮，取消后仍保留已执行记录', () => {
  const original: Turn[] = [];
  const first = applyEvents(original, [
    { type: 'turn', text: '检查项目' }, { type: 'thinking', text: '摘要' },
    { type: 'activity', tool: 'read_file', stepId: 'one', preview: 'src/main.ts' },
    { type: 'tool', tool: 'read_file', stepId: 'one', success: false, summary: '读取失败' },
    { type: 'text', text: '需要继续处理' }, { type: 'finished', success: false },
  ]);
  assert.deepEqual(original, []);
  assert.equal(first.length, 1);
  assert.equal(first[0].tools.length, 1);
  assert.equal(first[0].tools[0].success, false);
  const second = applyEvents(first, [{ type: 'turn', text: '重试' }, { type: 'text', text: '已恢复' }]);
  assert.equal(first.length, 1);
  assert.equal(second.length, 2);
  assert.equal(second[0].reply, '需要继续处理');
  assert.equal(second[1].reply, '已恢复');
  assert.equal(applyEvents(second, [{ type: 'clear' }]).length, 0);
});

test('分页历史正确前插，代码和原文不被重新解释成工具回执', () => {
  const recent = applyEvents([], [{ type: 'turn', text: '最近' }, { type: 'text', text: '```sql\nSELECT 1;\n```' }]);
  const combined = applyEvents(recent, [{ type: 'history', prepend: true, data: { before: null,
    messages: [{ role: 'user', text: '早期' }, { role: 'assistant', text: '原文' }] } }]);
  assert.deepEqual(combined.map(turn => turn.text), ['早期', '最近']);
  assert.equal(combined[1].reply, recent[0].reply);
  assert.equal(combined[0].tools.length, 0);
  const large = applyEvents([], [{ type: 'turn', text: '测试' }, { type: 'text', text: 'x'.repeat(200001) }]);
  assert.equal(large[0].reply.length, 200000);
});

test('模型设置只投影能力，校验过期修改并复用核心存储', async () => {
  const invoke = createPersistentKvFixture(async command => command === 'list_configured_providers'
    ? [{ id: 'deepseek', has_key: true }] : command === 'get_api_key' ? 'synthetic-key'
      : command === 'path_exists' ? { success: true, data: false } : { success: true, data: 'D:/fixture/project' });
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
  const { hydratePersistentKv, flushPersistentKv, persistentStorage } = await import('../api/persistentKv');
  await hydratePersistentKv();
  const { ideConfiguration } = await import('../api/ideConfiguration');
  const before = await ideConfiguration();
  const { nativeIdeInspect } = await import('../api/nativeHeadless');
  const fromRust = await nativeIdeInspect({ operation: 'configuration', workspace: 'D:/fixture/project', payload: null });
  assert.ok('providers' in fromRust && fromRust.providers.some(provider => provider.id === 'deepseek'), 'Rust空payload不能导致providerId访问崩溃');
  assert.equal(before.networkRequests, 0);
  assert.ok(before.providers.some(provider => provider.id === 'deepseek'));
  await assert.rejects(ideConfiguration({ action: 'saveProvider', providerId: 'deepseek', revision: 'stale' }), /变化/);
  const result = await ideConfiguration({ action: 'saveProvider', providerId: 'deepseek', revision: before.revision,
    enabled: true, protocol: 'openai', baseUrl: 'https://api.deepseek.com', models: ['fixture-model'],
    capabilities: { 'fixture-model': { vision: true, contextTokens: 128000 } } });
  await flushPersistentKv();
  const provider = result.providers.find(provider => provider.id === 'deepseek')!;
  assert.deepEqual(provider.models.map(({ id, vision, contextTokens }) => ({ id, vision, contextTokens })),
    [{ id: 'fixture-model', vision: true, contextTokens: 128000 }]);
  assert.equal(JSON.stringify(result).includes('apiKey'), false);
  await ideConfiguration({ action: 'select', revision: result.revision, providerId: 'deepseek', model: 'fixture-model' });
  assert.equal(JSON.parse(persistentStorage.getItem('codeghost.prefs.v1')!).model, 'fixture-model');
  await assert.rejects(ideConfiguration({ action: 'saveProvider', providerId: 'deepseek', revision: result.revision,
    enabled: true, protocol: 'openai', baseUrl: 'https://user:secret@example.test', models: [] }), /地址/);
  const known = await ideConfiguration({ action: 'saveProvider', providerId: 'deepseek', revision: result.revision,
    enabled: true, protocol: 'openai', baseUrl: 'https://api.deepseek.com', models: ['gpt-4o'] });
  assert.equal(known.providers.find(provider => provider.id === 'deepseek')?.models[0].contextTokens, 128000, '已知模型容量自动回填');
  const { ideModelContextLimit } = await import('../api/ideModelRoute');
  assert.equal(ideModelContextLimit('deepseek', 'gpt-4o'), 128000, '实际请求预检与界面容量一致');
  const valid = { action: 'saveProvider' as const, providerId: 'deepseek', revision: known.revision,
    enabled: true, protocol: 'openai' as const, baseUrl: 'https://api.deepseek.com', models: ['gpt-4o'] };
  await assert.rejects(ideConfiguration({ ...valid, models: ['gpt-4o', 'gpt-4o'] }), /重复/);
  await assert.rejects(ideConfiguration({ ...valid, models: [''] }), /格式/);
  await assert.rejects(ideConfiguration({ ...valid, capabilities: { 'gpt-4o': { contextTokens: 999 } } }), /能力/);
  await assert.rejects(ideConfiguration({ ...valid, capabilities: { 'gpt-4o': { contextTokens: 2000001 } } }), /能力/);
  await assert.rejects(ideConfiguration({ ...valid, capabilities: { 'gpt-4o': { flash: 'yes' as unknown as boolean } } }), /能力/);
  await assert.rejects(ideConfiguration({ ...valid, action: 'select', model: 'missing' }), /模型/);
  await assert.rejects(ideConfiguration({ ...valid, providerId: 'missing' }), /供应商/);
  await assert.rejects(ideConfiguration({ action: 'unknown' as 'read' }), /操作/);
  const manual = await ideConfiguration({ ...valid, capabilities: { 'gpt-4o': { vision: false, contextTokens: 32000 } } });
  assert.equal(manual.providers.find(provider => provider.id === 'deepseek')?.models[0].contextTokens, 32000);
  const automatic = await ideConfiguration({ ...valid, revision: manual.revision, replaceVisibleCapabilities: true, capabilities: {} });
  const autoModel = automatic.providers.find(provider => provider.id === 'deepseek')!.models[0];
  assert.equal(autoModel.contextTokens, 128000, '恢复自动识别必须清除旧的手动窗口');
  assert.equal(autoModel.vision, true, '恢复自动识别必须清除旧的图片禁用覆盖');
  const { saveProviderOverride } = await import('../api/providerConfigStore');
  saveProviderOverride('oneapi-avatar', { displayName: 'deepkey.top', enabled: true });
  saveProviderOverride('oneapi-avatar-group', { parentProviderId: 'oneapi-avatar', groupName: '第二密钥',
    displayName: '旧显示名', enabled: true });
  const names = await ideConfiguration();
  const group = names.providers.find(provider => provider.id === 'oneapi-avatar-group')!;
  assert.equal(group.name, 'deepkey.top · 第二密钥');
  assert.equal(group.brandId, 'oneapi-avatar');
  assert.equal(group.avatarName, 'deepkey.top');
  const available = names.availableProviders.find(provider => provider.id === group.id)!;
  assert.equal(available.name, group.name, '添加渠道与已配置列表读取同一显示名');
  assert.equal(available.avatarName, group.avatarName, '分组与根供应商共用头像名称');
  assert.equal(names.availableProviders.filter(provider => provider.id === 'oneapi').length, 1);
});

test('附件和斜杠命令同时使用时，原生入口发送展开后的指令与图像', async () => {
  const { runNativeHeadless } = await import('../api/nativeHeadless');
  const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
  saveAgentSettings({ ...getAgentSettings(), projectRulesEnabled: false });
  const original = globalThis.fetch;
  const bodies: Array<{ messages: Array<{ role: string; content: Array<{ type: string; text?: string; image_url?: { url: string } }> }> }> = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '检查完成' } }] }) + '\n\ndata: [DONE]\n\n');
  };
  try {
    const result = await runNativeHeadless(JSON.stringify({ prompt: '  /review  ', workspace: 'D:/fixture/project', allowWrite: false, outputFormat: 'json' }), {
      providerId: 'deepseek', model: 'fixture-model', slashCommands: true,
      userContent: [{ type: 'text', text: '  /review  \n\n附件说明' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }],
    });
    assert.equal(result.success, true, result.text);
    assert.equal(bodies.length, 1);
    const content = bodies[0].messages.find(message => message.role === 'user')!.content;
    assert.match(content.find(part => part.type === 'text')!.text!, /审查当前工作区未提交变更/);
    assert.match(content.find(part => part.type === 'text')!.text!, /附件说明/);
    assert.equal(content.find(part => part.type === 'image_url')?.image_url?.url, 'data:image/png;base64,AQID');
  } finally { globalThis.fetch = original; }
});
