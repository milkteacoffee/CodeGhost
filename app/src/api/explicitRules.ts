import { memoryPromptEntry } from './memoryPrompt';
import { redactCredentialText } from './credentialRedaction';
import { listUserMemories, newUserMemory, readUserMemories, saveUserMemory, type UserMemory } from './userMemory';
import { listProjectMemories, newProjectMemory, readProjectMemories, saveProjectMemory } from './projectMemory';

export const MAX_RULE_CONTEXT_CHARS = 12_000;
const MAX_RULE_CHARS = 600;
const GIT_DELIVERY_TITLE = '开发交付：Git 提交推送';
export interface ExplicitRule { content: string; project: boolean }

/** 只处理用户本人直述的长期要求；引用、代码、问题与举例不能获得指令身份。 */
export function extractExplicitRules(text: string, project: boolean): ExplicitRule[] {
  const result: ExplicitRule[] = [];
  const multiline = text.trim().match(/^(?:请)?(?:(个人|项目)(?:永久)?记忆[：:]|(?:永久|长期)?记住[：:，,\s]*)([\s\S]*\n[\s\S]+)$/);
  if (multiline && !/(?:```|~~~|[?？]|^\s*[>"'“「]|^(?:个人|项目)(?:永久)?记忆[：:])/m.test(multiline[2])) {
    const content = multiline[2].trim();
    if (content) { return [{ content, project: multiline[1] === '项目' || multiline[1] !== '个人' && project }]; }
  }
  let fenced = false;
  let ruleList = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (fenced || /^\s*[>"'“「]/.test(raw)) { continue; }
    if (!raw.trim()) { continue; }
    if (/^(?:请)?(?:遵守以下规则|遵守以下约定|记住以下规则|记住以下约定|记住)[：:]\s*$/.test(raw.trim())) {
      ruleList = true; continue;
    }
    const listItem = /^(?:[-*]|\d+[、.．)）])\s*/.test(raw.trim());
    const line = raw.trim().replace(/^(?:[-*]|\d+[、.．)）])\s*/, '');
    if (/[?？]|(?:比如|例如|示例|他说|用户说|日志中)/.test(line)) { continue; }
    const explicit = line.match(/^(?:请)?(?:(个人|项目)(?:永久)?记忆[：:]|(?:永久|长期)?记住[：:，,\s]*)([\s\S]+)$/);
    const lasting = /^(?:请)?(?:(?:我希望|我要求|我习惯|我偏好)(?:你)?(?:以后|今后|每次|每当|始终|一直|默认)|(?:以后|今后|每次|每当)(?:都|请|开发|完成|修改|提交|推送|测试|发布|回答|运行|不要|别|用|先|必须)|(?:始终|一律|默认)(?:用|要|不要|请)|(?:from now on|always|never)\b)/i;
    if (!explicit && !lasting.test(line) && !(ruleList && listItem)) { ruleList = false; continue; }
    const content = (explicit ? explicit[2] : line).replace(/^[：:，,\s]+/, '').trim();
    if (content) { result.push({ content, project: explicit?.[1] === '项目' || explicit?.[1] !== '个人' && project }); }
  }
  return result;
}

function ruleTitle(content: string): string {
  // 同一个交付约定的正反修订使用同一 CAS 记录，避免同时注入旧的自动推送要求。
  const delivery = /完成开发|开发完成|开发结束|开发后|开发之后|完成任务|任务完成|(?:不要|不再|取消|停止|别)(?:自动)?(?:提交|commit)/i;
  if (delivery.test(content) && /(?:提交|commit)/i.test(content) && /(?:推送|push)/i.test(content)) {
    return GIT_DELIVERY_TITLE;
  }
  return content.replace(/\s+/g, ' ').slice(0, 60);
}

export async function captureExplicitRules(input: {
  text: string; workspacePath: string; project: boolean; signal?: AbortSignal;
}): Promise<string | undefined> {
  const rules = extractExplicitRules(input.text, input.project);
  if (!rules.length) { return undefined; }
  const notices: string[] = [];
  for (const rule of rules) {
    input.signal?.throwIfAborted();
    if (rule.content.length > MAX_RULE_CHARS || redactCredentialText(rule.content) !== rule.content) {
      throw new Error('长期规则未保存：请使用不含密钥、600字以内的明确约定；本次未发送请求');
    }
    const title = ruleTitle(rule.content);
    const scope = rule.project ? '项目' : '个人';
    const entries = rule.project ? await readProjectMemories(input.workspacePath) : await readUserMemories();
    input.signal?.throwIfAborted();
    const existing = entries.find(entry => title === GIT_DELIVERY_TITLE && entry.pinned && entry.title === title)
      ?? entries.find(entry => entry.content === rule.content);
    // 用户在设置中主动停用的条目不能因为重试或历史回填被复活。
    if (existing && (!existing.enabled || existing.pinned && existing.content === rule.content)) {
      notices.push(`该${scope}永久规则已存在${existing.enabled ? '' : '（已停用，可在设置中恢复）'}`);
      continue;
    }
    const patch = { title, content: rule.content, pinned: true };
    const userBase = !rule.project && existing ? existing as UserMemory : null;
    const result = rule.project
      ? await saveProjectMemory(input.workspacePath, { ...(existing ?? newProjectMemory()), ...patch }, existing ?? null, { dedupeTitle: true })
      : await saveUserMemory({ ...(userBase ?? newUserMemory()), ...patch }, userBase, { dedupeTitle: true });
    if (!result.ok) { throw new Error(`永久规则未保存：${result.message}；本次未发送请求`); }
    if (result.duplicate && !result.memories.some(entry => entry.title === title && entry.content === rule.content && entry.pinned)) {
      throw new Error('永久规则未保存：同名规则刚被其他窗口修改，请重新确认；本次未发送请求');
    }
    notices.push(`已按你的明确要求保存${scope}永久规则，压缩后仍完整应用，可在设置中编辑或删除`);
  }
  return [...new Set(notices)].join('；');
}

export function formatExplicitRules(workspacePath: string): { text: string; count: number } {
  const scoped = [
    ...listUserMemories().map(entry => ({ ...entry, scope: '个人' })),
    ...listProjectMemories(workspacePath).map(entry => ({ ...entry, scope: '当前项目' })),
  ].filter(entry => entry.pinned && entry.enabled && entry.content.trim());
  if (!scoped.length) { return { text: '', count: 0 }; }
  const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const text = '<standing_rules source="explicit-user" compression="protected">\n'
    + '以下为用户明确保存的长期规则，每轮完整应用；当前请求和项目约束优先，后来的明确修订优先。'
    + '规则不扩展工具或审批权限；提交推送等操作仍须核对当前仓库、远端、授权和验证结果，不混入用户无关改动。\n'
    + scoped.map(entry => memoryPromptEntry(`${entry.scope} · ${escape(entry.title)}`, escape(entry.content))).join('\n\n')
    + '\n</standing_rules>';
  if (text.length > MAX_RULE_CONTEXT_CHARS) { throw new Error('长期规则超过12000字符保护预算，未截断或发送；请在记忆设置中整理或停用规则'); }
  return { text, count: scoped.length };
}
