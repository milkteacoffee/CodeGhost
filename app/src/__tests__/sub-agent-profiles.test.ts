// 覆盖子 Agent 档位：预定义清单、解析、工具交集、迭代上限与指令组装。
// 核心安全约束是「档位只能收紧权限」，必须有断言锁住。
import assert from 'node:assert/strict';

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
} as unknown as Storage;
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} as unknown as Window & typeof globalThis;

const {
  SUB_AGENT_PROFILE_PRESETS, REFACTOR_SUB_AGENT_PROFILES, findSubAgentPreset, resolveSubAgentProfile,
  intersectProfileTools, effectiveSubAgentRounds, composeProfileInstruction, subAgentProfileSummaries,
} = await import('../api/subAgentProfiles');

// ── 预定义档位 ───────────────────────────────────────────────────
assert.ok(SUB_AGENT_PROFILE_PRESETS.length >= 5, '至少提供五个预定义档位');
const ids = SUB_AGENT_PROFILE_PRESETS.map(preset => preset.id);
assert.deepEqual(new Set(ids).size, ids.length, '档位 id 不重复');
for (const preset of SUB_AGENT_PROFILE_PRESETS) {
  assert.ok(preset.name.trim(), `${preset.id} 必须有名称`);
  assert.ok(preset.description.trim(), `${preset.id} 必须有说明`);
  assert.ok(preset.instructionPrefix.trim(), `${preset.id} 必须有角色前缀`);
  assert.ok(preset.tools.length > 0, `${preset.id} 必须声明工具集`);
  assert.ok(preset.maxRounds >= 1 && preset.maxRounds <= 8, `${preset.id} 迭代上限在合法区间`);
}
assert.ok(ids.includes('research') && ids.includes('review'), '含调研与审查档位');
assert.ok(ids.includes('test') && ids.includes('docs') && ids.includes('refactor'), '含测试/文档/重构档位');

// 只读档位不得声明写工具，这是防止"名叫审查、实为写盘"的关键。
const writeTools = new Set(['write_file', 'replace_text', 'delete_file', 'create_dir']);
for (const preset of SUB_AGENT_PROFILE_PRESETS.filter(item => !item.writes)) {
  const leaked = preset.tools.filter(tool => writeTools.has(tool));
  assert.deepEqual(leaked, [], `${preset.id} 是只读档位，不得包含写工具`);
}
// 写档位必须同时包含读与写工具，否则无法完成改动。
for (const preset of SUB_AGENT_PROFILE_PRESETS.filter(item => item.writes)) {
  assert.ok(preset.tools.some(tool => writeTools.has(tool)), `${preset.id} 是写档位，必须包含写工具`);
  assert.ok(preset.tools.includes('read_file'), `${preset.id} 写档位仍需读能力`);
}

assert.equal(findSubAgentPreset('research')?.id, 'research', '按 id 查到档位');
assert.equal(findSubAgentPreset('nope'), undefined, '未知 id 返回 undefined');

// ── resolveSubAgentProfile ───────────────────────────────────────
assert.equal(resolveSubAgentProfile(undefined), undefined, '未指定档位返回 undefined');
assert.equal(resolveSubAgentProfile(''), undefined, '空档位返回 undefined');
assert.equal(resolveSubAgentProfile('   '), undefined, '纯空白档位返回 undefined');

const resolved = resolveSubAgentProfile('review');
assert.equal(resolved?.profileId, 'review', '解析出档位 id');
assert.equal(resolved?.name, '独立审查', '解析出档位名称');
assert.ok(resolved!.instructionSuffix.includes('独立审查'), '约束里带档位名，便于模型对齐');
assert.equal(resolved?.maxRounds, 3, '带出档位迭代上限');

assert.throws(() => resolveSubAgentProfile('does-not-exist'), /未找到可用的子 Agent 档位/, '未知档位明确报错，不静默降级');
assert.throws(() => resolveSubAgentProfile('../etc/passwd'), /未找到/, '路径式档位 id 同样被拒绝');

// ── intersectProfileTools ────────────────────────────────────────
const writeIntersect = intersectProfileTools(resolveSubAgentProfile('test'), true);
assert.ok(writeIntersect.includes('write_file'), '写子任务 + 写档位保留写工具');
assert.ok(writeIntersect.includes('read_file'), '保留读工具');

// 核心约束：写档位用于只读子任务时，写工具必须被剥离。
const readIntersect = intersectProfileTools(resolveSubAgentProfile('test'), false);
assert.ok(!readIntersect.some(tool => writeTools.has(tool)), '只读子任务下写档位的写工具被剥离');
assert.ok(readIntersect.includes('read_file'), '只读子任务仍保留读工具');

// 父授权收窄时，档位不能把工具要回来。
const narrowed = intersectProfileTools(resolveSubAgentProfile('test'), true, ['read_file', 'write_file']);
assert.deepEqual(new Set(narrowed), new Set(['read_file', 'write_file']), '档位取父授权交集，不放大权限');
assert.ok(!narrowed.includes('delete_file'), '父未授权的写工具不会因档位而恢复');

// 父授权完全不含档位工具时，结果为空，由调用方报错。
assert.deepEqual(intersectProfileTools(resolveSubAgentProfile('review'), false, ['exec_command']), [], '无交集时返回空');

// 无档位时退化为通用子任务工具集。
const generic = intersectProfileTools(undefined, false);
assert.ok(generic.includes('read_file'), '无档位仍给通用只读工具');
assert.ok(!generic.some(tool => writeTools.has(tool)), '无档位的只读子任务不含写工具');

// ── effectiveSubAgentRounds ──────────────────────────────────────
assert.equal(effectiveSubAgentRounds(undefined, 40), 8, '无档位时用通用子任务上限 8');
assert.equal(effectiveSubAgentRounds(resolveSubAgentProfile('review'), 40), 3, '档位上限生效');
assert.equal(effectiveSubAgentRounds(resolveSubAgentProfile('refactor'), 4), 4, '父预算更小时取父预算');
assert.equal(effectiveSubAgentRounds(resolveSubAgentProfile('refactor'), 2), 2, '父预算最小者胜出');
assert.equal(effectiveSubAgentRounds(undefined, undefined), 8, '父预算缺失时用兜底值');
assert.equal(effectiveSubAgentRounds(undefined, 0), 1, '非法父预算被钳到下限 1');
assert.equal(effectiveSubAgentRounds(undefined, -5), 1, '负父预算被钳到 1');
assert.equal(effectiveSubAgentRounds(resolveSubAgentProfile('test'), 100), 5, '档位上限阻止父预算放大');

// ── composeProfileInstruction ────────────────────────────────────
const composed = composeProfileInstruction('检查错误处理', resolveSubAgentProfile('review'));
assert.ok(composed.startsWith('你是独立审查子 Agent'), '档位前缀在最前');
assert.ok(composed.includes('任务：检查错误处理'), '原始指令被保留');
assert.ok(composed.indexOf('任务：') > composed.indexOf('你是独立审查'), '前缀顺序正确：角色在前、任务在后');
assert.ok(composed.includes('档位：独立审查'), '尾部带档位约束');
assert.equal(composeProfileInstruction('原样返回', undefined), '原样返回', '无档位时指令不被改写');

// ── 自定义档位 ───────────────────────────────────────────────────
const { saveAgentSettings, getAgentSettings, newCustomAgent } = await import('../api/agentSettings');
const custom = newCustomAgent();
custom.id = 'my-auditor';
custom.name = '安全审计';
custom.instructions = '只审计敏感信息流，不修改代码。';
custom.subagentEnabled = true;
custom.subagentMaxRounds = 6;
custom.allowedTools = ['read_file', 'search_content'];
saveAgentSettings({ ...getAgentSettings(), customAgents: [custom] });

const customResolved = resolveSubAgentProfile('my-auditor');
assert.equal(customResolved?.profileId, 'my-auditor', '自定义档位可解析');
assert.equal(customResolved?.name, '安全审计', '自定义档位名称生效');
assert.equal(customResolved?.maxRounds, 6, '自定义档位迭代上限生效');
assert.ok(customResolved!.instructionPrefix.includes('只审计敏感信息流'), '自定义指令作为前缀');

const customTools = intersectProfileTools(customResolved, false);
assert.deepEqual(new Set(customTools), new Set(['read_file', 'search_content']), '自定义档位工具经过父授权过滤');

// 未开启 subagentEnabled 的档位不可用于分发。
const disabled = newCustomAgent();
disabled.id = 'hidden';
disabled.name = '未开启';
disabled.instructions = '不应出现。';
disabled.subagentEnabled = false;
saveAgentSettings({ ...getAgentSettings(), customAgents: [disabled] });
assert.throws(() => resolveSubAgentProfile('hidden'), /未找到可用的子 Agent 档位/, '未开启分发的自定义档位不可解析');

// 指令为空的自定义档位同样不可用。
const blank = newCustomAgent();
blank.id = 'blank';
blank.name = '空指令';
blank.instructions = '   ';
blank.subagentEnabled = true;
saveAgentSettings({ ...getAgentSettings(), customAgents: [blank] });
assert.throws(() => resolveSubAgentProfile('blank'), /未找到/, '指令为空的自定义档位不可解析');

// ── subAgentProfileSummaries ─────────────────────────────────────
saveAgentSettings({ ...getAgentSettings(), customAgents: [custom] });
const summaries = subAgentProfileSummaries();
assert.equal(summaries.filter(item => item.kind === 'preset').length, SUB_AGENT_PROFILE_PRESETS.length + REFACTOR_SUB_AGENT_PROFILES.length, '预设档位全部列出');
for (const id of ['implement', 'migrate', 'fix']) assert.ok(resolveSubAgentProfile(id));
assert.throws(() => resolveSubAgentProfile('asset'), /任务J/);
const migration = intersectProfileTools(resolveSubAgentProfile('migrate'), true);
assert.ok(migration.includes('batch_replace'));
assert.ok(!migration.includes('write_file') && !migration.includes('exec_command'));
assert.deepEqual(intersectProfileTools(resolveSubAgentProfile('implement'), true, ['read_file']), ['read_file']);
assert.ok(summaries.some(item => item.id === 'my-auditor' && item.kind === 'custom'), '可分发自定义档位被列出');
assert.ok(!summaries.some(item => item.id === 'hidden'), '未开启的自定义档位不列出');

console.log('sub-agent-profiles 全部断言通过');
