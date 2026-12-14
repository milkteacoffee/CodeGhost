import './interaction-performance.browser';
import { learnSkillCandidates } from '../api/skillLearning';
import { rememberExplicitRequest, loadMemoryRecall } from '../api/memoryRecall';
import { readProjectMemories } from '../api/projectMemory';
import { getAgentSettings } from '../api/agentSettings';
import { flushPersistentKv } from '../api/persistentKv';

const report = { status: 'running', checks: [] as string[], errors: [] as string[],
  scope: '真实React/Shell/Chrome；合成会话与原生KV，无用户数据或真实Provider请求' };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const wait = async (condition: () => unknown, message: string) => {
  const deadline = performance.now() + 10000;
  while (!condition()) { if (performance.now() > deadline) { throw new Error(message); } await delay(30); }
  await delay(60);
};
const assert = (condition: unknown, message: string) => { if (!condition) { throw new Error(message); } };
const find = <T extends HTMLElement>(selector: string, text = '') => {
  const found = [...document.querySelectorAll<T>(selector)].find(item => item.textContent?.includes(text));
  if (!found) { throw new Error('缺少界面元素：' + selector + ' ' + text); } return found;
};
async function run() {
  await wait(() => window.__interaction?.read().sessionId === 'interaction-session-0', '合成Shell未载入');
  const workspacePath = 'D:/fixture/interaction-project';
  const text = '我希望每次完成开发之后记得提交推送';
  await rememberExplicitRequest({ text, workspacePath, project: true });
  const candidates = learnSkillCandidates([], text, 'first-turn', workspacePath);
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: { skillCandidates: candidates } } });
  window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'agent' } });
  await wait(() => document.querySelector('[aria-label="从对话学习 Skills"]'), '设置没有学习入口');
  find<HTMLElement>('.agent-settings-group > summary', '技能 Skills').click();
  await wait(() => find<HTMLElement>('[aria-label="从对话学习 Skills"]').getBoundingClientRect().height > 0, 'Skills 分组未展开');
  const candidate = find<HTMLDetailsElement>('[aria-label="从对话学习 Skills"] details');
  assert(!candidate.open, 'Skill 草稿应默认收起');
  find<HTMLElement>('[aria-label="从对话学习 Skills"] summary').click();
  assert(candidate.open && candidate.textContent?.includes(text), '草稿未展示来源与流程');
  find<HTMLButtonElement>('[aria-label="从对话学习 Skills"] button', '保存为停用').click();
  await wait(() => document.querySelector('[aria-label="从对话学习 Skills"] [role="status"]')?.textContent?.includes('已保存'), 'Skill 草稿未保存');
  const draft = getAgentSettings().userSkills.find(skill => skill.name === 'development-delivery');
  assert(draft && !draft.enabled && draft.workspaceKey, '草稿意外启用或丢失项目绑定');
  report.checks.push('明确流程自动提供收起的Skill预览；保存为停用草稿并保留项目绑定');
  find<HTMLButtonElement>('[aria-label="从对话学习 Skills"] button', '保存为停用').click();
  await wait(() => document.querySelector('[aria-label="从对话学习 Skills"] [role="status"]')?.textContent?.includes('已存在'), '没有阻止重复保存');
  assert(getAgentSettings().userSkills.filter(skill => skill.name === 'development-delivery').length === 1, '重复添加Skill');
  report.checks.push('重复保存不会覆盖既有技能');
  const group = find<HTMLDetailsElement>('.agent-settings-group', '长期记忆');
  if (!group.open) { group.querySelector<HTMLElement>('summary')!.click(); }
  const rule = (await readProjectMemories(workspacePath))[0];
  const card = [...document.querySelectorAll<HTMLElement>('.custom-skill-card')].find(item =>
    item.querySelector<HTMLInputElement>('[aria-label="项目记忆标题"]')?.value === rule.title);
  assert(card, '长期规则缺少管理入口');
  const pinned = card!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert(pinned?.checked, '新记住的规则没有固定标记');
  const textarea = card!.querySelector<HTMLTextAreaElement>('[aria-label="项目记忆内容"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '以后不要自动提交推送');
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(() => [...card!.querySelectorAll('button')].some(button => button.textContent === '保存记忆'), '修改没有创建草稿');
  [...card!.querySelectorAll('button')].find(button => button.textContent === '保存记忆')!.click();
  await wait(() => ![...card!.querySelectorAll('button')].some(button => button.textContent === '保存记忆'), '规则未保存');
  const recalled = await loadMemoryRecall({ workspacePath, sessionId: 'interaction-session-0', query: '继续' });
  assert(recalled.snapshot.rules === 1 && recalled.protectedInstructions.includes('不要自动提交推送'), '规则修订没有进入实际召回');
  assert(!recalled.protectedInstructions.includes(text), '召回仍携带已替换的旧规则');
  report.checks.push('长期规则可编辑保存；泛化续做完整召回最新修订');
  await flushPersistentKv();
  assert(!window.__interactionBackend.calls.includes('plugin:http|fetch'), '错误地发起了外部模型请求');
}
run().then(() => { report.status = 'passed'; }).catch(cause => {
  report.status = 'failed'; report.errors.push(String(cause?.stack || cause));
}).finally(() => { (window as any).__skillLearningReport = report; });
