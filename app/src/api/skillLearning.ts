import { extractExplicitRules } from './explicitRules';
import { redactCredentialText } from './credentialRedaction';
import { projectMemoryWorkspaceKey } from './projectMemory';
import { parseAgentSettings, newUserSkill, type UserSkill } from './agentSettings';
import { profileStorageScope } from './profileStorage';

export interface LearnedSkillCandidate {
  id: string;
  name: string;
  description: string;
  instructions: string;
  sourceText: string;
  sources: string[];
  explicit: boolean;
  workspaceKey?: string;
}
const MAX_SKILL_CANDIDATES = 6;
const MAX_SOURCE_CHARS = 600;
const MAX_SKILL_SOURCES = 8;
const SETTINGS_KEY = 'codeghost.agent-settings.v1';
const MAX_SAVE_RETRIES = 4;

/** 本地归纳明确流程与重复习惯；不调用模型、不执行流程、不修改可用 Skills。 */
export function learnSkillCandidates(previous: LearnedSkillCandidate[], text: string, source: string,
  workspacePath: string): LearnedSkillCandidate[] {
  const result = previous.slice(0, MAX_SKILL_CANDIDATES);
  const explicit = new Set(extractExplicitRules(text, Boolean(workspacePath)).map(rule => rule.content));
  let fenced = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    const line = raw.trim().replace(/^(?:[-*]|\d+[、.．)）])\s*/, '');
    if (fenced || !line || line.length > MAX_SOURCE_CHARS || /^[>"'“「]/.test(line)
      || /[?？]|比如|例如|示例|他说|用户说/.test(line) || redactCredentialText(line) !== line) { continue; }
    const explicitRule = extractExplicitRules(line, Boolean(workspacePath))[0];
    const content = explicitRule?.content ?? line;
    const delivery = /(?:提交|commit)/i.test(content) && /(?:推送|push)/i.test(content);
    const habit = /^(?:我习惯|我偏好|我更喜欢|先|每次|以后|今后)/.test(content);
    const steps = content.split(/[，,；;、]|然后|接着|再/).map(step => step.trim()).filter(Boolean);
    if (!delivery && !(habit && steps.length >= 2)) { continue; }
    const name = delivery ? 'development-delivery' : 'learned-workflow-' + stableHash(content);
    const scope = workspacePath && explicitRule?.project !== false ? projectMemoryWorkspaceKey(workspacePath) : undefined;
    const id = name + ':' + (scope ?? 'user');
    const observation = source + ':' + stableHash(content);
    const index = result.findIndex(item => item.id === id);
    const old = result[index];
    if (old?.sources.includes(observation)) { continue; }
    const title = delivery ? '开发完成后的验证与交付' : '对话中重复使用的工作流程';
    const candidate: LearnedSkillCandidate = {
      id, name, description: `${title}；在相同范围处理类似任务时使用`, sourceText: content,
      sources: [...(old?.sources ?? []), observation].slice(-MAX_SKILL_SOURCES),
      explicit: Boolean(old?.explicit || explicit.has(content)), ...(scope ? { workspaceKey: scope } : {}),
      instructions: `# ${title}\n\n## 适用范围\n${scope ? '仅限生成此草稿的工作区' : '用户个人流程'}。`
        + '匹配任务时读取，当前用户要求、项目规则和最新的长期约定优先。\n\n'
        + `## 用户原始要求\n${content.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}\n\n`
        + '## 执行流程\n'
        + (delivery ? '1. 核对本次任务的改动与已有项目约定，执行相关验证并如实记录结果。\n'
          + '2. 根据用户最新要求判断是否需要提交和推送；明确禁止时停止相应操作。\n'
          + '3. 需要提交时核对仓库和远端，只暂存本次任务文件，不混入用户无关改动。\n'
          + '4. 按当前授权普通提交、推送；不强推、不绕过审批。验证失败或授权不足时报告阻塞。\n'
          + '5. 报告实际提交、推送与验证结果，不把待执行写成已完成。'
          : steps.map((step, position) => `${position + 1}. ${step}`).join('\n'))
        + '\n\n## 权限与来源\n由用户对话在本地生成的待审阅草稿；不授予新的工具、网络、提交或发布权限。'
        + '保留现有审批、预算和停止条件；未验证的习惯不能作为项目事实或完成证据。\n',
    };
    if (index >= 0) { result[index] = candidate; }
    else if (result.length < MAX_SKILL_CANDIDATES) { result.push(candidate); }
  }
  return result;
}

function stableHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) { hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193); }
  return (hash >>> 0).toString(16);
}

export function reviewableSkillCandidates(candidates: LearnedSkillCandidate[]): LearnedSkillCandidate[] {
  return candidates.filter(candidate => candidate.explicit || candidate.sources.length >= 2);
}

/** 由用户点击保存草稿；默认停用，保留工作区绑定，复用现有 Skills 管理/导出入口。 */
export function skillFromCandidate(candidate: LearnedSkillCandidate): UserSkill {
  return { ...newUserSkill(), name: candidate.name, description: candidate.description,
    instructions: candidate.instructions, enabled: false,
    ...(candidate.workspaceKey ? { workspaceKey: candidate.workspaceKey } : {}) };
}

/** 绑定开始保存时的画像并复用 CAS，保留其他窗口已提交的技能，切换后拒绝迟到写入。 */
export async function saveLearnedSkillDraft(candidate: LearnedSkillCandidate): Promise<{ duplicate: boolean }> {
  const scope = profileStorageScope(SETTINGS_KEY);
  for (let attempt = 0; attempt < MAX_SAVE_RETRIES; attempt++) {
    const raw = await scope.read();
    if (raw !== null) {
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || value.userSkills !== undefined && !Array.isArray(value.userSkills)) {
        throw new Error('Skills 设置格式无效，原数据保留');
      }
    }
    const current = parseAgentSettings(raw);
    if (current.userSkills.some(skill => skill.name === candidate.name && skill.workspaceKey === candidate.workspaceKey)) {
      return { duplicate: true };
    }
    const settings = { ...current, userSkills: [...current.userSkills, skillFromCandidate(candidate)] };
    const saved = await scope.exchange(raw, JSON.stringify(settings));
    if (saved.swapped) {
      window.dispatchEvent(new CustomEvent('codeghost:agent-settings', { detail: settings }));
      return { duplicate: false };
    }
  }
  throw new Error('Skills 设置正被其他窗口修改，草稿未保存，请重试');
}
