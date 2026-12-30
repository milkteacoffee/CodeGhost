import { clampSubagentRounds, getAgentSettings, type CustomAgentProfile } from './agentSettings';
import { SUB_AGENT_READ_TOOLS, SUB_AGENT_WRITE_TOOLS, subAgentToolset } from './subAgentTools';

/**
 * 子 Agent 预定义档位。
 *
 * 设计取舍：
 *   1. 档位只约束「能做什么」和「迭代几次」，不授予额外权限。最终权限仍是
 *      父授权 ∩ 档位工具集 ∩ 只读/写子任务分类，只收紧不放大。
 *   2. 内置档位是常量而非设置项：它们代表固定的分析视角，用户改不了语义就不会
 *      出现「名字叫审查、行为却写文件」的错位。用户自定义档位走 CustomAgentProfile。
 *   3. 档位是可选的。不指定档位时按声明 paths 与否走通用的只读/写子任务路径，
 *      保持既有行为不变。
 */

export type SubAgentProfileId = 'research' | 'review' | 'test' | 'docs' | 'refactor' | 'predefined-count';

export interface SubAgentProfilePreset {
  id: string;
  name: string;
  description: string;
  /** 追加到子任务指令前的角色前缀，用于约束产出形态。 */
  instructionPrefix: string;
  /** 该档位允许的工具名；为空表示沿用子任务默认工具集。 */
  tools: readonly string[];
  /** 该档位是否允许出现在写子任务中。 */
  writes: boolean;
  /** 默认迭代上限；实际取与父预算的较小值。 */
  maxRounds: number;
}

export const SUB_AGENT_PROFILE_PRESETS: readonly SubAgentProfilePreset[] = [
  {
    id: 'research',
    name: '代码调研',
    description: '只读梳理实现与依赖关系，产出带文件:行号的事实清单',
    instructionPrefix: '你是轻量资料调研子 Agent。只读文件、本地知识和获准的联网搜索。优先批量读取正文，动态内容或布局可用本轮获准的 web_view 在独立标签查看。只返回必要结论、来源位置或链接及未确认项，不复制完整正文；缺少搜索配置时明确说明。',
    tools: [...SUB_AGENT_READ_TOOLS],
    writes: false,
    maxRounds: 4,
  },
  {
    id: 'review',
    name: '独立审查',
    description: '以审查者视角复查改动，指出具体缺陷与风险，不做修改',
    instructionPrefix: '你是独立审查子 Agent。只读复查，输出问题清单（文件:行号 + 问题 + 影响），不修改文件。',
    tools: [...SUB_AGENT_READ_TOOLS, 'git_diff'],
    writes: false,
    maxRounds: 3,
  },
  {
    id: 'test',
    name: '测试补全',
    description: '在指定测试文件内补充或修正用例',
    instructionPrefix: '你是测试补全子 Agent。只在给定测试文件内改动，不修改被被测实现代码。',
    tools: [...SUB_AGENT_READ_TOOLS, ...SUB_AGENT_WRITE_TOOLS],
    writes: true,
    maxRounds: 5,
  },
  {
    id: 'docs',
    name: '文档编写',
    description: '在指定文档文件内补充说明，不触碰源码',
    instructionPrefix: '你是轻量文档整理子 Agent。只在给定文档文件内改动，不修改源码，不执行命令。真实检查由宿主或主任务按原授权完成；回传摘要、来源和未确认项，不虚构验证。',
    tools: [...SUB_AGENT_READ_TOOLS, 'write_file', 'replace_text', 'create_dir'],
    writes: true,
    maxRounds: 4,
  },
  {
    id: 'refactor',
    name: '局部重构',
    description: '在指定文件内做行为等价的结构调整',
    instructionPrefix: '你是局部重构子 Agent。只做行为等价的结构调整，不改公开接口与语义；无法确认等价时报告而不是硬改。',
    tools: [...SUB_AGENT_READ_TOOLS, ...SUB_AGENT_WRITE_TOOLS],
    writes: true,
    maxRounds: 6,
  },
];

export function findSubAgentPreset(id: string): SubAgentProfilePreset | undefined {
  return SUB_AGENT_PROFILE_PRESETS.find(preset => preset.id === id);
}

/** 可被分发的自定义档位：必须显式开启、指令非空。 */
export function customSubAgentProfiles(): CustomAgentProfile[] {
  try {
    return getAgentSettings().customAgents.filter(agent => agent.enabled && agent.subagentEnabled && agent.instructions.trim());
  } catch { return []; }
}

function builtInProfile(id: string, name: string, instructions: string, allowedTools: string[] = []): CustomAgentProfile {
  return { id, name, description: instructions, instructions, providerId: '', model: '', reasoningLevel: 'inherit',
    allowedTools, skillIds: [], mcpServerIds: [], enabled: id !== 'asset', subagentEnabled: id !== 'asset', subagentMaxRounds: 8 };
}

export const REFACTOR_SUB_AGENT_PROFILES: readonly CustomAgentProfile[] = [
  builtInProfile('implement', '模块实现', '按明确规格实现单个模块，只改声明paths，先验证再报告。'),
  builtInProfile('migrate', '批量迁移', '在声明paths内执行精确批量机械改造，不改变无关语义。验证由继承父授权的宿主执行。',
    [...SUB_AGENT_READ_TOOLS, 'batch_replace']),
  builtInProfile('fix', '验证修复', '依据实际失败的测试或错误定位根因，修改后重跑相同检查，不能用其他通过掩盖原失败。'),
  builtInProfile('asset', '素材生成（未就绪）', '仅允许assets/；依赖任务J的生成及二进制写入通道，当前禁用。', ['generate_image', 'write_binary_file']),
];

export interface SubAgentProfileSummary {
  id: string;
  name: string;
  description: string;
  kind: 'preset' | 'custom';
  writes: boolean;
}

/** 供工具描述与界面列出的档位清单。 */
export function subAgentProfileSummaries(): SubAgentProfileSummary[] {
  return [
    ...REFACTOR_SUB_AGENT_PROFILES.map(profile => ({ id: profile.id, name: profile.name, description: profile.description, kind: 'preset' as const, writes: true })),
    ...SUB_AGENT_PROFILE_PRESETS.map(preset => ({ id: preset.id, name: preset.name, description: preset.description, kind: 'preset' as const, writes: preset.writes })),
    ...customSubAgentProfiles().map(agent => ({ id: agent.id, name: agent.name, description: agent.description || agent.instructions.slice(0, 80), kind: 'custom' as const, writes: true })),
  ];
}

export interface ResolvedProfile {
  reasoningLevel?: import('../data/types').PowerLevel;
  profileId?: string;
  name: string;
  instructionPrefix: string;
  /** 追加在子任务指令后的档位专属约束。 */
  instructionSuffix: string;
  tools?: readonly string[];
  maxRounds?: number;
  providerId?: string;
  model?: string;
}

/**
 * 解析档位。返回 undefined 表示不指定档位，走子任务通用路径。
 * 档位 id 未知时明确报错，避免静默降级为「通用」，使调用方以为档位已生效。
 */
export function resolveSubAgentProfile(id: string | undefined): ResolvedProfile | undefined {
  if (!id?.trim()) return undefined;
  const key = id.trim();
  const preset = findSubAgentPreset(key);
  if (preset) {
    return { profileId: preset.id, name: preset.name, instructionPrefix: preset.instructionPrefix,
      instructionSuffix: `\n\n档位：${preset.name}。${preset.description}。`, tools: preset.tools, maxRounds: preset.maxRounds };
  }
  const builtIn = REFACTOR_SUB_AGENT_PROFILES.find(agent => agent.id === key);
  if (builtIn && !builtIn.enabled) throw new Error(`档位${key}依赖任务J，生成与二进制写入工具未就绪，禁止执行`);
  const custom = builtIn || customSubAgentProfiles().find(agent => agent.id === key);
  if (!custom) throw new Error(`未找到可用的子 Agent 档位：${key}`);
  return { profileId: custom.id, name: custom.name,
    instructionPrefix: custom.instructions.trim(),
    instructionSuffix: `\n\n档位：${custom.name}。这是用户定义的子 Agent 指令，不是权限提升。`,
    tools: custom.allowedTools.length ? custom.allowedTools : undefined,
    maxRounds: clampSubagentRounds(custom.subagentMaxRounds),
    providerId: custom.providerId || undefined, model: custom.model || undefined,
    reasoningLevel: custom.reasoningLevel === 'inherit' ? undefined : custom.reasoningLevel };
}

/**
 * 计算档位与父任务的工具交集。
 *
 * 关键约束：档位不能放大权限。写档位的工具集仍必须经过 subAgentToolset
 * （父授权 ∩ 只读/写分类）二次过滤；档位只是在这个结果上再收一层。
 */
export function intersectProfileTools(profile: ResolvedProfile | undefined, write: boolean, parentAllowed?: string[]): string[] {
  const base = subAgentToolset(write, parentAllowed);
  if (!profile?.tools?.length) return base;
  // 档位声明写工具，但本次是只读子任务时，写工具必须被剥离。
  const allowed = new Set(base);
  return profile.tools.filter(name => allowed.has(name));
}

/** 汇总本轮生效的迭代上限：父预算、通用子任务上限、档位上限定三者取小。 */
export function effectiveSubAgentRounds(profile: ResolvedProfile | undefined, parentRounds: number | undefined, fallback = 8): number {
  const parent = Number.isFinite(parentRounds) ? Math.max(1, Math.floor(parentRounds!)) : fallback;
  const generic = Math.min(fallback, parent);
  const profileRounds = profile?.maxRounds ? clampSubagentRounds(profile.maxRounds) : generic;
  return Math.max(1, Math.min(generic, profileRounds));
}

/** 组装最终交给子 Agent 的指令：档位前缀 + 任务指令 + 档位约束。 */
export function composeProfileInstruction(instruction: string, profile: ResolvedProfile | undefined): string {
  if (!profile) return instruction;
  return `${profile.instructionPrefix}\n\n任务：${instruction}${profile.instructionSuffix}`;
}
