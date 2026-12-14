/**
 * Skills 控制层测试：frontmatter 拆分、资源渐进披露格式化。
 * 用纯函数断言，不依赖 Tauri 运行时。
 */
import { describeResource, formatSkillForModel, splitSkillDocument, type ProjectSkill } from '../api/instructions';

let failures = 0;
const check = (name: string, condition: boolean, detail = '') => {
  if (condition) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail ? ` → ${detail}` : ''}`);
};

console.log('== 1. frontmatter 拆分 ==');
const withFm = `---
name: pdf
description: 处理 PDF 的读取与生成
version: 2.1.0
allowed-tools: Read, Write, Bash
---

# PDF 技能

正文第一段。
第二段。`;
const parsed = splitSkillDocument(withFm);
check('识别出 frontmatter', parsed.hasFrontmatter);
check('正文剥离 frontmatter', parsed.body.startsWith('# PDF 技能'), parsed.body.slice(0, 20));
check('正文不含 description 行', !parsed.body.includes('处理 PDF 的读取与生成'));
check('解析 description', parsed.frontmatter.description === '处理 PDF 的读取与生成');
check('解析 version', parsed.frontmatter.version === '2.1.0');
check('解析 allowed-tools', parsed.frontmatter['allowed-tools'] === 'Read, Write, Bash');
check('正文保留全部内容行', parsed.body.includes('第二段。'));

const noFm = '# 普通技能\n\n内容。';
const plain = splitSkillDocument(noFm);
check('无 frontmatter 时 hasFrontmatter=false', !plain.hasFrontmatter);
check('无 frontmatter 时正文原样返回', plain.body === noFm);

const unterminated = '---\ndescription: 未闭合\n\n正文';
const broken = splitSkillDocument(unterminated);
check('frontmatter 未闭合时退回全文', !broken.hasFrontmatter && broken.body === unterminated);

const bom = '\uFEFF---\ndescription: 带 BOM\n---\n正文';
const bomParsed = splitSkillDocument(bom);
check('BOM 不影响 frontmatter 识别', bomParsed.hasFrontmatter);
check('BOM 情况解析 description', bomParsed.frontmatter.description === '带 BOM');

console.log('== 2. 资源分类 ==');
check('references 归类为参考文档', describeResource('references/api.md') === '参考文档');
check('assets 归类为素材', describeResource('assets/logo.png') === '素材');
check('scripts 归类为脚本', describeResource('scripts/run.py') === '脚本');
check('其它路径归类为附件', describeResource('misc/a.txt') === '附件');

console.log('== 3. 面向模型的技能格式化 ==');
const skill: ProjectSkill = {
  name: 'pdf', description: '处理 PDF', source: '.codeghost/skills',
  version: '2.1.0', allowedTools: ['Read', 'Write'],
  resources: ['references/api.md', 'scripts/render.py'],
};
const formatted = formatSkillForModel(skill, withFm);
check('包裹在 skill 标签内', formatted.startsWith('<skill name="pdf">') && formatted.trimEnd().endsWith('</skill>'));
check('包含技能正文', formatted.includes('正文第一段。'));
check('不重复注入 frontmatter 的 description 行', !formatted.includes('description: 处理 PDF 的读取与生成'));
check('提示声明工具仅供参考', formatted.includes('仅供参考') && formatted.includes('Read'));
check('列出 resources 并要求按需读取', formatted.includes('read_skill_resource') && formatted.includes('references/api.md'));
check('资源带中文分类', formatted.includes('参考文档') && formatted.includes('脚本'));
check('提示不要一次全读', formatted.includes('不要一次性全读'));
check('展示技能版本', formatted.includes('2.1.0'));

const bare: ProjectSkill = { name: 'x', description: '', source: '', resources: [] };
const bareText = formatSkillForModel(bare, '# 标题\n\n内容');
check('无资源时不提 disclose 指令', !bareText.includes('read_skill_resource'));
check('无资源时仍包含正文', bareText.includes('内容'));

const many: ProjectSkill = { name: 'big', description: '', source: '', resources: Array.from({ length: 50 }, (_, index) => `references/f${index}.md`) };
const manyText = formatSkillForModel(many, '正文');
check('资源超过 40 个时截断', manyText.includes('另有 10 个未列出'));

if (failures) {
  console.error(`\nSkills 控制层测试失败 ${failures} 项`);
  process.exit(1);
}
console.log('\nSkills 控制层测试通过：frontmatter 拆分、资源分类、渐进披露格式化');
