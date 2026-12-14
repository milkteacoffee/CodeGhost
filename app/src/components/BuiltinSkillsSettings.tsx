import { Switch } from './ui/Switch';
import type { AgentSettings } from '../api/agentSettings';
import { builtinSkillDocuments } from '../api/skillRegistry';
import './BuiltinSkillsSettings.css';

export function BuiltinSkillsSettings({ settings, onChange }: {
  settings: AgentSettings;
  onChange: (patch: Partial<AgentSettings>) => void;
}) {
  const skills = builtinSkillDocuments();
  const disabled = new Set(settings.disabledBuiltinSkills ?? []);
  const enabledCount = settings.skillsEnabled ? skills.filter(skill => !disabled.has(skill.name)).length : 0;
  return <section className="builtin-skills" aria-label="CodeGhost 内置 Skills">
    <div className="builtin-skills-heading"><strong>CodeGhost 内置 Skills <span className="cap-count">{skills.length}</span></strong><span>已启用 {enabledCount} / {skills.length}</span></div>
    <p className="sub">随包提供，无需下载安装。只预载名称和描述，匹配任务后按需读取；不会授予额外权限。同名用户技能优先于项目，项目优先于内置。</p>
    {skills.map(skill => {
      const enabled = !disabled.has(skill.name);
      const title = /^# (.+)$/m.exec(skill.content)?.[1] || skill.name;
      return <article className="builtin-skill-card" key={skill.name}>
        <div className="builtin-skill-heading"><div><strong>{title}</strong><code>{skill.name}</code></div><Switch  aria-label={'启用内置 Skill：' + title} checked={enabled && settings.skillsEnabled} disabled={!settings.skillsEnabled} onCheckedChange={() => onChange({ disabledBuiltinSkills: enabled ? [...disabled, skill.name] : [...disabled].filter(name => name !== skill.name) })} /></div>
        <p>{skill.description}</p>
        {'references/upstream.md' in skill.resourceContents && <details><summary>开源来源 · MIT</summary><pre>{(skill.resourceContents as Record<string, string>)['references/upstream.md']}</pre></details>}
        <details><summary>查看 SKILL.md</summary><pre aria-label={skill.name + ' 技能源文'}>{skill.content}</pre>
          {skill.resources.map(resource => <details key={resource}><summary>{resource}</summary><pre>{(skill.resourceContents as Record<string, string>)[resource]}</pre></details>)}
        </details>
      </article>;
    })}
  </section>;
}
