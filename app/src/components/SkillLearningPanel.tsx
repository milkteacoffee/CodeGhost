import { useState } from 'react';
import { reviewableSkillCandidates, saveLearnedSkillDraft, type LearnedSkillCandidate } from '../api/skillLearning';

export function SkillLearningPanel({ candidates, onSaved }: {
  candidates: LearnedSkillCandidate[]; onSaved: () => void;
}) {
  const [saving, setSaving] = useState<string>();
  const [notice, setNotice] = useState('');
  const visible = reviewableSkillCandidates(candidates);
  const saveDraft = async (candidate: LearnedSkillCandidate) => {
    setSaving(candidate.id);
    try {
      const { duplicate } = await saveLearnedSkillDraft(candidate);
      if (duplicate) { setNotice('同名同范围 Skill 已存在；请在自定义 Skills 中审阅或修改。'); return; }
      onSaved();
      setNotice('Skill 草稿已保存并保持停用；审阅后可在自定义 Skills 中启用。');
    } catch (error) {
      setNotice('Skill 草稿未确认保存到磁盘：' + String(error));
    } finally { setSaving(undefined); }
  };
  return <section aria-label="从对话学习 Skills">
    <div className="settings-section-head"><div className="lbl">从对话学习 Skills <span className="cap-count">{visible.length}</span></div></div>
    <p className="sub">自动在本地整理明确流程和重复习惯，不额外请求模型。最多保留6条候选、每条最近8次来源；其他内容仍在历史中，未自动处理。草稿经你审阅启用后可按需读取，不改变执行权限。</p>
    {!visible.length && <div className="settings-empty">对话出现明确的长期流程，或同一流程重复出现后，会在这里提供 Skill 草稿。</div>}
    {visible.map(candidate => <details className="custom-skill-card" key={candidate.id}>
      <summary>{candidate.name} · {candidate.workspaceKey ? '本工作区' : '个人'} · {candidate.explicit ? '明确流程' : '重复习惯'}</summary>
      <p className="sub">来源：{candidate.sourceText}</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{candidate.instructions}</pre>
      <button className="btn" type="button" disabled={Boolean(saving)} onClick={() => void saveDraft(candidate)}>
        {saving === candidate.id ? '保存中…' : '保存为停用的 Skill 草稿'}
      </button>
    </details>)}
    {notice && <p className="hint" role="status">{notice}</p>}
  </section>;
}
