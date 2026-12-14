import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const invoke = createPersistentKvFixture(async command => command === 'list_project_skills' ? []
  : command === 'knowledge_operation' ? { items: [], total: 0 } : command === 'list_configured_providers' ? [] : null);
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const { hydratePersistentKv, flushPersistentKv, readPersistentItem } = await import('../api/persistentKv');
await hydratePersistentKv();
const { ideManagement } = await import('../api/ideManagement');
const { getAgentSettings, saveAgentSettings, newMcpServer } = await import('../api/agentSettings');
const workspace = 'D:/fixture/management';
saveAgentSettings({ ...getAgentSettings(), projectRulesEnabled: false,
  mcpServers: [{ ...newMcpServer(), id: 'private-server', name: '私有连接', endpoint: 'node', env: 'AUTH_TOKEN=independent-private-fixture', enabled: true }] });
await flushPersistentKv();

test('语言服务器列表独立读取，保存使用共享CAS并拒绝无效和重复身份',async()=>{
  const current=await ideManagement(workspace,{action:'languageServers'});
  const server={id:'fixture-lsp',name:'TS',command:'node',args:'--stdio',extensions:'.ts',enabled:true};
  const result=await ideManagement(workspace,{action:'saveLanguageServers',revision:String(current.revision),servers:[server]});
  assert.deepEqual((result.languageServers as Array<{id:string}>).map(item=>item.id),['fixture-lsp']);
  await assert.rejects(ideManagement(workspace,{action:'saveLanguageServers',revision:'old',servers:[]}),/变化/);
  await assert.rejects(ideManagement(workspace,{action:'saveLanguageServers',revision:String(result.revision),servers:[server,server]}),/重复/);
  await assert.rejects(ideManagement(workspace,{action:'saveLanguageServers',revision:String(result.revision),servers:[{...server,command:''}]}),/启动程序/);
  const deleted=await ideManagement(workspace,{action:'saveLanguageServers',revision:String(result.revision),servers:[]});
  assert.deepEqual(deleted.languageServers,[]);
});

test('共享技能、Agent和MCP管理支持修改、并发保护并保留隐藏字段', async () => {
  let current = await ideManagement(workspace, { action: 'catalog' });
  assert.ok(!JSON.stringify(current).includes('independent-private-fixture'));
  const change = async (action: string, item: Record<string, unknown>) => {
    current = await ideManagement(workspace, { action, revision: String(current.revision), item });
  };
  await change('saveSkill', { name: '测试规则', instructions: '先验证再交付', enabled: true });
  const skill = (current.userSkills as Array<{ id: string }>)[0]; assert.ok(skill.id);
  await change('saveSkill', { ...skill, name: '更新规则', instructions: '运行相关测试', enabled: true });
  assert.equal((current.userSkills as Array<{ name: string }>)[0].name, '更新规则');
  await change('saveAgent', { name: '只读顾问', instructions: '只做分析', enabled: true, providerId: 'deepseek', model: 'fixture' });
  assert.equal((current.agents as Array<{ model: string }>)[0].model, 'fixture');
  await change('saveMcp', { id: 'private-server', name: '新名称', transport: 'stdio', endpoint: 'node', args: '--version', enabled: true });
  assert.match(String(await readPersistentItem('codeghost.agent-settings.v1')), /independent-private-fixture/);
  assert.ok(!JSON.stringify(current).includes('independent-private-fixture'));
  await assert.rejects(ideManagement(workspace, { action: 'saveSkill', revision: 'stale', item: {} }), /其他窗口/);
  await assert.rejects(change('saveMcp', { name: '坏配置', transport: 'ftp', endpoint: 'bad' }), /传输/);
  await assert.rejects(change('saveSkill', { name: '空指令', instructions: '' }), /指令/);
  await assert.rejects(change('saveAgent', { name: '', instructions: '指令' }), /名称/);
  await assert.rejects(change('deleteSkill', { id: 'missing' }), /变化/);
  const builtin = (current.builtinSkills as Array<{ name: string }>)[0]; assert.ok(builtin.name);
  current = await ideManagement(workspace, { action: 'toggleBuiltinSkill', revision: String(current.revision), name: builtin.name, enabled: false });
  assert.equal((current.builtinSkills as Array<{ name: string; enabled: boolean }>).find(item => item.name === builtin.name)?.enabled, false);
  await change('deleteSkill', skill);
  await change('deleteAgent', (current.agents as Array<Record<string, unknown>>)[0]);
  await change('deleteMcp', { id: 'private-server' });
  assert.equal((current.userSkills as unknown[]).length, 0);
  assert.equal((current.agents as unknown[]).length, 0);
  assert.equal((current.mcpServers as unknown[]).length, 0);
});
test('个人与项目记忆使用共享修订，操作不调用模型', async () => {
  const empty = await ideManagement(workspace, { action: 'memory' }); assert.deepEqual(empty.user, []);
  for (const scope of ['project', 'user']) {
    let result = await ideManagement(workspace, { action: 'saveMemory', scope, item: { title: '中文交付', content: '输出使用中文', enabled: true } });
    const saved = (result[scope] as Array<{ id: string; rev: number }>)[0]; assert.ok(saved.id);
    await assert.rejects(ideManagement(workspace, { action: 'saveMemory', scope, item: { ...saved, rev: -1 } }), /变化/);
    result = await ideManagement(workspace, { action: 'deleteMemory', scope, item: saved }); assert.deepEqual(result[scope], []);
  }
  const usage = await ideManagement(workspace, { action: 'usage' }); assert.ok(usage.summary);
  assert.deepEqual((await ideManagement(workspace, { action: 'knowledge' })).page, { items: [], total: 0 });
  await assert.rejects(ideManagement(workspace, { action: 'unknown' }), /尚未接入/);
  await assert.rejects(ideManagement(workspace, { action: 'saveMemory', scope: 'user', item: { title: '过长', content: '中'.repeat(601) } }), /格式无效/);
});
test('钩子沿用共享配置保存，旧请求头不向界面返回', async () => {
  let current = await ideManagement(workspace, { action: 'hooks' });
  current = await ideManagement(workspace, { action: 'saveHook', revision: String(current.revision), item: {
    name: '完成检查', event: 'task_complete', kind: 'prompt', promptText: '检查最终产物', enabled: true,
  } });
  assert.equal((current.hooks as unknown[]).length, 1);
  const hook = (current.hooks as Array<{ id: string }>)[0];
  await assert.rejects(ideManagement(workspace, { action: 'saveHook', revision: String(current.revision), item: { ...hook, name: '坏事件', event: 'unknown', kind: 'command' } }), /类型无效/);
  current = await ideManagement(workspace, { action: 'deleteHook', revision: String(current.revision), item: hook });
  assert.deepEqual(current.hooks, []);
});
