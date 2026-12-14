// ══════════════════════════════════════════════════
// 中文文化增强（Locale Enhancement）
//
// 解决的不是「会不会说中文」——国外模型都会——而是几类具体错位：
// 术语直译、注释翻译腔、国内技术栈约定不熟、中英混排排版错误。
// 其中「全角引号写进代码」会直接导致编译失败，是优先级最高的一条。
//
// 形态是**追加一段系统提示**，不是微调也不是翻译中转：
//   · 微调需要训练，本地做不到；
//   · 翻译中转（英文思考→中文输出）会额外一次模型调用且丢细节；
//   · 追加提示零成本、可开关、可按供应商自动启用。
//
// 只对**需要的模型**启用：国产模型（DeepSeek/Qwen/Kimi/GLM 等）本身就在中文语境里，
// 追加这段只会浪费 token 且可能干扰，因此默认不注入。
//
// 设计边界（见任务 N 文档「不要做的事」）：
//   · 不做输出后处理的字符串替换——会破坏代码块与字符串字面量；
//   · 不联网拉取术语表/技术栈文档——数据内置在 localeGlossary.ts；
//   · 代码语法定界符必须用 ASCII（" ' ( ) , ; : /），字符串内容与注释可用中文。
// ══════════════════════════════════════════════════
import type { ChatMessage } from './chat';
import { localizeReasoningPrompt, type ReasoningLanguage } from './reasoningLanguage';
import { PROVIDERS } from '../data/providers';
import type { Provider } from '../data/types';
import {
  GLOSSARY,
  DOMESTIC_MODEL_HINTS,
  DOMESTIC_STACK_PACKS,
} from '../data/localeGlossary';

export type LocaleProfile = 'off' | 'standard' | 'strict';

export type DomesticStack =
  | 'wechat-miniprogram' | 'alipay-miniprogram' | 'wecom' | 'dingtalk'
  | 'harmony' | 'uniapp' | 'taro'
  | 'aliyun' | 'tencentcloud' | 'huaweicloud'
  | 'gitee' | 'domestic-mirrors';

export interface LocaleEnhancementConfig {
  /** Per-task preference independent of terminology and formatting. */
  reasoningLanguage?: ReasoningLanguage;
  /** 增强档位：关闭 / 标准 / 严格。 */
  profile: LocaleProfile;
  /** 自动判定：仅对海外/未知供应商启用，国产与能识别的国产中转模型不注入。用户可关闭自动改用强制全开。 */
  autoByProvider: boolean;
  /** 术语表增补与覆盖：key 为英文术语，value 为推荐中文。内置项可被覆盖，也能新增内置没有的词。 */
  glossaryOverrides: Record<string, string>;
  /** 启用的国内技术栈上下文包。 */
  stacks: DomesticStack[];
}

export interface LocaleEnhancementBuild {
  /** 是否产出了任何提示内容（profile=off 时为 false）。 */
  active: boolean;
  /** 拼装好的系统提示片段；为空表示不注入。 */
  prompt: string;
  /** 提示字符数。 */
  charCount: number;
  /** 粗粒度 token 估计（ceil(字符数/4)），与仓库既有估算口径一致。 */
  tokenEstimate: number;
  /** 因预算上限被明确省略的技术栈包（配置仍保留，不静默丢弃）。 */
  omittedStacks: DomesticStack[];
  /** 因预算上限被截掉的术语表条目数（配置仍保留）。 */
  truncatedGlossary: number;
}

// ── 常量与边界 ───────────────────────────────────────
const MAX_LOCALE_PROMPT_CHARS = 5000;
const GLOSSARY_MAX_CHARS = 3200;
const MAX_OVERRIDES = 256;
const MAX_STACKS = 12;
/** 预留给「省略说明」的字符，保证省略时仍能写出明确提示。 */
const NOTE_RESERVE = 140;

export const ALL_DOMESTIC_STACKS: readonly DomesticStack[] = [
  'wechat-miniprogram', 'alipay-miniprogram', 'wecom', 'dingtalk',
  'harmony', 'uniapp', 'taro',
  'aliyun', 'tencentcloud', 'huaweicloud',
  'gitee', 'domestic-mirrors',
];

/** 技术栈包的优先保留顺序：越靠前越优先，预算不足时从末尾省略。 */
const DOMESTIC_STACK_PRIORITY: readonly DomesticStack[] = [
  'wechat-miniprogram', 'alipay-miniprogram', 'harmony', 'uniapp', 'taro',
  'wecom', 'dingtalk', 'aliyun', 'tencentcloud', 'huaweicloud',
  'gitee', 'domestic-mirrors',
];

export const DEFAULT_LOCALE_ENHANCEMENT_CONFIG: LocaleEnhancementConfig = {
  profile: 'standard',
  autoByProvider: true,
  glossaryOverrides: {},
  stacks: [],
};

const LAYOUT_RULES = `代码与排版硬规则（违反会导致编译失败或格式错误）：
1. 代码块内一律半角：字符串引号必须是 " 或 '，禁止中文引号 “ ” ‘ ’。
2. 代码中的括号、逗号、分号、冒号必须半角 ( ) , ; :。
3. 中英混排时，中文与英文/数字之间加一个半角空格，如「使用 React 18 开发」；但代码标识符、文件路径、命令行内部不加空格。
4. 标点：正文用中文全角标点（，。；：），代码与命令行用半角。
5. 日期统一 YYYY-MM-DD。
6. 文件路径用正斜杠 /；Windows 路径在命令行示例里按需保留反斜杠。`;

const COMMENT_STYLE_STANDARD = `中文注释与文档：
- 注释说「为什么」而非「做了什么」；避免翻译腔（「被用来去」「进行一个…的操作」）。
- 写「缓存结果，避免重复请求」，不要写「这个函数被用来去进行缓存的操作」。`;

const COMMENT_STYLE_STRICT = `中文注释与文档（严格）：
- 注释说「为什么」而非「做了什么」；避免翻译腔（「被用来去」「这个的那个」「进行一个…的操作」）。
- 技术文档先给结论再给细节；能用表格的不用长段落。
- 不确定的地方明确写「未验证」，不用模糊表述掩盖；这一条与工程纪律一致。`;

// ── 规范化持久化配置输入（供 UI 接入） ───────────────
export function normalizeLocaleEnhancementConfig(input: unknown): LocaleEnhancementConfig {
  const src = (input && typeof input === 'object') ? (input as Record<string, unknown>) : {};
  const profile: LocaleProfile =
    src.profile === 'off' || src.profile === 'standard' || src.profile === 'strict'
      ? src.profile
      : DEFAULT_LOCALE_ENHANCEMENT_CONFIG.profile;
  const autoByProvider =
    typeof src.autoByProvider === 'boolean'
      ? src.autoByProvider
      : DEFAULT_LOCALE_ENHANCEMENT_CONFIG.autoByProvider;

  const stacksIn = Array.isArray(src.stacks) ? src.stacks : [];
  const seen = new Set<string>();
  const stacks: DomesticStack[] = [];
  for (const s of stacksIn) {
    if (typeof s !== 'string') continue;
    if (!ALL_DOMESTIC_STACKS.includes(s as DomesticStack)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    stacks.push(s as DomesticStack);
    if (stacks.length >= MAX_STACKS) break;
  }

  const rawOverrides =
    src.glossaryOverrides && typeof src.glossaryOverrides === 'object'
      ? (src.glossaryOverrides as Record<string, unknown>)
      : {};
  const glossaryOverrides: Record<string, string> = {};
  let overrideCount = 0;
  for (const [key, val] of Object.entries(rawOverrides)) {
    if (overrideCount >= MAX_OVERRIDES) break;
    if (typeof key !== 'string' || typeof val !== 'string') continue;
    if (key.trim().length === 0 || key.length > 120 || val.length > 200 || key.trim() === '__proto__'
      || Object.hasOwn(glossaryOverrides, key.trim())) continue;
    glossaryOverrides[key.trim()] = val;
    overrideCount += 1;
  }

  return { profile, autoByProvider, glossaryOverrides, stacks };
}

/**
 * 规范化 + 审计：在「丢弃非法/超长/越界项」之前，把每一项丢弃的原因显式列出来，
 * 供 UI 直接告知用户，**不能一边丢弃一边声称配置已保留**。
 * 调用方（设置页）应先用本函数检查，把 dropped* 展示给用户，再只持久化 config（已剔除非法项）。
 */
export interface LocaleOverrideDrop {
  key: string;
  reason: string;
}
export interface LocaleConfigAudit {
  config: LocaleEnhancementConfig;
  droppedOverrides: LocaleOverrideDrop[];
  droppedStacks: string[];
}

export function auditLocaleEnhancementConfig(input: unknown): LocaleConfigAudit {
  const src = (input && typeof input === 'object') ? (input as Record<string, unknown>) : {};
  const config = normalizeLocaleEnhancementConfig(input);

  const droppedStacks: string[] = [];
  const seenStack = new Set<string>();
  const stacksIn = Array.isArray(src.stacks) ? src.stacks : [];
  for (const s of stacksIn) {
    if (typeof s !== 'string') { droppedStacks.push(String(s)); continue; }
    if (!ALL_DOMESTIC_STACKS.includes(s as DomesticStack)) { droppedStacks.push(s); continue; }
    if (seenStack.has(s)) continue; // 重复项无害，静默去重，不告警
    seenStack.add(s);
  }

  const droppedOverrides: LocaleOverrideDrop[] = [];
  const rawOverrides =
    src.glossaryOverrides && typeof src.glossaryOverrides === 'object'
      ? (src.glossaryOverrides as Record<string, unknown>)
      : {};
  let count = 0;
  const acceptedKeys = new Set<string>();
  for (const [key, val] of Object.entries(rawOverrides)) {
    if (count >= MAX_OVERRIDES) {
      droppedOverrides.push({ key: String(key), reason: `超出上限 ${MAX_OVERRIDES} 条` });
      continue;
    }
    if (typeof key !== 'string' || typeof val !== 'string') {
      droppedOverrides.push({ key: String(key), reason: '键或值不是字符串' });
      continue;
    }
    const trimmed = key.trim();
    if (trimmed.length === 0 || trimmed === '__proto__') {
      droppedOverrides.push({ key, reason: trimmed ? '保留键名' : '空键' });
      continue;
    }
    if (key.length > 120) {
      droppedOverrides.push({ key: key.slice(0, 16) + '…', reason: `键超长（${key.length} > 120）` });
      continue;
    }
    if (val.length > 200) {
      droppedOverrides.push({ key, reason: `值超长（${val.length} > 200）` });
      continue;
    }
    if (acceptedKeys.has(trimmed)) {
      droppedOverrides.push({ key, reason: '重复键' });
      continue;
    }
    acceptedKeys.add(trimmed);
    count += 1;
  }

  return { config, droppedOverrides, droppedStacks };
}

// ── 供应商归属判定 ───────────────────────────────────
export type ProviderRegion = 'overseas' | 'domestic' | 'relay' | 'unknown';

export function providerRegion(providerId: string): ProviderRegion {
  // 直接查 PROVIDERS 数组：未知 id 必须返回 'unknown'，
  // 不能走 providerById 的「回退到 PROVIDERS[0]（海外）」默认，否则 unknown 会被误判为海外。
  const provider: Provider | undefined = PROVIDERS.find((item) => item.id === providerId);
  if (!provider) return 'unknown';
  switch (provider.grp) {
    case '海外官方':
      return 'overseas';
    case '中国官方':
      return 'domestic';
    case '聚合平台':
    case '自定义网关':
      return 'relay';
    default:
      return provider.type === 'relay' ? 'relay' : 'unknown';
  }
}

/** 按模型名判断是否为国产模型；命中返回 true。空串/无法识别返回 false（调用方据此默认增强）。 */
export function isDomesticModelName(model: string | undefined): boolean {
  const name = (model ?? '').toLowerCase();
  if (!name) return false;
  return DOMESTIC_MODEL_HINTS.some((hint) => name.includes(hint));
}

/**
 * 是否应当注入中文增强提示。
 * 规则（见任务 N6）：
 *   · profile=off → 否；
 *   · 关闭 autoByProvider → 用户强制全开，是；
 *   · 海外官方 → 是；中国官方 → 否；
 *   · 中转站（聚合/自定义网关）→ 看实际模型名：国产模型否，否则（含无法识别）默认是；
 *   · 未知供应商 → 默认是（多花 token 比出翻译腔好）。
 */
export function shouldEnhance(
  providerId: string,
  model: string | undefined,
  config: LocaleEnhancementConfig,
): boolean {
  const cfg = normalizeLocaleEnhancementConfig(config);
  if (cfg.profile === 'off') return false;
  if (!cfg.autoByProvider) return true;
  const region = providerRegion(providerId);
  switch (region) {
    case 'overseas':
      return true;
    case 'domestic':
      return false;
    case 'relay':
      return !isDomesticModelName(model);
    case 'unknown':
    default:
      return true;
  }
}

/** Candidate-local request projection shared by selection and sending; never modifies history. */
export function projectLocaleMessages(providerId: string, model: string, messages: ChatMessage[],
  config: LocaleEnhancementConfig): ChatMessage[] {
  const culture = shouldEnhance(providerId, model, config) ? buildLocaleEnhancement(config).prompt : '';
  const language = config.reasoningLanguage;
  if (!culture && !language) return messages;
  const systemIndex = messages.findIndex(message => message.role === 'system');
  const prompt = [culture, language && localizeReasoningPrompt('', language)].filter(Boolean).join('\n\n');
  if (systemIndex < 0) return [{ role: 'system', content: prompt }, ...messages];
  return messages.map((message, index) => index === systemIndex
    ? { ...message, content: typeof message.content === 'string'
      ? [language ? localizeReasoningPrompt(message.content, language) : message.content, culture].filter(Boolean).join('\n\n')
      : [...message.content, { type: 'text' as const, text: prompt }] } : message);
}

// ── 术语表渲染（有界） ───────────────────────────────
function renderGlossary(cfg: LocaleEnhancementConfig): { text: string; truncated: number } {
  const header = '术语对照（仅供措辞参考，不强制替换代码内容）：';
  const builtinLines: string[] = [];
  for (const [en, zh, note] of GLOSSARY) {
    const override = cfg.glossaryOverrides[en];
    const zhFinal = override ?? zh;
    builtinLines.push(note ? `- ${en} → ${zhFinal}（${note}）` : `- ${en} → ${zhFinal}`);
  }
  const addLines: string[] = [];
  for (const [en, zh] of Object.entries(cfg.glossaryOverrides)) {
    if (GLOSSARY.some(([e]) => e === en)) continue; // 覆盖项已并入 builtin
    addLines.push(`- ${en} → ${zh}`);
  }

  let truncated = 0;
  let keptAdds = addLines.slice();
  let text = `${header}\n${[...builtinLines, ...keptAdds].join('\n')}`;
  while (text.length > GLOSSARY_MAX_CHARS && keptAdds.length > 0) {
    keptAdds.pop();
    truncated += 1;
    text = `${header}\n${[...builtinLines, ...keptAdds].join('\n')}`;
  }
  let keptBuiltin = builtinLines.slice();
  while (text.length > GLOSSARY_MAX_CHARS && keptBuiltin.length > 0) {
    keptBuiltin.pop();
    truncated += 1;
    text = `${header}\n${[...keptBuiltin, ...keptAdds].join('\n')}`;
  }
  return { text, truncated };
}

// ── 估算工具（供 UI 显示成本） ───────────────────────
/** 字符数。 */
export function localeCharCount(text: string): number {
  return text.length;
}

/** 粗粒度 token 估计，与仓库既有口径一致：ceil(字符数/4)。 */
export function estimateLocaleTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ── 主拼装 ───────────────────────────────────────────
export function buildLocaleEnhancement(config: LocaleEnhancementConfig): LocaleEnhancementBuild {
  const cfg = normalizeLocaleEnhancementConfig(config);
  if (cfg.profile === 'off') {
    return { active: false, prompt: '', charCount: 0, tokenEstimate: 0, omittedStacks: [], truncatedGlossary: 0 };
  }

  const header = `中文语境增强（${cfg.profile}）：面向 Claude / GPT / Gemini 等国外模型，修正中文技术表达里几类具体错位。下文为建议性约束，不强制替换任何代码内容。`;
  const style = cfg.profile === 'strict' ? COMMENT_STYLE_STRICT : COMMENT_STYLE_STANDARD;
  const coreParts = [header, LAYOUT_RULES, style];

  const { text: glossaryText, truncated } = renderGlossary(cfg);

  let length = coreParts.reduce((n, p) => n + p.length + 1, 0) + glossaryText.length + 1;

  const ordered = DOMESTIC_STACK_PRIORITY.filter((s) => cfg.stacks.includes(s));
  const included: string[] = [];
  const omitted: DomesticStack[] = [];
  for (const stack of ordered) {
    const pack = DOMESTIC_STACK_PACKS[stack];
    if (!pack) continue;
    const projected = length + pack.length + 1 + NOTE_RESERVE;
    if (projected <= MAX_LOCALE_PROMPT_CHARS) {
      included.push(pack);
      length += pack.length + 1;
    } else {
      omitted.push(stack);
    }
  }

  const sections: string[] = [...coreParts, glossaryText, ...included];
  let prompt = sections.join('\n\n');

  if (omitted.length > 0) {
    const note = `\n（完整配置已保存；因本轮回填预算上限 ${MAX_LOCALE_PROMPT_CHARS} 字符，以下技术栈未注入本轮：${omitted.join('、')}）`;
    prompt += note;
    length += note.length;
  }
  if (truncated > 0) {
    const note = `\n（完整配置已保存；本轮回填受 ${MAX_LOCALE_PROMPT_CHARS} 字符预算限制，术语表省略了 ${truncated} 条增补）`;
    prompt += note;
    length += note.length;
  }

  // 最终硬上限保障：任何情况下都不超过上限，必要时末尾截断并明确标记。
  if (prompt.length > MAX_LOCALE_PROMPT_CHARS) {
    const tail = '\n…（因本轮回填预算上限已截断，完整配置已保存）';
    prompt = prompt.slice(0, MAX_LOCALE_PROMPT_CHARS - tail.length) + tail;
    length = prompt.length;
  }

  return {
    active: true,
    prompt,
    charCount: localeCharCount(prompt),
    tokenEstimate: estimateLocaleTokens(prompt),
    omittedStacks: omitted,
    truncatedGlossary: truncated,
  };
}
