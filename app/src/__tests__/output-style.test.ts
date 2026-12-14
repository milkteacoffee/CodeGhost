import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
// 设置保存会广播变更事件；测试环境没有 DOM，用最小事件目标替代。
(globalThis as any).window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

const {
  BUILTIN_OUTPUT_STYLES,
  DEFAULT_OUTPUT_STYLE_ID,
  findOutputStyle,
  isBuiltinOutputStyle,
  newOutputStyle,
  normalizeOutputStyles,
  withOutputStyle,
} = await import('../api/outputStyles');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');

// ── 内置风格 ──────────────────────────────────────────
assert.equal(BUILTIN_OUTPUT_STYLES[0].id, DEFAULT_OUTPUT_STYLE_ID, '第一项必须是默认风格');
assert.equal(BUILTIN_OUTPUT_STYLES[0].prompt, '', '默认风格不追加任何约束，避免无意义膨胀提示词');
for (const style of BUILTIN_OUTPUT_STYLES) {
  assert(style.name && style.description, `内置风格 ${style.id} 必须有名称与说明`);
  assert(style.builtin === true, `内置风格 ${style.id} 必须标记为只读`);
}

// ── 查找与回退 ────────────────────────────────────────
assert.equal(findOutputStyle('concise').id, 'concise', '按 ID 命中内置风格');
assert.equal(findOutputStyle(undefined).id, DEFAULT_OUTPUT_STYLE_ID, '缺失 ID 回退默认风格');
assert.equal(findOutputStyle('not-exist').id, DEFAULT_OUTPUT_STYLE_ID, '失效 ID 回退默认风格而不是抛错');
assert.equal(findOutputStyle('').id, DEFAULT_OUTPUT_STYLE_ID, '空 ID 回退默认风格');

const mine = { ...newOutputStyle(), id: 'team', name: '团队风格', prompt: '输出风格【团队风格】：先结论后步骤。' };
assert.equal(findOutputStyle('team', [mine]).id, 'team', '自定义风格按 ID 命中');
assert.equal(findOutputStyle('team', [mine]).builtin, false, '自定义风格不带内置标记');
assert.equal(findOutputStyle('team', [mine]).prompt, mine.prompt, '自定义风格的正文被完整保留');

// ── 拼装 ──────────────────────────────────────────────
const base = '你是 CodeGhost。';
assert.equal(withOutputStyle(base, BUILTIN_OUTPUT_STYLES[0]), base, '默认风格不改动提示词');
assert.equal(withOutputStyle(base, undefined), base, '无风格不改动提示词');
const styled = withOutputStyle(base, findOutputStyle('concise'));
assert(styled.startsWith(base), '风格拼在原文之后，不覆盖系统角色描述');
assert(styled.includes('输出风格【极简】'), '生效风格的实际约束进入提示词');
assert(styled.length > base.length, '非空风格一定会追加内容');

// ── 自定义风格规范化 ──────────────────────────────────
assert.deepEqual(normalizeOutputStyles(undefined), [], '非数组输入返回空');
assert.deepEqual(normalizeOutputStyles('x'), [], '字符串输入返回空');
assert.equal(normalizeOutputStyles([{ id: '', name: '无名', prompt: 'x' }]).length, 0, '无 ID 的风格被丢弃');
assert.equal(normalizeOutputStyles([{ id: 'a', name: '', prompt: 'x' }]).length, 0, '无名称的风格被丢弃');
assert.equal(normalizeOutputStyles([{ id: 'concise', name: '冒名', prompt: 'x' }]).length, 0, '不能冒用内置风格 ID');
assert.equal(normalizeOutputStyles([{ id: 'a', name: 'A', prompt: 'x' }, { id: 'a', name: '重复', prompt: 'y' }]).length, 1, '重复 ID 只保留第一条');
assert.equal(normalizeOutputStyles([{ id: 'a', name: 'A' }])[0].prompt, '', '缺失正文补空串而不是 undefined');
assert.ok(isBuiltinOutputStyle('review') && !isBuiltinOutputStyle('team'), '内置判定只认内置 ID');

// ── 设置持久化往返 ────────────────────────────────────
saveAgentSettings({ ...getAgentSettings(), outputStyleId: 'review', customOutputStyles: [mine] });
const reloaded = getAgentSettings();
assert.equal(reloaded.outputStyleId, 'review', '选中的输出风格被持久化');
assert.equal(reloaded.customOutputStyles.length, 1, '自定义风格被持久化');
assert.equal(reloaded.customOutputStyles[0].id, 'team');

storage.set('codeghost.agent-settings.v1', JSON.stringify({ outputStyleId: 42, customOutputStyles: 'bad' }));
const repaired = getAgentSettings();
assert.equal(repaired.outputStyleId, DEFAULT_OUTPUT_STYLE_ID, '损坏的风格 ID 回退默认而不是崩溃');
assert.deepEqual(repaired.customOutputStyles, [], '损坏的自定义风格被清空而不是抛错');

// ── 风格只约束表达：不得放宽执行约束 ──────────────────
const { appendProjectInstructions } = await import('../api/agentPrompts');
const withRuntime = appendProjectInstructions(styled);
assert(withRuntime.includes('输出风格【极简】'), '风格保留在提示词中');
assert(withRuntime.includes('CodeGhost 本地工具约定'), '工具约定仍然存在');
assert(withRuntime.indexOf('CodeGhost 本地工具约定') > withRuntime.indexOf('输出风格【极简】'),
  '工具约定拼在风格之后，硬约束永远压过风格');

console.log('output-style.test: 全部通过');
