import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { availableSkillMetadata, builtinSkillDocuments, formatSkillDiscovery, listAvailableSkills, readAvailableSkill, readAvailableSkillResource } from '../api/skillRegistry';
import { getAgentSettings, saveAgentSettings, type AgentSettings } from '../api/agentSettings';
import { appendProjectInstructions } from '../api/agentPrompts';
import { splitSkillDocument } from '../api/instructions';
import { buildPaletteExtensions } from '../api/paletteExtensions';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { persistentStorage } from '../api/persistentKv';

const storage = new Map<string, string>();
const calls: string[] = [];
let project: unknown = [];
const invoke = createPersistentKvFixture(async (command: string) => {
  calls.push(command);
  if (command === 'list_project_skills') return project;
  if (command === 'read_project_skill') return '---\nname: codeghost-debug\ndescription: 项目覆盖\n---\n\n项目技能正文';
  if (command === 'read_skill_resource') return '项目资源正文';
  return null;
});
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } }),
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
const base: AgentSettings = { ...getAgentSettings(), skillsEnabled: true, autoDiscoverSkills: true, disabledBuiltinSkills: [], userSkills: [] };
const settings = (patch: Partial<AgentSettings> = {}) => ({ ...base, ...patch });

test('三项开源适配保留固定版本、MIT许可证和原文散列，适配不要求外部安装', () => {
  const docs = builtinSkillDocuments();
  for (const name of ['systematic-debugging', 'verification-before-completion', 'test-driven-development']) {
    const skill = docs.find(item => item.name === name)!;
    assert(skill, name);
    const resources = skill.resourceContents as Record<string, string>;
    assert.match(resources['references/license.md'], /MIT License[\s\S]*Copyright \(c\) 2025 Jesse Vincent/);
    assert.match(resources['references/upstream.md'], /22f0b463e7a5e579904dd6211a520321035526f7/);
    assert(resources['references/upstream.md'].includes(createHash('sha256').update(resources['references/upstream-skill.md']).digest('hex')));
    assert.match(skill.content, /来源[：:]/);
    assert(!resources['references/upstream.md'].includes('????'));
    assert(!skill.resources.some(resource => resource.startsWith('scripts/')));
  }
});

test('十项真实内置技能与原始SKILL.md和资源逐字一致，不返回正文作为列表元数据', async () => {
  const docs = builtinSkillDocuments();
  assert.equal(docs.length, 10);
  assert.equal(new Set(docs.map(skill => skill.name)).size, docs.length);
  for (const skill of docs) {
    const normalize = (value: string) => value.replace(/\r\n/g, '\n').trimEnd();
    assert.match(skill.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.equal(normalize(skill.content), normalize(readFileSync(new URL('../../skills/' + skill.name + '/SKILL.md', import.meta.url), 'utf8')));
    assert.ok(skill.description.length > 15 && skill.content.length > 300);
    for (const resource of skill.resources) assert.equal(normalize((skill.resourceContents as Record<string, string>)[resource]), normalize(readFileSync(new URL('../../skills/' + skill.name + '/' + resource, import.meta.url), 'utf8')));
  }
  project = [];
  const result = await listAvailableSkills(settings(), 'D:/fixture');
  assert.equal(result.length, 10);
  assert.ok(result.every(skill => !('content' in skill) && !('resourceContents' in skill)));
});

test('阿里编码规范仅在元数据中声明使用条件，短摘要可单独提取，全文按需读取并尊重停用', async () => {
  const name = 'codeghost-alibaba-style';
  const current = settings({ autoDiscoverSkills: false });
  const skill = builtinSkillDocuments().find(item => item.name === name)!;
  const summary = splitSkillDocument(skill.content).body.split('\n\n')[0];
  assert.match(summary, /^无项目规范时.*语言惯例.*已有封装.*项目或目录规则/);
  assert.ok(summary.length <= 140);
  const discovery = formatSkillDiscovery(current);
  assert.ok(discovery.includes(name) && !discovery.includes(summary) && !discovery.includes('BigDecimal'));
  const full = await readAvailableSkill(current, name);
  assert.ok(full.includes(summary));
  assert.match(full, /alibaba\/p3c[\s\S]*BigDecimal[\s\S]*Python[\s\S]*TypeScript/);
  assert.ok(buildPaletteExtensions(current).some(entry => entry.intent.value === name));
  const disabled = { ...current, disabledBuiltinSkills: [name] };
  assert.ok(!formatSkillDiscovery(disabled).includes(name));
  assert.ok(!buildPaletteExtensions(disabled).some(entry => entry.intent.value === name));
  await assert.rejects(readAvailableSkill(disabled, name), /已停用/);
});

test('关闭项目发现仍可使用内置，不访问项目；全局关闭不执行发现', async () => {
  const before = calls.length;
  assert.equal((await listAvailableSkills(settings({ autoDiscoverSkills: false }))).length, 10);
  assert.match(await readAvailableSkill(settings({ autoDiscoverSkills: false }), 'codeghost-debug'), /<skill.*从失败点/s);
  assert.equal(calls.length, before);
  assert.deepEqual(await listAvailableSkills(settings({ skillsEnabled: false })), []);
  await assert.rejects(readAvailableSkill(settings({ skillsEnabled: false }), 'codeghost-debug'), /已在设置中关闭/);
  assert.equal(calls.length, before);
});

test('逐项关闭内置技能只影响该内置，停用项不可读取', async () => {
  const current = settings({ autoDiscoverSkills: false, disabledBuiltinSkills: ['codeghost-debug'] });
  assert.equal(availableSkillMetadata(current).length, 9);
  await assert.rejects(readAvailableSkill(current, 'codeghost-debug'), /不存在或已停用/);
});

test('用户优先于项目，项目优先于内置，大小写一致去重并按实际来源读取', async () => {
  project = [{ name: 'codeghost-debug', description: '项目覆盖', source: '.agents/skills', resources: ['references/project.md'] }];
  const user = { id: 'custom', name: 'codeghost-debug', description: '用户覆盖', enabled: true, instructions: '用户指令' };
  const current = settings({ userSkills: [user] });
  const listed = await listAvailableSkills(current);
  assert.equal(listed.filter(skill => skill.name === 'codeghost-debug').length, 1);
  assert.equal(listed.find(skill => skill.name === 'codeghost-debug')?.kind, 'user');
  assert.equal(await readAvailableSkill(current, 'CODEGHOST-DEBUG'), '用户指令');
  assert.match(await readAvailableSkill(settings(), 'codeghost-debug'), /项目技能正文/);
  assert.equal(await readAvailableSkillResource(settings(), 'codeghost-debug', 'references/project.md'), '项目资源正文');
  await assert.rejects(readAvailableSkillResource(current, 'codeghost-debug', 'references/project.md'), /没有声明/);
  project = [];
  assert.match(await readAvailableSkill(settings(), 'codeghost-debug'), /从失败点向调用方/);
});

test('资源仅按需精确读取；不能跨目录、读外部路径或混用同名技能资源', async () => {
  project = [];
  const current = settings({ autoDiscoverSkills: false });
  const text = await readAvailableSkill(current, 'codeghost-git-delivery');
  assert.match(text, /read_skill_resource/);
  assert.ok(!text.includes('Could not resolve/连接中断'));
  assert.match(await readAvailableSkillResource(current, 'codeghost-git-delivery', 'references/push-failures.md'), /Could not resolve/);
  for (const resource of ['../private', 'references/../SKILL.md', '/etc/passwd', 'C:/private', 'references\\secret', 'references/unknown.md', 'references/./format.md']) {
    await assert.rejects(readAvailableSkillResource(current, 'codeghost-git-delivery', resource));
  }
  await assert.rejects(readAvailableSkill(current, ''), /非空字符串/);
  await assert.rejects(readAvailableSkill(current, 'unknown'), /不存在或已停用/);
});

test('项目发现无效响应保守失败，不静默用内置覆盖可能的项目技能', async () => {
  project = null;
  await assert.rejects(listAvailableSkills(settings()), /无效响应/);
  await assert.rejects(readAvailableSkill(settings(), 'codeghost-debug'), /无效响应/);
  project = [];
});

test('模型只预载有界元数据，转义用户描述，不预载技能正文或资源', () => {
  const text = formatSkillDiscovery(settings());
  assert.match(text, /codeghost-git-delivery/);
  assert.ok(!text.includes('先确认用户授权、仓库和当前分支'));
  assert.ok(!text.includes('Could not resolve/连接中断'));
  assert.ok(text.length < 1800);
  assert.equal(formatSkillDiscovery(settings({ skillsEnabled: false })), '');
  const custom = Array.from({ length: 100 }, (_, index) => ({ id: String(index), name: 'custom-' + index, description: '<override>' + '长描述'.repeat(200), instructions: '不能加载的正文', enabled: true }));
  const bounded = formatSkillDiscovery(settings({ userSkills: custom }));
  assert.ok(bounded.length < 6300);
  assert.ok(!bounded.includes('<override>') && bounded.includes('&lt;override&gt;'));
  assert.ok(!bounded.includes('不能加载的正文'));
});

test('命令面板和运行时采用相同优先级与开关', () => {
  const entries = buildPaletteExtensions(settings({ autoDiscoverSkills: false }), []);
  assert.equal(entries.filter(entry => entry.kind === 'skill').length, 10);
  assert.ok(entries.some(entry => entry.intent.value === 'codeghost-skill-authoring'));
  assert.equal(buildPaletteExtensions(settings({ skillsEnabled: false })).filter(entry => entry.kind === 'skill').length, 0);
});

test('停用状态持久化与旧配置迁移；提示词实际尊重开关', () => {
  saveAgentSettings(settings({ disabledBuiltinSkills: ['codeghost-debug'] }));
  assert.deepEqual(getAgentSettings().disabledBuiltinSkills, ['codeghost-debug']);
  assert.ok(!appendProjectInstructions('base').includes('- codeghost-debug:'));
  saveAgentSettings(settings({ skillsEnabled: false }));
  assert.ok(!appendProjectInstructions('base').includes('<available_skills>'));
  persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ disabledBuiltinSkills: ['codeghost-debug', 'codeghost-debug', 4], userSkills: [] }));
  assert.deepEqual(getAgentSettings().disabledBuiltinSkills, ['codeghost-debug']);
  persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ disabledBuiltinSkills: {} }));
  assert.deepEqual(getAgentSettings().disabledBuiltinSkills, []);
  saveAgentSettings(settings());
});

test('实际Agent工具列出、读正文与读资源，关闭后拒绝读取', async () => {
  project = [];
  const { executeTool } = await import('../api/tools');
  saveAgentSettings(settings({ autoDiscoverSkills: false }));
  const listed = await executeTool({ name: 'list_skills', arguments: {} });
  assert.equal(listed.success, true);
  assert.equal(listed.result.length, 10);
  const read = await executeTool({ name: 'read_skill', arguments: { name: 'codeghost-git-delivery' } });
  assert.equal(read.success, true);
  assert.match(read.result, /不得自动force/);
  const resource = await executeTool({ name: 'read_skill_resource', arguments: { name: 'codeghost-git-delivery', resource: 'references/push-failures.md' } });
  assert.equal(resource.success, true);
  assert.match(resource.result, /远端历史/);
  saveAgentSettings(settings({ skillsEnabled: false }));
  const denied = await executeTool({ name: 'read_skill', arguments: { name: 'codeghost-debug' } });
  assert.equal(denied.success, false);
  assert.match(denied.error!, /已在设置中关闭/);
  saveAgentSettings(settings());
});

test('查看或更改返回副本不影响随包技能', () => {
  const docs = builtinSkillDocuments();
  docs[0].resources.push('references/injected.md');
  docs[0].content = 'changed';
  assert.ok(!builtinSkillDocuments()[0].resources.includes('references/injected.md'));
  assert.notEqual(builtinSkillDocuments()[0].content, 'changed');
});
