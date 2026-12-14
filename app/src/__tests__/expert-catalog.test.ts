// 内置专家库
//
// 专家库最容易出的两类问题都不是「装不上」：
//   1. 审查类专家拿到了写权限，于是从「审查」变成「顺手改掉」——没人审查了；
//   2. 启用专家时顺手改了供应商或模型，用户不知情地换了计费通道。
// 所以这里重点验证工具白名单的不变量与「不预设供应商/模型」。
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

const {
  EXPERT_CATEGORY_LABELS,
  EXPERT_PACKAGES,
  expertCatalogInvariant,
  expertToAgentProfile,
  findExpertPackage,
  installExpertPackage,
  installedExpertIds,
  listExpertCatalog,
} = await import('../api/expertCatalog');
const { SUB_AGENT_READ_TOOLS, SUB_AGENT_WRITE_TOOLS } = await import('../api/subAgentTools');
const { newCustomAgent, SUBAGENT_MIN_ROUNDS, SUBAGENT_MAX_ROUNDS } = await import('../api/agentSettings');

// ── 一、目录完整性 ───────────────────────────────────────────────
assert(EXPERT_PACKAGES.length >= 8, '内置专家库要有实际可用的规模');
const ids = EXPERT_PACKAGES.map(expert => expert.id);
assert.equal(new Set(ids).size, ids.length, '专家 id 必须唯一');
for (const expert of EXPERT_PACKAGES) {
  assert(expert.name.trim(), `${expert.id} 缺少名称`);
  assert(expert.summary.trim(), `${expert.id} 缺少一句话说明`);
  assert(expert.whenToUse.trim(), `${expert.id} 必须写明适用场景，否则用户没法判断该不该选`);
  assert(expert.instructions.trim().length >= 80, `${expert.id} 的指令太短，起不到方法论作用`);
  assert(expert.instructions.includes('约束'), `${expert.id} 的指令必须写明约束`);
  assert(EXPERT_CATEGORY_LABELS[expert.category], `${expert.id} 的分类没有可读标签`);
  assert(expert.maxRounds >= SUBAGENT_MIN_ROUNDS && expert.maxRounds <= SUBAGENT_MAX_ROUNDS, `${expert.id} 的迭代上限越界`);
}

// ── 二、硬不变量：只读专家拿不到写工具 ───────────────────────────
for (const expert of EXPERT_PACKAGES) {
  assert.equal(expertCatalogInvariant(expert), undefined, `${expert.id} 违反专家库不变量`);
}
const readonlyExperts = EXPERT_PACKAGES.filter(expert => !expert.writes);
const writableExperts = EXPERT_PACKAGES.filter(expert => expert.writes);
assert(readonlyExperts.length >= 5, '审查与诊断类专家应当是只读的');
assert(writableExperts.length >= 3);
for (const expert of readonlyExperts) {
  assert(expert.tools.length > 0, `${expert.id} 是只读专家，必须给出显式工具白名单`);
  for (const tool of expert.tools) {
    assert(SUB_AGENT_READ_TOOLS.includes(tool as typeof SUB_AGENT_READ_TOOLS[number]), `${expert.id} 白名单里出现了非只读工具 ${tool}`);
  }
  for (const tool of SUB_AGENT_WRITE_TOOLS) {
    assert(!expert.tools.includes(tool), `${expert.id} 不得包含写工具 ${tool}`);
  }
  assert(!expert.tools.includes('exec_command'), `${expert.id} 不得包含命令执行工具`);
  assert.equal(expert.subagentEnabled, true, '只读专家可以安全地作为子 Agent 分发');
}
for (const expert of writableExperts) {
  assert.equal(expert.tools.length, 0, `${expert.id} 可写专家应继承全部工具（硬列白名单会挡住 exec_command）`);
  assert.equal(expert.subagentEnabled, false, '可写专家默认不进子 Agent 分发白名单，避免变成无人值守写任务');
}

// 不变量本身要能真的报错，否则它只是装饰。
assert.match(expertCatalogInvariant({ ...readonlyExperts[0], writes: false, tools: ['write_file'] })!, /非只读工具/);
assert.match(expertCatalogInvariant({ ...readonlyExperts[0], tools: [] })!, /必须给出显式工具白名单/);
assert.match(expertCatalogInvariant({ ...writableExperts[0], tools: ['read_file'] })!, /不应硬列工具白名单/);

// ── 三、目录查询 ─────────────────────────────────────────────────
assert.equal(listExpertCatalog().length, EXPERT_PACKAGES.length);
for (const category of Object.keys(EXPERT_CATEGORY_LABELS) as Array<keyof typeof EXPERT_CATEGORY_LABELS>) {
  const scoped = listExpertCatalog(category);
  assert(scoped.length > 0, `${category} 分类下没有专家，标签就是死配置`);
  assert(scoped.every(expert => expert.category === category));
}
assert.equal(findExpertPackage('security-review')?.name, '安全审查专家');
assert.equal(findExpertPackage('not-exist'), undefined);

// ── 四、物化成 Agent 配置 ────────────────────────────────────────
const security = findExpertPackage('security-review')!;
const profile = expertToAgentProfile(security);
assert.equal(profile.name, security.name);
assert.equal(profile.instructions, security.instructions);
assert.deepEqual(profile.allowedTools, [...security.tools]);
assert.equal(profile.subagentEnabled, security.subagentEnabled);
assert.equal(profile.subagentMaxRounds, security.maxRounds);
assert.equal(profile.expertId, security.id, '留下来源标记，用于「已启用」判断');
assert.equal(profile.enabled, true);
assert.equal(profile.reasoningLevel, 'inherit');
assert.equal(profile.providerId, '', '启用专家不得预设供应商');
assert.equal(profile.model, '', '启用专家不得预设模型，否则会悄悄换计费通道');
assert.deepEqual(profile.skillIds, []);
assert.deepEqual(profile.mcpServerIds, []);
assert.equal(expertToAgentProfile(security, { id: 'fixed-id' }).id, 'fixed-id', '允许调用方指定 id');
assert.notEqual(expertToAgentProfile(security).id, expertToAgentProfile(security).id, '每次物化都是独立配置，不共用 id');

// 物化后的配置本身也必须满足不变量（防止 instructions 与 tools 对不上）
for (const expert of EXPERT_PACKAGES) {
  const materialized = expertToAgentProfile(expert);
  assert.equal(materialized.expertId, expert.id);
  if (!expert.writes) {
    assert(materialized.allowedTools.length > 0);
    assert(materialized.allowedTools.every(tool => !SUB_AGENT_WRITE_TOOLS.includes(tool as typeof SUB_AGENT_WRITE_TOOLS[number])));
  }
}

// ── 五、一键启用的幂等与纯函数性 ─────────────────────────────────
const existing = [{ ...newCustomAgent(), id: 'mine', name: '我的 Agent' }];
const before = existing.map(agent => agent.id);

const first = installExpertPackage(existing, 'test-gap');
assert.equal(first.installed, true);
assert.equal(first.agents.length, 2, '在已有配置后追加，不覆盖');
assert.deepEqual(first.agents.map(agent => agent.id).slice(0, 1), before, '原有配置原样保留');
assert.deepEqual(existing.map(agent => agent.id), before, '纯函数：不修改传入的数组');

const second = installExpertPackage(first.agents, 'test-gap');
assert.equal(second.installed, false, '同一专家不重复创建');
assert.match(second.reason!, /已经启用过/);
assert.equal(second.agents.length, 2, '重复启用不会让列表膨胀');

const unknown = installExpertPackage(existing, 'not-exist');
assert.equal(unknown.installed, false);
assert.match(unknown.reason!, /未找到该专家/);
assert.deepEqual(unknown.agents.map(agent => agent.id), before, '未知 id 不产生任何改动');

// ── 六、已启用识别 ───────────────────────────────────────────────
assert.deepEqual(installedExpertIds(existing), []);
assert.deepEqual(installedExpertIds(first.agents), ['test-gap']);
const renamed = first.agents.map(agent => agent.expertId === 'test-gap' ? { ...agent, name: '改过名字' } : agent);
assert.deepEqual(installedExpertIds(renamed), ['test-gap'], '用户改名后仍能识别，不靠名字匹配');
const cleared = first.agents.map(agent => ({ ...agent, expertId: '   ' }));
assert.deepEqual(installedExpertIds(cleared), [], '空白标记不算已启用');

// 全部专家都可以被装进来，且互不冲突
let all = [...existing];
for (const expert of EXPERT_PACKAGES) {
  const result = installExpertPackage(all, expert.id);
  assert.equal(result.installed, true, `${expert.id} 应当可以启用`);
  all = result.agents;
}
assert.equal(all.length, existing.length + EXPERT_PACKAGES.length);
assert.equal(new Set(installedExpertIds(all)).size, EXPERT_PACKAGES.length);

console.log('内置专家库：目录完整性、只读工具不变量、物化不预设供应商/模型、启用幂等通过');
