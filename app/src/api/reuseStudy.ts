export const STUDY_KEY = 'codeghost.reuse-study.v1';
const FOUR_WEEKS = 28 * 86400000;
export const studyOptions = {
  source: { github: 'GitHub', website: '官网', other: '其他或不确定' },
  failure: { none: '没有失败', setup: '模型接入', authorization: '授权', change: '修改文件', check: '验证', recovery: '恢复', other: '其他' },
  first: { pending: '未完成', done: '已完成' },
  second: { pending: '尚未尝试', failed: '未完成', done: '已完成' },
  rework: { none: '无返工', scope: '需求偏差', regression: '引入问题', verify: '验证不足', context: '遗漏约定', other: '其他' },
  followup: { pending: '待回访', reused: '再次使用', absent: '确认未再使用', lost: '失访' },
} as const;
type Answers = { [K in keyof typeof studyOptions]: keyof typeof studyOptions[K] };
export type StudyRow = Answers & { since: number | null };
export const studyFields = Object.keys(studyOptions) as (keyof Answers)[];
export const studyLabels = { source: '获知渠道', failure: '首次失败阶段', first: '首次修改', second: '第二次修改',
  rework: '主要返工原因', followup: '四周回访' };
export function eligible(row: StudyRow, now: number) {
  return row.first === 'done' && row.since !== null && now - row.since >= FOUR_WEEKS;
}

function validate(row: StudyRow, now: number) {
  if (!row || Object.keys(row).length !== studyFields.length + 1 || !Object.hasOwn(row, 'since')
    || studyFields.some(key => typeof row[key] !== 'string' || !Object.hasOwn(studyOptions[key], row[key]))) {
    throw new Error('本地记录字段无效');
  }
  if (row.first === 'pending') {
    if (row.since !== null || row.second !== 'pending' || row.followup !== 'pending') throw new Error('首次修改尚未完成');
  } else if (row.since === null || !Number.isSafeInteger(row.since) || row.since < 0 || row.since > now
    || (row.followup !== 'pending' && !eligible(row, now))) throw new Error('观察期无效或尚未满四周');
}

export function studyRows(raw: string | null, now = Date.now()): StudyRow[] {
  if (raw === null) return [];
  if (raw.length > 256000) throw new Error('本地记录过大');
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > 500) throw new Error('本地记录无效');
  for (const row of entries) validate(row, now);
  return entries;
}

export function reviseStudy(raw: string | null, index: number, answers: Answers | null, consent: boolean, now = Date.now()) {
  const rows = studyRows(raw, now);
  if (!Number.isInteger(index) || index < 0 || index > rows.length) throw new Error('记录不存在');
  if (!answers) {
    if (!rows[index]) throw new Error('记录不存在');
    rows.splice(index, 1);
  } else {
    if (!consent) throw new Error('请确认仅保存在本机');
    if (index >= 500) throw new Error('已达到本机记录上限');
    const row = { ...answers, since: answers.first === 'done' ? rows[index]?.since ?? now : null };
    validate(row, now);
    rows[index] = row;
  }
  return rows.length ? JSON.stringify(rows) : null;
}

// 仅导出固定维度的计数，样本顺序和观察起始时间不出本机。
export function studySummary(raw: string | null, now = Date.now()) {
  const rows = studyRows(raw, now);
  return Object.keys(studyOptions.source).flatMap(source => {
    const group = rows.filter(row => row.source === source);
    if (!group.length) return [];
    const completed = group.filter(row => row.first === 'done');
    const mature = completed.filter(row => eligible(row, now));
    const countBy = (items: StudyRow[], field: keyof Answers) => Object.fromEntries(
      Object.entries(studyOptions[field]).map(([key, label]) => [label, items.filter(row => row[field] === key).length]));
    return [{ 来源: studyOptions.source[group[0].source], 样本: group.length, 首次失败阶段: countBy(group, 'failure'),
      首次完成: completed.length, 第二次修改: countBy(completed, 'second'), 主要返工原因: countBy(group, 'rework'),
      观察期未满: completed.length - mature.length, 已满四周: mature.length, 四周回访: countBy(mature, 'followup') }];
  });
}
