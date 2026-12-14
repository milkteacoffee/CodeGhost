import { useEffect, useState } from 'react';
import { readProjectSkill, splitSkillDocument } from '../api/instructions';
import { ResponseMarkdown } from './ResponseMarkdown';
import type { UserSkill } from '../api/agentSettings';
import { Switch } from './ui/Switch';

/** 只在选中时读取项目技能；切换项目或条目后，迟到结果不能覆盖当前详情。 */
export function SkillDocumentDetails({ name, content, workspacePath, project, editable, onChange }: {
  name: string; content?: string; workspacePath?: string; project?: boolean; editable?: UserSkill;
  onChange?: (patch: Partial<UserSkill>) => void;
}) {
  const [document, setDocument] = useState(content ?? '');
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    setDocument(content ?? ''); setStatus(project ? '正在读取 SKILL.md…' : '');
    if (project) void readProjectSkill(name, workspacePath).then(value => {
      if (active) { setDocument(value); setStatus(''); }
    }, () => { if (active) setStatus('SKILL.md 读取失败，请重新选择或刷新。'); });
    return () => { active = false; };
  }, [name, content, project, workspacePath]);
  if (editable) return <div className="skill-detail-form">
    <label>名称<input aria-label="Skill 名称" value={editable.name} onChange={e => onChange?.({ name: e.target.value })} /></label>
    <label>描述<input aria-label="Skill 描述" value={editable.description} onChange={e => onChange?.({ description: e.target.value })} /></label>
    <label className="skill-detail-toggle">启用此技能<Switch aria-label="启用此技能" checked={editable.enabled} onCheckedChange={enabled => onChange?.({ enabled })} /></label>
    {editable.workspaceKey && <p className="sub">仅限来源工作区，保留原范围。</p>}
    <label>SKILL.md 指令<textarea aria-label="Skill 指令" rows={16} value={editable.instructions} onChange={e => onChange?.({ instructions: e.target.value })} /></label>
  </div>;
  return <section className="skill-document" aria-label="SKILL.md 说明">
    {status ? <p role="status">{status}</p> : <ResponseMarkdown text={splitSkillDocument(document).body} />}
  </section>;
}
