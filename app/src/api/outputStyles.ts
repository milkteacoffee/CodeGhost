// ══════════════════════════════════════════════════
// 输出风格（Output Styles）
//
// 竞品（Claude Code / Codex）把「怎么表达」与「做什么任务」分开：
// 任务由用户消息与工具决定，表达风格由独立配置控制，而不是每次在对话里重复叮嘱。
// 本模块只做风格的定义与拼装，不参与工具执行与状态机。
//
// 设计原则：
// 1. 风格只约束表达，不改能力边界。风格不能放宽计划模式的只读约束、
//    审批要求或工具白名单——它拼在工具约定之前，因此后者始终压过它。
// 2. 内置风格不可删除、不可改名，只能选用：避免用户把「默认」改造成
//    与名字不符的东西后无法复原。
// 3. 自定义风格的用户文本是不可信输入，只能作为描述性约束拼入，
//    绝不参与系统提示的结构性拼接（不注入工具名、不覆盖已有段落）。
// ══════════════════════════════════════════════════

export interface OutputStyle {
  id: string;
  name: string;
  description: string;
  /** 拼进系统提示的风格约束。为空表示不追加任何风格要求（默认风格）。 */
  prompt: string;
  /** 内置风格只读：不可编辑、不可删除。 */
  builtin?: boolean;
}

export const DEFAULT_OUTPUT_STYLE_ID = 'default';

export const BUILTIN_OUTPUT_STYLES: OutputStyle[] = [
  {
    id: 'default',
    name: '默认',
    description: '按任务需要平衡说明与结论，改动前后给出必要上下文。',
    prompt: '',
    builtin: true,
  },
  {
    id: 'concise',
    name: '极简',
    description: '只给结论、改动清单与验证结果，去掉铺垫和复述。',
    prompt: `输出风格【极简】：只给结论与证据，去掉一切铺垫。
- 用最少的文字说明「改了什么、为什么改、怎么验证的」，不复述用户的问题，不列举你考虑过但没采用的方案。
- 优先使用清单或表格；单个文件的改动一句话说清，不做逐行讲解。
- 不写「好的」「我来帮你」这类开场白，不写总结性的收尾客套。
- 遇到多步骤任务，只报告已完成的步骤与阻塞项，不预告后续步骤。
- 不影响工作流：该调用的工具照常调用，该做的验证照常做，只是表达更短。`,
    builtin: true,
  },
  {
    id: 'explanatory',
    name: '讲解',
    description: '解释设计取舍与原理，适合阅读陌生代码或学习实现。',
    prompt: `输出风格【讲解】：在给出改动的同时解释为什么。
- 说明每个关键改动解决的问题、可选的替代做法，以及为什么选这个。
- 涉及陌生代码或不常见写法时，简要说明其工作原理，再给出修改。
- 可以适度展开背景，但不要把讲解变成教程：与当前任务无关的基础知识一律跳过。
- 仍然保持事实准确：不确定的行为要先验证再解释，不得用推测冒充结论。`,
    builtin: true,
  },
  {
    id: 'review',
    name: '审查优先',
    description: '先列风险、边界与验证证据，再给结论，适合改动关键路径。',
    prompt: `输出风格【审查优先】：先证据、后结论，主动暴露风险。
- 先说明你实际执行了哪些检查及其真实输出，再给出判断；未验证的事情明确标注为未验证。
- 主动列出改动影响到的边界条件、失败路径和回归风险，即使没有被问到。
- 发现与任务无关但确实存在的问题时单独列出，不擅自顺手修改。
- 结论必须能追溯到具体文件、行号或命令输出；禁止用「应该没问题」这类无法验证的表述。`,
    builtin: true,
  },
];

export function isBuiltinOutputStyle(id: string): boolean {
  return BUILTIN_OUTPUT_STYLES.some(style => style.id === id);
}

/** 按 ID 查找风格，找不到时回退到默认风格——风格缺失不应让整个 Agent 运行失败。 */
export function findOutputStyle(id: string | undefined, custom: OutputStyle[] = []): OutputStyle {
  if (id) {
    const builtin = BUILTIN_OUTPUT_STYLES.find(style => style.id === id);
    if (builtin) return builtin;
    const own = custom.find(style => style.id === id);
    if (own) return { ...own, builtin: false };
  }
  return BUILTIN_OUTPUT_STYLES[0];
}

/**
 * 把风格约束拼进系统提示。
 *
 * 拼装顺序刻意放在「思考强度」之后、「工具约定」之前：
 * 风格不能覆盖工具约定与项目指令，后者才是硬约束。
 */
export function withOutputStyle(prompt: string, style: OutputStyle | undefined): string {
  const body = style?.prompt?.trim();
  if (!body) return prompt;
  return `${prompt}\n\n${body}`;
}

/** 规范化用户自定义风格：保证 id/name 非空且唯一，剔除与内置同名的条目。 */
export function normalizeOutputStyles(value: unknown): OutputStyle[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: OutputStyle[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const source = item as Record<string, unknown>;
    const id = typeof source.id === 'string' ? source.id.trim() : '';
    const name = typeof source.name === 'string' ? source.name.trim() : '';
    if (!id || !name || isBuiltinOutputStyle(id) || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name,
      description: typeof source.description === 'string' ? source.description : '',
      prompt: typeof source.prompt === 'string' ? source.prompt : '',
      builtin: false,
    });
  }
  return result;
}

/** 新建一条自定义风格的默认骨架。 */
export function newOutputStyle(): OutputStyle {
  return {
    id: `style-${Date.now().toString(36)}`,
    name: '我的风格',
    description: '',
    prompt: '输出风格【我的风格】：\n- ',
    builtin: false,
  };
}
