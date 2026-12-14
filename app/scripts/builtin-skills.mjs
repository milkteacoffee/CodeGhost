import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cleanText = value => value.replace(/\r\n/g, '\n').trimEnd() + '\n';

export function builtinSkillSources() {
  return readdirSync(resolve(app, 'skills'), { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name)).map(entry => {
    if (!entry.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name) || entry.name.length > 64) throw new Error('内置Skill目录名称无效');
    const directory = resolve(app, 'skills', entry.name);
    const content = cleanText(readFileSync(resolve(directory, 'SKILL.md'), 'utf8'));
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(content)?.[1];
    const name = /^name: ([^\n]+)$/m.exec(frontmatter || '')?.[1];
    const description = /^description: ([^\n]+)$/m.exec(frontmatter || '')?.[1];
    if (name !== entry.name || !description || description.length > 1024 || content.length > 8000) throw new Error('内置Skill元数据或长度无效：' + entry.name);
    const resourceContents = {};
    for (const folder of readdirSync(directory, { withFileTypes: true })) {
      if (folder.name === 'SKILL.md' && folder.isFile()) continue;
      if (!folder.isDirectory() || !['references', 'assets', 'scripts'].includes(folder.name)) throw new Error('内置Skill存在未声明的文件或链接');
      for (const resource of readdirSync(resolve(directory, folder.name), { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
        if (!resource.isFile() || !/^[a-z0-9.-]+$/.test(resource.name)) throw new Error('内置Skill资源无效');
        const resourceName = folder.name + '/' + resource.name;
        const value = cleanText(readFileSync(resolve(directory, resourceName), 'utf8'));
        if (value.length > 16000) throw new Error('内置Skill资源过大');
        resourceContents[resourceName] = value;
      }
    }
    return { name, description, source: 'builtin', resources: Object.keys(resourceContents), content, resourceContents };
  });
}

export function assertBuiltinSkillsCurrent() {
  const expected = builtinSkillSources();
  const bundled = JSON.parse(readFileSync(resolve(app, 'src/data/builtinSkills.generated.json'), 'utf8'));
  if (JSON.stringify(expected) !== JSON.stringify(bundled)) throw new Error('内置Skills源文与随包目录不一致，请更新生成JSON并重新验证');
  return expected.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--print')) console.log(JSON.stringify(builtinSkillSources(), null, 2));
  else console.log('内置Skills源文与随包目录一致：' + assertBuiltinSkillsCurrent());
}
