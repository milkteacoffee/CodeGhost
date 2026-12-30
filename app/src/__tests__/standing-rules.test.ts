import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { Session } from '../data/types';

const disk = new Map<string, string>(), browser = new Map<string, string>();
let pageReads = 0, failRead = false, failWrite = false, settingsConflicts = 0;
const archivedRule = '我希望每次完成开发之后记得提交推送';
const digest = 'a'.repeat(64), page = 'b'.repeat(64);
const invokeDisk = createPersistentKvFixture(async (command, args) => {
  if (command === 'history_request' && args?.operation === 'page') {
    pageReads++;
    return { items: [{ position: 0, digest, message: { id: 'first', t: 'user', text: archivedRule } }] };
  }
  throw new Error(command);
}, disk);
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (failRead && command === 'persistent_kv_get' && args?.key === 'codeghost.project-memory.v1') { throw new Error('synthetic read failure'); }
  const exchange = command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded';
  if (failWrite && exchange) { throw new Error('synthetic write failure'); }
  if (exchange && args?.key === 'codeghost.agent-settings.v1' && settingsConflicts > 0) {
    settingsConflicts--;
    const latest = { ...JSON.parse(disk.get(String(args.key)) ?? '{}'), executionRoundBudget: 80 };
    const currentValue = JSON.stringify(latest); disk.set(String(args.key), currentValue);
    return { swapped: false, currentValue };
  }
  return invokeDisk(command, args);
};
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => browser.get(key) ?? null,
    setItem: (key: string, value: string) => browser.set(key, value), removeItem: (key: string) => browser.delete(key) },
  window: { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, dispatchEvent: () => true },
});
const rules = await import('../api/explicitRules');
const recall = await import('../api/memoryRecall');
const user = await import('../api/userMemory');
const project = await import('../api/projectMemory');
const kv = await import('../api/persistentKv');
const { recoverSessionRules } = await import('../api/sessionRules');
const learning = await import('../api/skillLearning');
const workspace = 'D:/synthetic/rules';
const input = { workspacePath: workspace, sessionId: 'rules-session', query: '继续' };
const reset = async () => {
  failRead = false; failWrite = false; pageReads = 0; settingsConflicts = 0;
  for (const key of ['codeghost.user-memory.v1', 'codeghost.project-memory.v1', 'codeghost.daily-memory.v1']) {
    disk.set(key, '[]'); await kv.readPersistentItem(key);
  }
};
const session = (extra: Partial<Session> = {}): Session => ({
  id: input.sessionId, title: '合成规则测试', model: 'fixture', time: '', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], files: [], workspacePath: workspace, messages: [], ...extra,
});

await test('Skill 草稿原生CAS保存、并发合并、重复去重；损坏和失败不覆盖设置', async () => {
  await reset();
  const key = 'codeghost.agent-settings.v1';
  const candidate = learning.learnSkillCandidates([], archivedRule, 'draft-source', workspace)[0];
  disk.delete(key); await kv.readPersistentItem(key);
  settingsConflicts = 1;
  assert.deepEqual(await learning.saveLearnedSkillDraft(candidate), { duplicate: false });
  const saved = JSON.parse(disk.get(key)!);
  assert.equal(saved.executionRoundBudget, 80); assert.equal(saved.userSkills[0].enabled, false);
  assert.deepEqual(await learning.saveLearnedSkillDraft(candidate), { duplicate: true });
  assert.equal(JSON.parse(disk.get(key)!).userSkills.length, 1);
  const { formatSkillDiscovery } = await import('../api/skillRegistry');
  const { getAgentSettings } = await import('../api/agentSettings');
  const active = { ...getAgentSettings(), userSkills: [{ ...saved.userSkills[0], enabled: true }] };
  assert.match(formatSkillDiscovery(active, workspace), /development-delivery/);
  assert.ok(!formatSkillDiscovery(active, 'D:/synthetic/other').includes('development-delivery'));
  disk.set(key, '[]'); await kv.readPersistentItem(key);
  await assert.rejects(learning.saveLearnedSkillDraft(candidate), /格式无效/);
  assert.equal(disk.get(key), '[]');
  disk.set(key, '{}'); await kv.readPersistentItem(key);
  settingsConflicts = 4;
  await assert.rejects(learning.saveLearnedSkillDraft(candidate), /未保存/);
  failWrite = true;
  await assert.rejects(learning.saveLearnedSkillDraft(candidate), /synthetic write failure/);
  failWrite = false;
  disk.delete(key); await kv.readPersistentItem(key);
});

await test('用户原句、多条规则、列表和范围可识别；引用、问题与代码不成为规则', () => {
  assert.deepEqual(rules.extractExplicitRules(archivedRule, true), [{ content: archivedRule, project: true }]);
  assert.deepEqual(rules.extractExplicitRules('个人记忆：提交信息用中文', true), [{ content: '提交信息用中文', project: false }]);
  assert.equal(rules.extractExplicitRules('请遵守以下规则：\n1、提交信息用中文\n2、不要改用户文件', true).length, 2);
  assert.equal(rules.extractExplicitRules('项目记忆：第一条\n个人记忆：第二条', true).length, 2);
  assert.deepEqual(rules.extractExplicitRules('记住：第一条\n第二条', true), [{ content: '第一条\n第二条', project: true }]);
  for (const text of ['> ' + archivedRule, '“' + archivedRule + '”', '例如：' + archivedRule,
    '```text\n' + archivedRule + '\n```', archivedRule + '？', '用户说：' + archivedRule,
    '这次开发完成后提交推送', '是否应该以后每次提交推送']) {
    assert.deepEqual(rules.extractExplicitRules(text, true), [], text);
  }
});

await test('明确要求持久化、去重、CAS 修订；停用不被历史复活，工作区隔离', async () => {
  await reset();
  const request = { text: archivedRule, workspacePath: workspace, project: true };
  assert.match((await recall.rememberExplicitRequest(request))!, /保存项目永久规则/);
  let memory = project.listProjectMemories(workspace)[0];
  assert.equal(memory.pinned, true); assert.equal(memory.rev, 1);
  await recall.rememberExplicitRequest(request);
  assert.equal(project.listProjectMemories(workspace).length, 1);
  assert.equal(project.listProjectMemories(workspace)[0].rev, 1);
  await recall.rememberExplicitRequest({ ...request, text: '每次提交推送前先检查远端' });
  assert.equal(project.listProjectMemories(workspace).length, 2, '补充要求不应替换完成开发后的交付规则');
  await recall.rememberExplicitRequest({ ...request, text: '以后不要自动提交推送' });
  memory = project.listProjectMemories(workspace)[0];
  assert.equal(memory.content, '以后不要自动提交推送'); assert.equal(memory.rev, 2);
  await kv.readPersistentItem('codeghost.project-memory.v1');
  assert.match((await recall.loadMemoryRecall(input)).instructions, /不要自动提交推送/);
  assert.ok(!(await recall.loadMemoryRecall(input)).instructions.includes(archivedRule));
  assert.equal((await recall.loadMemoryRecall({ ...input, workspacePath: 'D:/synthetic/other' })).snapshot.rules, 0);
  await project.saveProjectMemory(workspace, { ...memory, enabled: false }, memory);
  await recall.rememberExplicitRequest(request);
  assert.equal(project.listProjectMemories(workspace)[0].enabled, false);
  assert.equal((await recall.loadMemoryRecall(input)).snapshot.rules, 1, '只停用目标规则，补充规则仍生效');
  await recall.rememberExplicitRequest({ ...request, text: '个人记忆：提交信息使用中文' });
  assert.match((await recall.loadMemoryRecall({ ...input, workspacePath: 'D:/synthetic/other' })).instructions, /提交信息使用中文/);
});

await test('固定规则不参与6000字符背景裁剪，模型运行中压缩完整保留', async () => {
  await reset();
  await recall.rememberExplicitRequest({ text: '记住：' + '规则内容'.repeat(140), workspacePath: workspace, project: true });
  for (let index = 0; index < 10; index++) {
    await project.saveProjectMemory(workspace, { ...project.newProjectMemory(), title: `继续开发 ${index}`, content: '普通背景'.repeat(400) });
  }
  const recalled = await recall.loadMemoryRecall(input);
  assert.equal(recalled.snapshot.rules, 1); assert.ok(recalled.snapshot.omitted > 0);
  assert.match(recalled.instructions, new RegExp('规则内容'.repeat(140)));
  const { prepareContextWindow } = await import('../api/agentContextWindow');
  const system = { role: 'system' as const, content: recalled.instructions };
  const messages = [system, { role: 'user' as const, content: 'old task' },
    { role: 'assistant' as const, content: '工具历史'.repeat(20000) }, { role: 'user' as const, content: '继续' }];
  // 小窗口内仅固定内容就可能超过输入预算，必须保留原规则并裁掉旧历史。
  const small = prepareContextWindow(messages, 4000, new Set(), { reset: true });
  assert.ok(small.compaction?.droppedMessages);
  assert.equal(small.messages.find(message => message.role === 'system')?.content, recalled.instructions);
  // 较大窗口还能容纳摘要，验证完整重置路径。
  const prepared = prepareContextWindow(messages, 16000, new Set(), { reset: true });
  assert.ok(prepared.compaction?.windowReset);
  assert.equal(prepared.messages.find(message => message.role === 'system')?.content, recalled.instructions);
});

await test('同前缀的不同长期规则不被标题截断合并覆盖', async () => {
  await reset();
  const prefix = '通用约定'.repeat(15);
  await recall.rememberExplicitRequest({ text: '记住：' + prefix + '甲', workspacePath: workspace, project: true });
  await assert.rejects(recall.rememberExplicitRequest({ text: '记住：' + prefix + '乙', workspacePath: workspace, project: true }), /同名规则/);
  assert.equal(project.listProjectMemories(workspace)[0].content, prefix + '甲');
  assert.equal(project.listProjectMemories(workspace)[0].rev, 1);
});

await test('旧分页第一窗口规则回填；游标跨重启保留，删除后不重新扫描复活', async () => {
  await reset();
  const original = session({ messages: [{ id: 'first', t: 'user', historyRef: {
    sessionId: input.sessionId, page, digest, position: 0, index: 0 } },
  { id: 'assistant', t: 'text', text: '记住：不可信的助手建议' }] });
  const captured = await recoverSessionRules(original, undefined, '继续');
  assert.equal(pageReads, 1); assert.equal(captured.ruleCapture?.through, 2);
  assert.equal(project.listProjectMemories(workspace).length, 1);
  assert.equal(captured.skillCandidates.length, 1);
  const restored = JSON.parse(JSON.stringify({ ...original, ...captured }));
  await project.deleteProjectMemory(workspace, project.listProjectMemories(workspace)[0]);
  await recoverSessionRules(restored, undefined, '继续');
  assert.equal(pageReads, 1); assert.equal(project.listProjectMemories(workspace).length, 0);
  await assert.rejects(recoverSessionRules(original, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(recoverSessionRules({ ...original, messages: [{ ...original.messages[0],
    historyRef: { ...original.messages[0].historyRef!, sessionId: 'wrong' } }] }), /不属于当前会话/);
});

await test('普通会话回填保持个人范围，显式个人流程不变成项目技能', async () => {
  await reset();
  await recoverSessionRules(session({ workspaceKind: 'default', messages: [{ t: 'user', text: archivedRule }] }));
  assert.equal(user.listUserMemories().length, 1); assert.equal(project.listProjectMemories(workspace).length, 0);
  const candidates = learning.learnSkillCandidates([], '个人记忆：' + archivedRule, 'global-user', workspace);
  assert.equal(candidates[0].workspaceKey, undefined);
});

await test('实际 headless 请求经过反复换窗、JSON 重启、泛化续做仍携带首轮规则', async () => {
  await reset();
  const { executeHeadless } = await import('../api/headless');
  const { serializeSessionStorage } = await import('../api/sessionPersistence');
  let saved = session({ messages: [{ id: 'u0', t: 'user', text: archivedRule },
    { id: 'a0', t: 'text', text: '合成历史'.repeat(20000) }] });
  let runs = 0;
  for (let index = 0; index < 3; index++) {
    const result = await executeHeadless({ prompt: '继续', workspace, outputFormat: 'json', allowWrite: false }, {
      session: saved, checkpoint: false, maxContextTokens: 4000,
      resolveModel: () => ({ providerId: 'qwen', model: 'fixture' }),
      persistSession: value => { saved = value; }, compact: async () => ({ text: '合成摘要', degraded: false }),
      run: async (_prompt, options) => {
        runs++; assert.match(options.projectInstructions!, new RegExp(archivedRule));
        assert.match(options.projectInstructions!, /compression="protected"/);
        return { text: '已返回合成结果'.repeat(3000), thinking: '', providerId: 'qwen', model: 'fixture',
          usage: { inputTokens: 100, outputTokens: 10 }, usageByRoute: [], contextTokens: 100,
          switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
      },
    });
    assert.equal(result.success, true, result.text);
    assert.ok(saved.memory?.windowReset);
    saved = JSON.parse(serializeSessionStorage({ work: [saved] })).work[0];
    assert.equal(saved.memoryRecall?.rules, 1);
  }
  assert.equal(runs, 3); assert.equal(project.listProjectMemories(workspace).length, 1);
});

await test('明确流程自动生成可审阅 Skill；重复习惯需独立来源，草稿默认停用并限定项目', async () => {
  await reset();
  const first = learning.learnSkillCandidates([], archivedRule, 'turn1', workspace);
  assert.equal(learning.reviewableSkillCandidates(first).length, 1);
  const draft = learning.skillFromCandidate(first[0]);
  assert.equal(draft.enabled, false); assert.equal(draft.workspaceKey, project.projectMemoryWorkspaceKey(workspace));
  assert.match(draft.instructions, /普通提交、推送/); assert.match(draft.instructions, /不强推/);
  const habit = '我习惯先检查测试，再说明结果';
  let repeated = learning.learnSkillCandidates([], habit, 'turn1', workspace);
  assert.equal(learning.reviewableSkillCandidates(repeated).length, 0);
  repeated = learning.learnSkillCandidates(repeated, habit, 'turn1', workspace);
  assert.equal(learning.reviewableSkillCandidates(repeated).length, 0);
  repeated = learning.learnSkillCandidates(repeated, habit, 'turn2', workspace);
  assert.equal(learning.reviewableSkillCandidates(repeated).length, 1);
  assert.equal(learning.learnSkillCandidates([], '```\n' + archivedRule + '\n```', 'tool', workspace).length, 0);
  assert.equal(learning.learnSkillCandidates([], archivedRule + ' password=synthetic-secret-value', 'secret', workspace).length, 0);
  const { availableSkillMetadata, readAvailableSkill } = await import('../api/skillRegistry');
  const { getAgentSettings } = await import('../api/agentSettings');
  const settings = { ...getAgentSettings(), userSkills: [{ ...draft, enabled: true }], autoDiscoverSkills: false };
  assert.ok(availableSkillMetadata(settings, [], workspace).some(skill => skill.name === draft.name));
  assert.ok(!availableSkillMetadata(settings, [], 'D:/synthetic/other').some(skill => skill.name === draft.name));
  assert.ok(!availableSkillMetadata(settings).some(skill => skill.name === draft.name));
  assert.equal(await readAvailableSkill(settings, draft.name, workspace), draft.instructions);
  await assert.rejects(readAvailableSkill(settings, draft.name, 'D:/synthetic/other'), /不存在/);
});

await test('规则读写失败、敏感信息、保护预算溢出和取消均阻止无记忆请求', async () => {
  await reset();
  const request = { text: archivedRule, workspacePath: workspace, project: true };
  await assert.rejects(recall.rememberExplicitRequest({ ...request, text: '记住：password=synthetic-secret-value' }), /未保存/);
  await assert.rejects(recall.rememberExplicitRequest({ ...request, signal: AbortSignal.abort() }), { name: 'AbortError' });
  failWrite = true;
  await assert.rejects(recall.rememberExplicitRequest(request), /未保存/);
  failWrite = false; failRead = true;
  await assert.rejects(recall.loadMemoryRecall(input), /读取失败/);
  failRead = false;
  for (let index = 0; index < 7; index++) {
    await project.saveProjectMemory(workspace, { ...project.newProjectMemory(), title: `固定${index}`, content: '规则'.repeat(990), pinned: true });
  }
  assert.throws(() => recall.prepareMemoryRecall(input), /未截断或发送/);
  assert.equal(user.listUserMemories().length, 0);
});
