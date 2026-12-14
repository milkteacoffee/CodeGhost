import test from 'node:test';
import assert from 'node:assert/strict';
import { workProfileCommand as command } from '../api/workProfileCommands';
import { checkedWorkProfile, profileAgentSettings, workProfileStore, MAX_WORK_PROFILES } from '../api/workProfileData';
import { getAgentSettings, newCustomAgent, saveAgentSettings } from '../api/agentSettings';
import { currentPersonalization, DEFAULT_PERSONALIZATION, savePersonalization, withPersonalization } from '../api/personalization';
import { backgroundWork } from '../api/backgroundWork';
import { profileStorage, profileStorageScope } from '../api/profileStorage';
import { readUserMemories, newUserMemory, saveUserMemory, formatUserMemories } from '../api/userMemory';
import { persistentStorage } from '../api/persistentKv';
import { workProfileRunGuard } from '../api/workProfileRun';
import { personalizationCommand } from '../api/personalizationCommands';
import { learnSkillCandidates, saveLearnedSkillDraft } from '../api/skillLearning';

const values = new Map<string, string>();
let fail = false;
Object.assign(globalThis, { localStorage: { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { if (fail && key === 'codeghost.prefs.v1') { throw new Error('fixture storage failure'); } values.set(key, value); },
  removeItem: (key: string) => values.delete(key) }, window: new EventTarget() });
const KEY = 'codeghost.prefs.v1', AGENT = 'codeghost.agent-settings.v1';
const reset = () => { values.clear(); fail = false; };
async function create(name = '架构师') {
  const before = await command({ command: 'read' });
  return command({ command: 'create', name, revision: before.revision });
}
async function activate(id: string | null) {
  return command({ command: 'activate', id, revision: (await command({ command: 'read' })).revision });
}
function fixture() {
  return { id: 'fixture', name: '测试画像', providerId: '', model: '', personalization: DEFAULT_PERSONALIZATION,
    agent: profileAgentSettings(getAgentSettings()), memories: [] };
}

test('画像切换真实改变Skills、输出风格与个人记忆，默认配置和项目记忆保留', async () => {
  reset();
  persistentStorage.setItem(KEY, JSON.stringify({ untouched: { title: '保留' } }));
  persistentStorage.setItem('codeghost.project-memory.v1', '[{"fixture":"project"}]');
  const baseMemory = { ...newUserMemory(), title: '默认规则', content: '默认内容' };
  assert.equal((await saveUserMemory(baseMemory)).ok, true);
  const snapshot = await create();
  const id = snapshot.profiles[0].id;
  await activate(id);
  const settings = getAgentSettings();
  saveAgentSettings({ ...settings, outputStyleId: 'review', userSkills: [{ id: 'skill-a', name: '测试技能', description: '', instructions: '复核测试', enabled: true }] });
  const first = (await readUserMemories())[0];
  assert.equal((await saveUserMemory({ ...first, content: '画像专属内容' }, first)).ok, true);
  const persona = currentPersonalization();
  await savePersonalization({ ...persona, name: '架构师', address: '极客' }, persona);
  await activate(null);
  assert.equal(getAgentSettings().outputStyleId, 'default');
  assert.equal(getAgentSettings().userSkills.length, 0);
  assert.equal((await readUserMemories())[0].content, '默认内容');
  assert.equal(currentPersonalization().name, DEFAULT_PERSONALIZATION.name);
  await activate(id);
  assert.equal(getAgentSettings().outputStyleId, 'review');
  assert.equal(getAgentSettings().userSkills[0].name, '测试技能');
  assert.match(formatUserMemories(), /画像专属内容/);
  assert.equal(currentPersonalization().name, '架构师');
  assert.deepEqual(JSON.parse(values.get(KEY)!).untouched, { title: '保留' });
  assert.equal(values.get('codeghost.project-memory.v1'), '[{"fixture":"project"}]');
});

test('运行中拒绝切换和删除，存储失败、旧修订、晚到保存不会覆盖其他画像', async () => {
  reset(); const snapshot = await create(); const id = snapshot.profiles[0].id;
  const finish = backgroundWork.begin({ kind: 'conversation', title: 'fixture', workspacePath: '' }, () => undefined);
  await assert.rejects(activate(id), /正在运行/); finish();
  await assert.rejects(command({ command: 'activate', id, revision: 'old' }), /配置已变化/);
  const oldScope = profileStorageScope(AGENT); const raw = await oldScope.read();
  await activate(id);
  await assert.rejects(oldScope.exchange(raw, JSON.stringify(getAgentSettings())), /已切换/);
  await activate(null);
  await assert.rejects(oldScope.read(), /已切换/);
  await assert.rejects(oldScope.exchange(raw, JSON.stringify(getAgentSettings())), /已切换/);
  await activate(id);
  await assert.rejects(command({ command: 'delete', id, revision: (await command({ command: 'read' })).revision }), /先切换/);
  const before = values.get(KEY); fail = true;
  await assert.rejects(activate(null)); fail = false;
  assert.equal(values.get(KEY), before);
  await activate(null);
  await command({ command: 'delete', id, revision: (await command({ command: 'read' })).revision });
  assert.equal((await command({ command: 'read' })).profiles.length, 0);
  await assert.rejects(command({ command: 'activate', id, revision: (await command({ command: 'read' })).revision }), /不存在/);
});

test('JSON导入先预览再追加，保留当前画像且导出不含连接凭据与权限', async () => {
  reset();
  saveAgentSettings({ ...getAgentSettings(), webSearchApiKey: 'fixture-private-value', hooksEnabled: true });
  persistentStorage.setItem(KEY, JSON.stringify({ executionPreferences: { scope: 'machine' }, harmless: true }));
  const exported = await command({ command: 'export' });
  assert.ok(exported.content); assert.doesNotMatch(exported.content!, /fixture-private-value|executionPreferences|hooksEnabled|apiKey/i);
  const before = values.get(KEY);
  const preview = await command({ command: 'preview', content: exported.content! });
  assert.equal(preview.preview?.length, 1); assert.equal(values.get(KEY), before);
  const imported = await command({ command: 'import', content: exported.content!, revision: preview.revision });
  assert.equal(imported.profiles.length, 1); assert.equal(imported.activeId, null);
  await command({ command: 'import', content: exported.content!, revision: imported.revision });
  assert.equal((await command({ command: 'read' })).profiles.length, 2);
  assert.equal(new Set((await command({ command: 'read' })).profiles.map(item => item.id)).size, 2);
});

test('非法、超限或损坏画像显式失败且保留原数据', async () => {
  reset(); const profile = fixture();
  for (const value of [null, [], { ...profile, name: '' }, { ...profile, id: '../escape' },
    { ...profile, memories: Array(49).fill(newUserMemory()) }, { ...profile, agent: { ...profile.agent, hooksEnabled: true } },
    { ...profile, agent: { ...profile.agent, skillsEnabled: 'yes' } },
    { ...profile, agent: { ...profile.agent, customAgents: [{ ...newCustomAgent(), subagentMaxRounds: 99 }] } },
    { ...profile, agent: { ...profile.agent, userSkills: [{ id: 'x', name: 'x', description: '', instructions: '', enabled: true }, { id: 'x', name: 'x', description: '', instructions: '', enabled: true }] } }]) {
    assert.throws(() => checkedWorkProfile(value));
  }
  for (const content of ['[]', '{}', 'invalid', 'a'.repeat(2 * 1024 * 1024 + 1), JSON.stringify({ format: 'codeghost-work-profiles', version: 2, profiles: [profile] })]) {
    await assert.rejects(command({ command: 'preview', content }));
  }
  assert.throws(() => workProfileStore({ workProfiles: { version: 1, activeId: 'missing', profiles: [profile] } }));
  assert.throws(() => workProfileStore({ workProfiles: { version: 1, activeId: null, profiles: [profile, profile] } }));
  values.set(KEY, '{invalid'); await assert.rejects(command({ command: 'read' })); assert.equal(values.get(KEY), '{invalid');
  reset();
  for (let index = 0; index < MAX_WORK_PROFILES; index++) { await create('画像' + index); }
  await assert.rejects(create(), /最多保留/);
  assert.equal((await command({ command: 'read' })).profiles.length, MAX_WORK_PROFILES);
});

test('画像与全局能力分开保存，非画像键沿用原存储和CAS合同', async () => {
  reset(); const snapshot = await create(); await activate(snapshot.profiles[0].id);
  saveAgentSettings({ ...getAgentSettings(), autoVerifyAfterEdits: false });
  assert.equal(getAgentSettings().autoVerifyAfterEdits, false);
  await activate(null); assert.equal(getAgentSettings().autoVerifyAfterEdits, false);
  await activate(snapshot.profiles[0].id);
  assert.throws(() => saveAgentSettings({ ...getAgentSettings(), autoVerifyAfterEdits: true, skillsEnabled: false }), /分别保存/);
  const scope = profileStorageScope('codeghost.test.fixture');
  assert.equal(await scope.read(), null);
  assert.equal((await scope.exchange(null, '1')).swapped, true);
  assert.equal((await scope.exchange(null, '2')).swapped, false);
  profileStorage.setItem('codeghost.test.fixture', '3'); assert.equal(profileStorage.getItem('codeghost.test.fixture'), '3');
});

test('身份、语言与语气通过真实Prompt生成器注入，旧字段兼容', () => {
  const prompt = withPersonalization('工具合同', { ...DEFAULT_PERSONALIZATION, name: '小灵', address: '极客', userIdentity: '前端开发',
    agentIdentity: '导师', language: 'classical', tone: 'encouraging' });
  for (const part of ['小灵', '极客', '前端开发', '导师', '文言文', '温柔鼓励', '工具合同', '不能改变工具权限']) { assert.ok(prompt.includes(part), part); }
});

test('跨窗口切换后在途任务停止，切回同一画像也不能复活旧请求', async () => {
  reset(); const snapshot = await create();
  const assertProfile = await workProfileRunGuard();
  await assertProfile();
  await activate(snapshot.profiles[0].id);
  await assert.rejects(assertProfile(), /其他窗口切换/);
  await activate(null);
  await assert.rejects(assertProfile(), /其他窗口切换/);
  const fresh = await workProfileRunGuard(); await fresh();
});

test('双端个性化命令共享输出风格，画像切换阻止迟到保存和选模', async () => {
  reset();
  const first = await personalizationCommand({ command: 'read' });
  assert.ok(first.output?.choices.some(style => style.id === 'review'));
  const styled = await personalizationCommand({ command: 'saveOutputStyle', value: 'review', expected: first.output!.id, scope: first.scope });
  assert.equal(styled.output!.id, 'review');
  await assert.rejects(personalizationCommand({ command: 'saveOutputStyle', value: 'default', expected: 'default' }), /已变化/);
  await assert.rejects(personalizationCommand({ command: 'saveOutputStyle', value: 'unknown', expected: 'review' }), /不存在/);
  const saved = await personalizationCommand({ command: 'save', value: { ...styled.value, userIdentity: '测试开发' }, expected: styled.value, scope: styled.scope });
  assert.equal(saved.value.userIdentity, '测试开发');
  const profile = await create(); await activate(profile.profiles[0].id);
  await assert.rejects(personalizationCommand({ command: 'save', value: saved.value, expected: saved.value, scope: saved.scope }), /画像已切换/);
  await assert.rejects(personalizationCommand({ command: 'selectMain', providerId: 'missing', model: 'missing', revision: '', scope: saved.scope }), /画像已切换/);
  await assert.rejects(personalizationCommand({ command: 'invalid' } as never), /操作无效/);
  const current = await personalizationCommand({ command: 'read' });
  await assert.rejects(personalizationCommand({ command: 'selectMain', providerId: 'missing', model: 'missing', revision: current.configuration.revision }), /不存在/);
});

const learnedCandidate = () => learnSkillCandidates([], '每次开发完成先验证，然后提交推送', 'fixture-turn', '')[0];

test('学习草稿只写当前画像，停用与去重保持，默认配置和其他画像不变', async () => {
  reset();
  assert.deepEqual(await saveLearnedSkillDraft(learnedCandidate()), { duplicate: false });
  const base = values.get(AGENT);
  const first = await create('画像一'); const firstId = first.profiles[0].id;
  const second = await create('画像二'); const secondId = second.profiles[1].id;
  await activate(firstId);
  saveAgentSettings({ ...getAgentSettings(), userSkills: [] });
  assert.deepEqual(await saveLearnedSkillDraft(learnedCandidate()), { duplicate: false });
  assert.deepEqual(await saveLearnedSkillDraft(learnedCandidate()), { duplicate: true });
  assert.equal(getAgentSettings().userSkills.length, 1);
  assert.equal(getAgentSettings().userSkills[0].enabled, false);
  assert.equal(values.get(AGENT), base);
  await activate(secondId);
  assert.equal(getAgentSettings().userSkills.length, 1);
  assert.equal(getAgentSettings().userSkills[0].name, 'development-delivery');
  await activate(null); assert.equal(values.get(AGENT), base);
});

test('学习草稿并发保存保留新技能，画像切换和写入失败不串写', async () => {
  reset(); const snapshot = await create(); const id = snapshot.profiles[0].id; await activate(id);
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let conflict: (() => void) | undefined;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
    request: async (_name: string, callback: () => unknown) => { const action = conflict; conflict = undefined; action?.(); return callback(); },
  } } });
  try {
    conflict = () => {
      const prefs = JSON.parse(values.get(KEY)!);
      prefs.workProfiles.profiles[0].agent.userSkills.push({ id: 'other', name: 'other-window', description: '', instructions: '独立修改', enabled: true });
      values.set(KEY, JSON.stringify(prefs));
    };
    await saveLearnedSkillDraft(learnedCandidate());
    assert.deepEqual(getAgentSettings().userSkills.map(skill => skill.name), ['other-window', 'development-delivery']);
    saveAgentSettings({ ...getAgentSettings(), userSkills: [] });
    conflict = () => {
      const prefs = JSON.parse(values.get(KEY)!); prefs.workProfiles.activeId = null;
      values.set(KEY, JSON.stringify(prefs));
    };
    await assert.rejects(saveLearnedSkillDraft(learnedCandidate()), /已切换/);
    assert.equal(getAgentSettings().userSkills.length, 0);
    await activate(id); assert.equal(getAgentSettings().userSkills.length, 0);
    const before = values.get(KEY); fail = true;
    await assert.rejects(saveLearnedSkillDraft(learnedCandidate()), /fixture storage failure/); fail = false;
    assert.equal(values.get(KEY), before); assert.equal(getAgentSettings().userSkills.length, 0);
  } finally {
    fail = false;
    if (previousNavigator) { Object.defineProperty(globalThis, 'navigator', previousNavigator); }
    else { Reflect.deleteProperty(globalThis, 'navigator'); }
  }
});

test('学习草稿拒绝损坏Skills配置并保留原文', async () => {
  reset();
  for (const value of ['[]', 'null', '{"userSkills":{}}']) {
    values.set(AGENT, value);
    await assert.rejects(saveLearnedSkillDraft(learnedCandidate()), /格式无效/);
    assert.equal(values.get(AGENT), value);
  }
});
