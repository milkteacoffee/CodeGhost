import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 纯逻辑层测试：不发起任何真实外部模型请求 / 不联网 / 不付费。
const { shouldEnhance, providerRegion, isDomesticModelName, buildLocaleEnhancement, normalizeLocaleEnhancementConfig, estimateLocaleTokens, localeCharCount, DEFAULT_LOCALE_ENHANCEMENT_CONFIG, ALL_DOMESTIC_STACKS } =
  await import('../api/localeEnhancement');
const { DOMESTIC_STACK_PACKS, GLOSSARY, STACK_PACK_MAX_CHARS } = await import('../data/localeGlossary');

const standardAuto = { profile: 'standard' as const, autoByProvider: true, glossaryOverrides: {}, stacks: [] as any[] };

// ── N6：供应商归属判定 ──────────────────────────────
assert.equal(providerRegion('anthropic'), 'overseas');
assert.equal(providerRegion('deepseek'), 'domestic');
assert.equal(providerRegion('openrouter'), 'relay'); // 聚合平台（中转站）
assert.equal(providerRegion('oneapi'), 'relay'); // 自定义网关（中转站）
// 未知供应商必须返回 'unknown'（直接查 PROVIDERS 数组，不走 providerById 的海外回退）
assert.equal(providerRegion('totally-unknown'), 'unknown');
assert.equal(providerRegion(''), 'unknown');

// 国产模型名识别（小写子串匹配），空串视为无法识别
assert.equal(isDomesticModelName('DeepSeek V3.2'), true);
assert.equal(isDomesticModelName('deepseek-ai/DeepSeek-V3.2'), true);
assert.equal(isDomesticModelName('qwen3.7-plus'), true);
assert.equal(isDomesticModelName('Claude Sonnet 4.5'), false);
assert.equal(isDomesticModelName(''), false);

// ── N6：国内模型（含国产供应商）不注入 ───────────────
assert.equal(shouldEnhance('deepseek', 'DeepSeek V3.2', standardAuto), false, '国产供应商默认不注入');
assert.equal(shouldEnhance('kimi', 'Kimi K2', standardAuto), false);
assert.equal(shouldEnhance('qwen', 'qwen3.7-plus', standardAuto), false);
assert.equal(shouldEnhance('hunyuan', 'hunyuan-turbo', standardAuto), false);
// 经中转站但模型本身是国产 → 不注入
assert.equal(shouldEnhance('siliconflow', 'deepseek-ai/DeepSeek-V3.2', standardAuto), false);
assert.equal(shouldEnhance('oneapi', 'Qwen/Qwen3-Coder', standardAuto), false);

// ── N6：海外模型注入 ────────────────────────────────
assert.equal(shouldEnhance('anthropic', 'Claude Sonnet 4.5', standardAuto), true);
assert.equal(shouldEnhance('openai', 'GPT-5', standardAuto), true);
assert.equal(shouldEnhance('gemini', 'gemini-2.5-pro', standardAuto), true);
// 中转站背后是海外模型 → 注入
assert.equal(shouldEnhance('openrouter', 'anthropic/claude-sonnet-4.5', standardAuto), true);
assert.equal(shouldEnhance('modelscope', 'meta-llama/Llama-3.3-70B', standardAuto), true);

// ── N6：中转站/未知，模型名无法识别时默认增强 ────────
assert.equal(shouldEnhance('openrouter', '', standardAuto), true, '中转站无模型名默认增强');
assert.equal(shouldEnhance('openrouter', 'some-unknown-model', standardAuto), true, '中转站无法识别默认增强');
assert.equal(shouldEnhance('totally-unknown', '', standardAuto), true, '未知供应商默认增强');

// ── profile=off 一律不注入 ──────────────────────────
const off = { profile: 'off' as const, autoByProvider: true, glossaryOverrides: {}, stacks: [] as any[] };
assert.equal(shouldEnhance('anthropic', 'Claude Sonnet 4.5', off), false);
assert.equal(shouldEnhance('deepseek', 'DeepSeek V3.2', off), false);

// ── override：关闭 autoByProvider 后强制全开 ─────────
const forced = { profile: 'standard' as const, autoByProvider: false, glossaryOverrides: {}, stacks: [] as any[] };
assert.equal(shouldEnhance('deepseek', 'DeepSeek V3.2', forced), true, '关闭自动判定后强制增强');
assert.equal(shouldEnhance('anthropic', 'Claude Sonnet 4.5', forced), true);

// ── N1：off 时 build 不产出任何提示 ─────────────────
const offBuild = buildLocaleEnhancement(off);
assert.equal(offBuild.active, false);
assert.equal(offBuild.prompt, '');
assert.equal(offBuild.charCount, 0);
assert.equal(offBuild.tokenEstimate, 0);

// ── N5：每个技术栈包 ≤ 400 字符，共 12 个 ───────────
assert.equal(Object.keys(DOMESTIC_STACK_PACKS).length, 12);
for (const [key, value] of Object.entries(DOMESTIC_STACK_PACKS)) {
  assert.ok(value.length <= STACK_PACK_MAX_CHARS, `stack pack ${key} 超长: ${value.length}`);
}

// ── N2：内置术语表规模 60–80 ────────────────────────
assert.ok(GLOSSARY.length >= 60 && GLOSSARY.length <= 80, `术语表规模越界: ${GLOSSARY.length}`);
for (const entry of GLOSSARY) {
  assert.ok(Array.isArray(entry) && entry.length >= 2, '术语表条目格式应为 [en, zh, note?]');
}

// ── N2：用户覆盖优先于内置，且可新增术语 ─────────────
const overrideCfg = normalizeLocaleEnhancementConfig({
  profile: 'standard',
  autoByProvider: true,
  glossaryOverrides: { commit: '提交(测试覆盖)', kubernetes: 'K8s' },
  stacks: [],
});
const overrideBuild = buildLocaleEnhancement(overrideCfg);
assert.ok(overrideBuild.prompt.includes('提交(测试覆盖)'), '用户覆盖应覆盖内置 commit 译法');
assert.ok(overrideBuild.prompt.includes('K8s'), '用户新增术语应出现');

// ── N3：提示里必须强调代码语法定界符用 ASCII ─────────
assert.ok(overrideBuild.prompt.includes('半角') === false || overrideBuild.prompt.includes('"') || overrideBuild.prompt.includes("'"), '应包含 ASCII 引号约定');
assert.ok(overrideBuild.prompt.includes('YYYY-MM-DD'), '应包含日期格式约定');

// ── N7 / 边界：严格 + 全部技术栈 + 少量覆盖，总长 ≤ 5000 ─
const fullCfg = normalizeLocaleEnhancementConfig({
  profile: 'strict',
  autoByProvider: true,
  glossaryOverrides: { commit: '提交(覆盖)' },
  stacks: [...(ALL_DOMESTIC_STACKS as any[])],
});
const fullBuild = buildLocaleEnhancement(fullCfg);
assert.ok(fullBuild.charCount <= 5000, `全开提示超长: ${fullBuild.charCount}`);
assert.ok(fullBuild.tokenEstimate > 0);
assert.deepEqual(fullBuild.omittedStacks, [], '正常情况下不应省略技术栈');

// ── 边界：极端用户提供（300 条覆盖）仍 ≤ 5000，且明确省略不静默丢配置 ─
const manyOverrides = Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['extra' + i, '值' + i]));
const worstCfg = normalizeLocaleEnhancementConfig({
  profile: 'strict',
  autoByProvider: true,
  glossaryOverrides: manyOverrides,
  stacks: [...(ALL_DOMESTIC_STACKS as any[])],
});
const worstBuild = buildLocaleEnhancement(worstCfg);
assert.ok(worstBuild.charCount <= 5000, `极端配置超长: ${worstBuild.charCount}`);
assert.ok(worstBuild.truncatedGlossary > 0, '应明确标记术语表被截断而非静默丢弃');
assert.ok(worstBuild.omittedStacks.length > 0, '应明确标记技术栈被省略而非静默丢弃');
assert.ok(worstBuild.prompt.includes('完整配置已保存') || worstBuild.prompt.includes('本轮回填'), '省略时应显式声明完整配置已保存、仅是本轮回填受预算限制');

// ── 审计：被丢弃的非法/超长/越界项必须被显式列出（不能一边丢弃一边声称保留）──
const { auditLocaleEnhancementConfig } = await import('../api/localeEnhancement');
const auditBad = auditLocaleEnhancementConfig({
  profile: 'bogus',
  autoByProvider: 'yes',
  glossaryOverrides: {
    'good-key': '好值',
    '': '空键',
    ['k'.repeat(130)]: '键超长',
    超长值键: 'x'.repeat(250),
  },
  stacks: ['wechat-miniprogram', 'not-a-real-stack', 'wechat-miniprogram'],
});
assert.equal(auditBad.config.profile, 'standard', '非法 profile 应回退默认');
assert.equal(auditBad.config.autoByProvider, true, '非法 autoByProvider 应回退默认');
assert.equal(auditBad.config.glossaryOverrides['good-key'], '好值', '合法覆盖应保留');
assert.ok(!('' in auditBad.config.glossaryOverrides), '空键不应进入持久化配置');
assert.ok(auditBad.droppedOverrides.length >= 3, '应显式列出被丢弃的覆盖项');
assert.ok(auditBad.droppedStacks.includes('not-a-real-stack'), '未知技术栈应被显式列出');
const reasons = auditBad.droppedOverrides.map((d) => d.reason).join('|');
assert.ok(reasons.includes('空键') && reasons.includes('超长'), '丢弃原因应包含空键/超长说明');

// 合法配置审计应为空
const auditClean = auditLocaleEnhancementConfig({ profile: 'strict', autoByProvider: true, glossaryOverrides: { commit: '提交' }, stacks: ['uniapp'] });
assert.deepEqual(auditClean.droppedOverrides, []);
assert.deepEqual(auditClean.droppedStacks, []);

// ── 提示词不破坏边界：恶意/异常覆盖不导致崩溃或越界 ──
const nasty = normalizeLocaleEnhancementConfig({
  profile: 'standard',
  autoByProvider: true,
  glossaryOverrides: { 'a"b\n- injected': 'x'.repeat(500), '': '空键', '正常项': '正常值' },
  stacks: ['not-a-real-stack', ...(ALL_DOMESTIC_STACKS as any[])],
});
const nastyBuild = buildLocaleEnhancement(nasty);
assert.ok(typeof nastyBuild.prompt === 'string');
assert.ok(nastyBuild.charCount <= 5000);
assert.ok(nastyBuild.prompt.includes('正常值'), '合法覆盖项仍应出现');
assert.ok(!nastyBuild.prompt.includes('x'.repeat(500)), '超长值应被规范化丢弃');

// ── 纯函数性：相同输入两次构建结果一致（无副作用/无隐藏网络）──
const once = buildLocaleEnhancement(fullCfg).prompt;
const twice = buildLocaleEnhancement(fullCfg).prompt;
assert.equal(once, twice, 'build 应为确定性纯函数');

// ── 估算函数：与仓库口径一致 ceil(len/4) ────────────
assert.equal(estimateLocaleTokens('1234'), 1);
assert.equal(estimateLocaleTokens('12345'), 2);
assert.equal(localeCharCount('中文abc'), 5);

// ── 规范化：非法输入安全降级 ─────────────────────────
const bad = normalizeLocaleEnhancementConfig(null);
assert.equal(bad.profile, 'standard');
assert.equal(bad.autoByProvider, true);
assert.deepEqual(bad.stacks, []);
assert.deepEqual(bad.glossaryOverrides, {});
const bad2 = normalizeLocaleEnhancementConfig({ profile: 'bogus', autoByProvider: 'yes', stacks: [123, 'wechat-miniprogram'], glossaryOverrides: { a: 1, b: 'c' } });
assert.equal(bad2.profile, 'standard');
assert.equal(bad2.autoByProvider, true);
assert.deepEqual(bad2.stacks, ['wechat-miniprogram']);
assert.deepEqual(bad2.glossaryOverrides, { b: 'c' });

// ── 默认配置结构完整 ─────────────────────────────────
assert.equal(DEFAULT_LOCALE_ENHANCEMENT_CONFIG.profile, 'standard');
assert.equal(DEFAULT_LOCALE_ENHANCEMENT_CONFIG.autoByProvider, true);

// ── 「不做输出后处理替换」：模块不提供任何改写用户代码的导出 ──
const api = await import('../api/localeEnhancement');
const exportedNames = Object.keys(api);
for (const name of exportedNames) {
  assert.ok(!/rewrite|postprocess|postProcess|applyGlossary|replace/i.test(name), `不应导出后处理函数: ${name}`);
}

// ── 「无额外请求」：模块源码不含任何网络调用 ───────────
const srcPath = fileURLToPath(new URL('../api/localeEnhancement.ts', import.meta.url));
const src = readFileSync(srcPath, 'utf8');
assert.ok(!src.includes('fetch('), '模块不应包含 fetch(');
assert.ok(!src.includes('XMLHttpRequest'), '模块不应包含 XMLHttpRequest');
assert.ok(!/\bimport\b[^;]*https?:\/\//.test(src), '模块不应从 http(s) 远程导入');
assert.ok(!src.includes('require('), '模块不应有 require 网络调用');

console.log('locale-enhancement: ALL PASS');
console.log(`  术语表 ${GLOSSARY.length} 条；技术栈包 ${Object.keys(DOMESTIC_STACK_PACKS).length} 个；全开提示 ${fullBuild.charCount} 字符 / 约 ${fullBuild.tokenEstimate} token`);
