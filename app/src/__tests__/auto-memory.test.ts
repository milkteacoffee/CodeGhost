import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

const {
  chatMessagesToSources,
  commitMemoryCandidates,
  defaultMemoryScope,
  describeCommitResult,
  extractMemoryCandidates,
  memoryCandidateKindLabel,
  memoryCapacityNote,
  memoryScopeLabel,
  uiMessagesToSources,
} = await import('../api/autoMemory');
const { listProjectMemories, saveProjectMemory, newProjectMemory, MAX_PROJECT_MEMORIES } = await import('../api/projectMemory');
const { listUserMemories, newUserMemory, saveUserMemory } = await import('../api/userMemory');

const workspace = 'D:\\Projects\\AutoMemory';

// ── 偏好类：只认明确的长期要求 ────────────────────────
const preference = extractMemoryCandidates(uiMessagesToSources([
  { role: 'user', content: '以后都用 pnpm，不要用 npm' },
  { role: 'user', content: '记住：提交信息一律用中文' },
  { role: 'user', content: '帮我看看这个函数为什么报错' },
]));
const prefTitles = preference.map(item => item.title);
assert(preference.some(item => item.kind === 'preference'), '长期偏好被识别为候选');
assert(prefTitles.some(title => title.includes('pnpm')), '“以后都用”的偏好进入候选');
assert(prefTitles.some(title => title.includes('提交信息')), '“记住：”的偏好进入候选');
assert(!prefTitles.some(title => title.includes('为什么报错')), '一次性的提问不会被当成偏好');
assert(preference.every(item => item.reason), '每条候选都说明提取依据，便于用户判断');

// ── 疑问句不该被当成偏好 ──────────────────────────────
const question = extractMemoryCandidates(uiMessagesToSources([
  { role: 'user', content: '要不要以后都用 pnpm？' },
]));
assert.equal(question.filter(item => item.kind === 'preference').length, 0, '疑问句不作为长期偏好记录');

// ── 环境类：命令不可用才是稳定的本机事实 ──────────────
const environment = extractMemoryCandidates(uiMessagesToSources([
  { role: 'tool', content: 'bash: line 3: dirname: command not found' },
  { role: 'tool', content: "'rg' 不是内部或外部命令，也不是可运行的程序" },
]));
assert(environment.some(item => item.kind === 'environment' && item.title.includes('rg')), '不存在的命令被记为本机环境事实');
assert(!environment.some(item => item.title.includes('dirname')), 'dirname 属于 shim 噪声，不污染记忆');

// ── 项目类：只从真实的工具返回里取命令 ────────────────
const projectSource = chatMessagesToSources([{
  role: 'assistant' as const,
  content: '',
  toolExchange: [{
    call: { id: '1', type: 'function' as const, name: 'discover_project_checks', arguments: {} },
    content: JSON.stringify({ checks: [{ cmd: 'npm', args: ['test'] }, { cmd: 'cargo', args: ['build', '--offline'] }], unavailable: [{ check: { cmd: 'go', args: ['test', './...'] }, reason: 'program_missing', requirement: 'go' }] }),
    isError: false,
  }],
}]);
const project = extractMemoryCandidates(projectSource);
assert(!project.some(item => item.title.includes('go test')), '缺失检查不得被记为已可用命令');
assert(project.some(item => item.kind === 'project' && item.title.includes('npm test')), '项目检查命令成为候选');
assert(project.some(item => item.kind === 'project' && item.title.includes('cargo build --offline')), '带参数的命令被完整记录');

// ── 无匹配时不硬凑候选 ────────────────────────────────
assert.deepEqual(extractMemoryCandidates([]), [], '空会话没有候选');
assert.deepEqual(
  extractMemoryCandidates(uiMessagesToSources([{ role: 'user', content: '你好' }])),
  [],
  '普通寒暄不产生候选',
);
assert.equal(extractMemoryCandidates(uiMessagesToSources([{ role: 'system', content: '以后都用 pnpm' }])).length, 0, '系统消息不参与抽取');

// ── 建议落库层级：按适用范围，不按重要程度 ────────────
assert.equal(defaultMemoryScope('preference'), 'user', '个人偏好跨项目成立');
assert.equal(defaultMemoryScope('environment'), 'user', '本机环境事实跨项目成立');
assert.equal(defaultMemoryScope('project'), 'workspace', '仓库约定只在当前仓库成立');
assert(preference.every(item => item.scope === 'user'), '抽取出的偏好候选自带跨项目层级');
assert(project.every(item => item.scope === 'workspace'), '抽取出的项目候选自带工作区层级');
assert.equal(memoryScopeLabel('user'), '跨项目');
assert.equal(memoryScopeLabel('workspace'), '本工作区');

// ── 写入：按候选层级分别落库 ──────────────────────────
// 本轮把「候选一律写进当前工作区」改成「按候选自身的 scope 路由」：
// 「我习惯用 pnpm」只写进某个仓库就等于没记住，必须跨项目生效。
const candidates = extractMemoryCandidates(uiMessagesToSources([{ role: 'user', content: '以后都用 pnpm，不要用 npm' }]));
assert.ok(candidates.length >= 1, '先拿到至少一条候选');
const first = await commitMemoryCandidates(workspace, candidates);
assert.equal(first.saved, candidates.length, '首次写入全部保存');
assert.equal(first.savedToUser, candidates.length, '个人偏好写入跨项目记忆');
assert.equal(first.savedToWorkspace, 0);
assert.equal(listUserMemories().length, candidates.length, '跨项目记忆落库');
assert.equal(listProjectMemories(workspace).length, 0, '个人偏好不再被写进单个仓库');

const second = await commitMemoryCandidates(workspace, candidates);
assert.equal(second.saved, 0, '重复候选不会二次写入');
assert.equal(second.skipped, candidates.length, '重复项计入跳过而不是报错');
assert.equal(listUserMemories().length, candidates.length, '重复写入没有让记忆膨胀');
const duplicateCandidates = [
  { id: 'duplicate-a', kind: 'preference' as const, scope: 'user' as const, title: '并发去重约定', content: 'first', reason: 'test' },
  { id: 'duplicate-b', kind: 'preference' as const, scope: 'user' as const, title: '并发去重约定', content: 'second', reason: 'test' },
];
const concurrentDuplicates = await Promise.all(duplicateCandidates.map(candidate => commitMemoryCandidates('', [candidate])));
assert.equal(concurrentDuplicates.reduce((total, result) => total + result.saved, 0), 1, '同标题并发候选至多新增一条');
assert.equal(concurrentDuplicates.reduce((total, result) => total + result.skipped, 0), 1, '另一条候选被确认为重复');

const projectCandidates = extractMemoryCandidates(projectSource);
const routed = await commitMemoryCandidates(workspace, projectCandidates);
assert.equal(routed.savedToWorkspace, projectCandidates.length, '项目事实写入工作区记忆');
assert.equal(routed.savedToUser, 0);
assert.equal(listProjectMemories(workspace).length, projectCandidates.length, '项目检查命令落库');

// 候选自身的 scope 可以被界面改写，提交时以它为准。
const overridden = { ...candidates[0], id: 'overridden', scope: 'workspace' as const };
const forced = await commitMemoryCandidates(workspace, [overridden]);
assert.equal(forced.savedToWorkspace, 1, '改写后的层级被采纳');
assert.equal(forced.savedToUser, 0);

// ── 容量与错误路径 ────────────────────────────────────
const noWorkspace = await commitMemoryCandidates('', projectCandidates);
assert.equal(noWorkspace.saved, 0, '没有工作区时项目事实不写入');
assert.ok(noWorkspace.error, '没有工作区时给出原因');
const userOnly = extractMemoryCandidates(uiMessagesToSources([{ role: 'user', content: '记住：回复用简体中文' }]));
const withoutWorkspace = await commitMemoryCandidates('', userOnly);
assert.equal(withoutWorkspace.saved, userOnly.length, '跨项目记忆不需要工作区');
assert.equal(withoutWorkspace.savedToUser, userOnly.length);
assert.equal(withoutWorkspace.error, undefined, '能保存就不该报错');
assert.ok(memoryCapacityNote(workspace).includes(`/${MAX_PROJECT_MEMORIES}`), '容量提示给出上限');
assert.ok(memoryCapacityNote(workspace).startsWith(`当前工作区已保存 ${listProjectMemories(workspace).length}/`), '容量提示反映当前条数');
assert.ok(memoryCapacityNote(undefined).includes('未选择工作区'), '未选工作区时提示明确');
assert.ok(memoryCapacityNote(undefined).includes('跨项目记忆'), '未选工作区时说明哪些记忆仍可保存');
assert.match(describeCommitResult(withoutWorkspace), /已保存 1 条（跨项目 1 条 · 本工作区 0 条）/);
assert.equal(describeCommitResult({ saved: 0, skipped: 0, failed: 0, retryIds: [], savedToUser: 0, savedToWorkspace: 0 }), '没有需要保存的候选');
assert.match(describeCommitResult({ saved: 0, skipped: 2, failed: 0, retryIds: [], savedToUser: 0, savedToWorkspace: 0, error: '已达上限' }), /跳过 2 条.*已达上限/);
const oversizedCandidate = { id: 'oversized', kind: 'preference' as const, scope: 'user' as const, title: '超长', content: 'x'.repeat(601), reason: 'test' };
const failedCommit = await commitMemoryCandidates('', [oversizedCandidate]);
assert.equal(failedCommit.failed, 1, '保存失败计数清楚');
assert.deepEqual(failedCommit.retryIds, ['oversized'], '失败候选保留供稍后重试');

// ── 标签可读 ──────────────────────────────────────────
assert.equal(memoryCandidateKindLabel('preference'), '用户偏好');
assert.equal(memoryCandidateKindLabel('environment'), '本机环境');
assert.equal(memoryCandidateKindLabel('project'), '项目事实');

// ── 记忆内容本身仍受既有边界约束 ──────────────────────
const savedUser = listUserMemories()[0];
assert.equal(savedUser.enabled, true, '自动保存的记忆默认启用');
assert.ok(savedUser.content.length <= 600, '自动记忆同样受单条长度上限约束');
const userTotal = listUserMemories().length;
const manualUser = await saveUserMemory({ ...newUserMemory(), title: '手工', content: '手工内容' }, null);
assert.equal(manualUser.ok, true);
assert.equal(listUserMemories().length, userTotal + 1, '自动与手动记忆共用同一存储');
const manualProject = await saveProjectMemory(workspace, { ...newProjectMemory(), title: '手工', content: '手工内容' }, null);
assert.equal(manualProject.ok, true);
assert.equal(listProjectMemories(workspace).length, projectCandidates.length + 1 + 1, '项目层同样自动与手动共用存储');

console.log('auto-memory.test: 全部通过');
